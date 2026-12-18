import { createHmac, timingSafeEqual } from "node:crypto";
import { Order, type IOrder } from "../models/Order.js";

export type RazorpayConfirmationResult =
    | { kind: "verified"; order: IOrder }
    | { kind: "already_verified" }
    | { kind: "conflict" };

export type RazorpayOrderCreationResult =
    | { kind: "created" | "existing"; razorpayOrderId: string }
    | { kind: "in_progress" | "recovery_required" | "retryable_failure" | "conflict" };

type RazorpayProviderOrder = { id?: unknown };

/**
 * Claim provider-order creation durably before making the external request.
 * A stale claim is deliberately never reclaimed automatically: the provider
 * may have created an order even if this process did not receive its response.
 */
export async function createRazorpayOrderAtomically(input: {
    orderId: string;
    customerId: string;
    expectedFinalPrice: number;
    createProviderOrder: () => Promise<RazorpayProviderOrder>;
}): Promise<RazorpayOrderCreationResult> {
    const identity = { _id: input.orderId, customer_id: input.customerId };
    const emptyProviderId = { $in: [null, ""] };
    const current = await Order.findOne(identity).maxTimeMS(5000);
    if (!current) return { kind: "conflict" };
    if (typeof current.razorpay_order_id === "string" && current.razorpay_order_id) {
        return { kind: "existing", razorpayOrderId: current.razorpay_order_id };
    }
    if (current.razorpay_order_creation_state === "creating") {
        return { kind: "in_progress" };
    }
    if (current.razorpay_order_creation_state === "uncertain") {
        return { kind: "recovery_required" };
    }
    if (
        current.razorpay_order_creation_state === "completed" ||
        current.payment_method === "upi_direct" ||
        current.status !== "awaiting_payment" ||
        current.payment_status !== "not_submitted" ||
        current.final_price !== input.expectedFinalPrice ||
        current.razorpay_payment_id
    ) {
        return { kind: "conflict" };
    }

    const claimed = await Order.findOneAndUpdate(
        {
            ...identity,
            status: "awaiting_payment",
            payment_status: "not_submitted",
            final_price: input.expectedFinalPrice,
            $or: [
                { payment_method: { $exists: false } },
                { payment_method: "razorpay" },
            ],
            razorpay_order_id: emptyProviderId,
            razorpay_payment_id: emptyProviderId,
            razorpay_order_creation_state: { $exists: false },
        },
        {
            $set: {
                payment_method: "razorpay",
                razorpay_order_creation_state: "creating",
                razorpay_order_creation_started_at: new Date(),
            },
        },
        { returnDocument: "after", runValidators: true },
    ).maxTimeMS(5000);

    if (!claimed) {
        const latest = await Order.findOne(identity).maxTimeMS(5000);
        return classifyOrderCreationState(latest);
    }

    let providerOrder: RazorpayProviderOrder;
    try {
        providerOrder = await input.createProviderOrder();
    } catch (error) {
        if (isDefinitiveProviderRejection(error)) {
            const released = await Order.updateOne(
                {
                    ...identity,
                    payment_method: "razorpay",
                    razorpay_order_creation_state: "creating",
                    razorpay_order_id: emptyProviderId,
                },
                {
                    $unset: {
                        razorpay_order_creation_state: "",
                        razorpay_order_creation_started_at: "",
                    },
                },
            ).maxTimeMS(5000);
            if (released.modifiedCount === 1) return { kind: "retryable_failure" };
            const latest = await Order.findOne(identity).maxTimeMS(5000);
            return classifyOrderCreationState(latest);
        }

        await markCreationUncertain(identity);
        return { kind: "recovery_required" };
    }

    if (typeof providerOrder?.id !== "string" || providerOrder.id.length === 0) {
        await markCreationUncertain(identity);
        return { kind: "recovery_required" };
    }

    try {
        const persisted = await Order.findOneAndUpdate(
            {
                ...identity,
                payment_method: "razorpay",
                razorpay_order_creation_state: "creating",
                razorpay_order_id: emptyProviderId,
            },
            {
                $set: {
                    razorpay_order_id: providerOrder.id,
                    razorpay_order_creation_state: "completed",
                },
                $unset: { razorpay_order_creation_started_at: "" },
            },
            { returnDocument: "after", runValidators: true },
        ).maxTimeMS(5000);
        if (persisted?.razorpay_order_id === providerOrder.id) {
            return { kind: "created", razorpayOrderId: providerOrder.id };
        }
    } catch {
        // The write may have committed even if its acknowledgement was lost.
    }

    try {
        const latest = await Order.findOne(identity).maxTimeMS(5000);
        if (latest?.razorpay_order_id === providerOrder.id) {
            return { kind: "existing", razorpayOrderId: providerOrder.id };
        }
        if (latest?.razorpay_order_id) return { kind: "conflict" };
    } catch {
        // Leave the durable claim in place; a retry must not call the provider.
    }
    await markCreationUncertain(identity);
    return { kind: "recovery_required" };
}

function classifyOrderCreationState(order: {
    razorpay_order_id?: string;
    razorpay_order_creation_state?: string;
} | null): RazorpayOrderCreationResult {
    if (order?.razorpay_order_id) {
        return { kind: "existing", razorpayOrderId: order.razorpay_order_id };
    }
    if (order?.razorpay_order_creation_state === "creating") return { kind: "in_progress" };
    if (order?.razorpay_order_creation_state === "uncertain") return { kind: "recovery_required" };
    return { kind: "conflict" };
}

function isDefinitiveProviderRejection(error: unknown): boolean {
    if (typeof error !== "object" || error === null) return false;
    const statusCode = Reflect.get(error, "statusCode");
    return statusCode === 400 || statusCode === 401 || statusCode === 403 || statusCode === 422;
}

async function markCreationUncertain(identity: { _id: string; customer_id: string }): Promise<void> {
    try {
        await Order.updateOne(
            {
                ...identity,
                razorpay_order_creation_state: "creating",
                razorpay_order_id: { $in: [null, ""] },
            },
            { $set: { razorpay_order_creation_state: "uncertain" } },
        ).maxTimeMS(5000);
    } catch {
        // A still-present "creating" claim is also fail-closed.
    }
}

/**
 * Persist a provider-confirmed Razorpay capture with a single-winner compare
 * and set. The provider signature and captured payment must be verified by
 * the caller before this function is called.
 */
export async function confirmRazorpayPaymentAtomically(input: {
    orderId: string;
    customerId: string;
    razorpayOrderId: string;
    razorpayPaymentId: string;
    razorpaySignature: string;
    verifiedAt: Date;
}): Promise<RazorpayConfirmationResult> {
    const confirmed = await Order.findOneAndUpdate(
        {
            _id: input.orderId,
            customer_id: input.customerId,
            status: "awaiting_payment",
            payment_status: "not_submitted",
            $or: [
                { payment_method: "razorpay" },
                { payment_method: { $exists: false } },
            ],
            razorpay_order_id: input.razorpayOrderId,
            razorpay_payment_id: { $in: [null, ""] },
        },
        {
            $set: {
                razorpay_payment_id: input.razorpayPaymentId,
                razorpay_signature: input.razorpaySignature,
                payment_method: "razorpay",
                payment_status: "verified",
                payment_verified_at: input.verifiedAt,
                status: "confirmed",
            },
        },
        { returnDocument: "after", runValidators: true },
    ).maxTimeMS(5000);

    if (confirmed) {
        return { kind: "verified", order: confirmed };
    }

    const current = await Order.findOne({
        _id: input.orderId,
        customer_id: input.customerId,
    }).maxTimeMS(5000);

    if (
        current?.status === "confirmed" &&
        current.payment_status === "verified" &&
        current.payment_method === "razorpay" &&
        current.razorpay_order_id === input.razorpayOrderId &&
        current.razorpay_payment_id === input.razorpayPaymentId
    ) {
        return { kind: "already_verified" };
    }

    return { kind: "conflict" };
}

export function isValidRazorpaySignature(input: {
    razorpayOrderId: string;
    razorpayPaymentId: string;
    signature: string;
    secret: string;
}): boolean {
    if (!/^[a-fA-F0-9]{64}$/.test(input.signature)) return false;
    const expected = cryptoHmac(input.secret, `${input.razorpayOrderId}|${input.razorpayPaymentId}`);
    const expectedBuffer = Buffer.from(expected, "hex");
    const receivedBuffer = Buffer.from(input.signature, "hex");
    return expectedBuffer.length === receivedBuffer.length &&
        timingSafeEqual(expectedBuffer, receivedBuffer);
}

export function isCapturedRazorpayPaymentForOrder(
    payment: {
        order_id?: unknown;
        status?: unknown;
        amount?: unknown;
        currency?: unknown;
    },
    expected: { razorpayOrderId: string; amountInPaise: number },
): boolean {
    return payment.order_id === expected.razorpayOrderId &&
        payment.status === "captured" &&
        payment.amount === expected.amountInPaise &&
        payment.currency === "INR";
}

function cryptoHmac(secret: string, value: string): string {
    return createHmac("sha256", secret).update(value).digest("hex");
}
