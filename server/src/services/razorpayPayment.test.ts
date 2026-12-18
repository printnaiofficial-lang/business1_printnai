import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { Order } from "../models/Order.js";
import {
    confirmRazorpayPaymentAtomically,
    createRazorpayOrderAtomically,
    isCapturedRazorpayPaymentForOrder,
    isValidRazorpaySignature,
} from "./razorpayPayment.js";

function replaceMethod(target: object, key: string, value: unknown): () => void {
    const original = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, writable: true, value });
    return () => {
        if (original) Object.defineProperty(target, key, original);
        else Reflect.deleteProperty(target, key);
    };
}

function query<T>(value: T): Promise<T> & { maxTimeMS: () => Promise<T> & { maxTimeMS: () => unknown } } {
    const promise = Promise.resolve(value) as Promise<T> & { maxTimeMS: () => Promise<T> & { maxTimeMS: () => unknown } };
    promise.maxTimeMS = () => promise;
    return promise;
}

test("Razorpay signature is checked with HMAC and rejects malformed input", () => {
    const secret = "test-only-secret";
    const razorpayOrderId = "order_test_123";
    const razorpayPaymentId = "pay_test_456";
    const signature = createHmac("sha256", secret)
        .update(`${razorpayOrderId}|${razorpayPaymentId}`)
        .digest("hex");

    assert.equal(isValidRazorpaySignature({ razorpayOrderId, razorpayPaymentId, signature, secret }), true);
    assert.equal(isValidRazorpaySignature({ razorpayOrderId, razorpayPaymentId, signature: "z".repeat(64), secret }), false);
    assert.equal(isValidRazorpaySignature({ razorpayOrderId, razorpayPaymentId, signature: "abc", secret }), false);
});

test("captured Razorpay payment requires matching order, capture status, amount, and INR", () => {
    const payment = { order_id: "order-1", status: "captured", amount: 12500, currency: "INR" };
    const expected = { razorpayOrderId: "order-1", amountInPaise: 12500 };
    assert.equal(isCapturedRazorpayPaymentForOrder(payment, expected), true);
    assert.equal(isCapturedRazorpayPaymentForOrder({ ...payment, order_id: "other" }, expected), false);
    assert.equal(isCapturedRazorpayPaymentForOrder({ ...payment, status: "authorized" }, expected), false);
    assert.equal(isCapturedRazorpayPaymentForOrder({ ...payment, amount: 12501 }, expected), false);
    assert.equal(isCapturedRazorpayPaymentForOrder({ ...payment, currency: "USD" }, expected), false);
});

test("concurrent Razorpay confirmation has one durable state-transition winner", async () => {
    const state: Record<string, unknown> = {
        _id: "507f1f77bcf86cd799439011",
        customer_id: "customer-1",
        status: "awaiting_payment",
        payment_status: "not_submitted",
        payment_method: "razorpay",
        razorpay_order_id: "order-1",
        razorpay_payment_id: "",
    };
    let writes = 0;
    let seenFilter: Record<string, unknown> | undefined;
    const restoreUpdate = replaceMethod(Order, "findOneAndUpdate", (filter: Record<string, unknown>, update: Record<string, any>) => {
        seenFilter = filter;
        if (state.status !== "awaiting_payment" || state.payment_status !== "not_submitted" || state.razorpay_payment_id !== "") {
            return query(null);
        }
        writes += 1;
        Object.assign(state, update.$set);
        return query({ ...state } as never);
    });
    const restoreFind = replaceMethod(Order, "findOne", () => query({ ...state } as never));

    try {
        const input = {
            orderId: "507f1f77bcf86cd799439011",
            customerId: "customer-1",
            razorpayOrderId: "order-1",
            razorpayPaymentId: "pay-1",
            razorpaySignature: "verified-signature",
            verifiedAt: new Date("2026-12-17T00:00:00.000Z"),
        };
        const results = await Promise.all([
            confirmRazorpayPaymentAtomically(input),
            confirmRazorpayPaymentAtomically(input),
        ]);

        assert.deepEqual(results.map((result) => result.kind).sort(), ["already_verified", "verified"]);
        assert.equal(writes, 1);
        assert.equal(state.status, "confirmed");
        assert.equal(state.payment_status, "verified");
        assert.equal(state.razorpay_payment_id, "pay-1");
        assert.deepEqual(seenFilter?.$or, [
            { payment_method: "razorpay" },
            { payment_method: { $exists: false } },
        ]);
        assert.equal((seenFilter?.status), "awaiting_payment");
    } finally {
        restoreFind();
        restoreUpdate();
    }
});

test("a competing payment identity cannot replace an already verified capture", async () => {
    const current = {
        status: "confirmed",
        payment_status: "verified",
        payment_method: "razorpay",
        razorpay_order_id: "order-1",
        razorpay_payment_id: "pay-original",
    };
    const restoreUpdate = replaceMethod(Order, "findOneAndUpdate", () => query(null));
    const restoreFind = replaceMethod(Order, "findOne", () => query(current as never));
    try {
        const result = await confirmRazorpayPaymentAtomically({
            orderId: "507f1f77bcf86cd799439011",
            customerId: "customer-1",
            razorpayOrderId: "order-1",
            razorpayPaymentId: "pay-other",
            razorpaySignature: "other-signature",
            verifiedAt: new Date(),
        });
        assert.equal(result.kind, "conflict");
    } finally {
        restoreFind();
        restoreUpdate();
    }
});

function installOrderCreationMock(initial: Record<string, unknown>) {
    const state = { ...initial };
    const restoreFind = replaceMethod(Order, "findOne", () => query({ ...state } as never));
    const restoreFindAndUpdate = replaceMethod(
        Order,
        "findOneAndUpdate",
        (_filter: Record<string, any>, update: Record<string, any>) => {
            if (update.$set?.razorpay_order_creation_state === "creating") {
                if (state.razorpay_order_creation_state !== undefined || state.razorpay_order_id) return query(null);
            } else if (
                state.razorpay_order_creation_state !== "creating" ||
                state.razorpay_order_id
            ) {
                return query(null);
            }
            Object.assign(state, update.$set);
            for (const key of Object.keys(update.$unset ?? {})) delete state[key];
            return query({ ...state } as never);
        },
    );
    const restoreUpdate = replaceMethod(Order, "updateOne", (_filter: unknown, update: Record<string, any>) => {
        const wasChanged = Object.keys(update.$unset ?? {}).some((key) => key in state) ||
            Object.entries(update.$set ?? {}).some(([key, value]) => state[key] !== value);
        Object.assign(state, update.$set);
        for (const key of Object.keys(update.$unset ?? {})) delete state[key];
        return query({ modifiedCount: wasChanged ? 1 : 0 } as never);
    });
    return {
        state,
        restore() { restoreUpdate(); restoreFindAndUpdate(); restoreFind(); },
    };
}

const createOrderInput = (createProviderOrder: () => Promise<{ id?: unknown }>) => ({
    orderId: "507f1f77bcf86cd799439011",
    customerId: "customer-1",
    expectedFinalPrice: 125,
    createProviderOrder,
});

function readyRazorpayOrder(overrides: Record<string, unknown> = {}) {
    return {
        _id: "507f1f77bcf86cd799439011",
        customer_id: "customer-1",
        status: "awaiting_payment",
        payment_status: "not_submitted",
        payment_method: undefined,
        final_price: 125,
        razorpay_order_id: "",
        razorpay_payment_id: "",
        ...overrides,
    };
}

test("concurrent creation is single-owner; in-progress and persisted retries reuse one provider order", async () => {
    const mock = installOrderCreationMock(readyRazorpayOrder());
    let providerCalls = 0;
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => { signalStarted = resolve; });
    let releaseProvider!: () => void;
    const providerGate = new Promise<void>((resolve) => { releaseProvider = resolve; });
    try {
        const firstPromise = createRazorpayOrderAtomically(createOrderInput(async () => {
            providerCalls += 1;
            signalStarted();
            await providerGate;
            return { id: "order_test_single" };
        }));
        await started;
        const second = await createRazorpayOrderAtomically(createOrderInput(async () => {
            providerCalls += 1;
            return { id: "order_test_duplicate" };
        }));
        assert.equal(second.kind, "in_progress");
        assert.equal(providerCalls, 1);
        releaseProvider();
        assert.deepEqual(await firstPromise, { kind: "created", razorpayOrderId: "order_test_single" });
        const retry = await createRazorpayOrderAtomically(createOrderInput(async () => {
            providerCalls += 1;
            return { id: "order_test_duplicate" };
        }));
        assert.deepEqual(retry, { kind: "existing", razorpayOrderId: "order_test_single" });
        assert.equal(providerCalls, 1);
        assert.equal(mock.state.razorpay_order_id, "order_test_single");
    } finally {
        mock.restore();
    }
});

test("definitive provider rejection releases the claim for safe retry", async () => {
    const mock = installOrderCreationMock(readyRazorpayOrder());
    let calls = 0;
    try {
        const rejected = await createRazorpayOrderAtomically(createOrderInput(async () => {
            calls += 1;
            throw Object.assign(new Error("invalid request"), { statusCode: 400 });
        }));
        assert.equal(rejected.kind, "retryable_failure");
        assert.equal(mock.state.razorpay_order_creation_state, undefined);
        const retried = await createRazorpayOrderAtomically(createOrderInput(async () => {
            calls += 1;
            return { id: "order_test_after_rejection" };
        }));
        assert.equal(retried.kind, "created");
        assert.equal(calls, 2);
    } finally {
        mock.restore();
    }
});

test("uncertain provider outcome fails closed and never triggers a second provider call", async () => {
    const mock = installOrderCreationMock(readyRazorpayOrder());
    let calls = 0;
    try {
        const uncertain = await createRazorpayOrderAtomically(createOrderInput(async () => {
            calls += 1;
            throw new Error("connection lost after request");
        }));
        assert.equal(uncertain.kind, "recovery_required");
        assert.equal(mock.state.razorpay_order_creation_state, "uncertain");
        const retry = await createRazorpayOrderAtomically(createOrderInput(async () => {
            calls += 1;
            return { id: "order_must_not_be_created" };
        }));
        assert.equal(retry.kind, "recovery_required");
        assert.equal(calls, 1);
    } finally {
        mock.restore();
    }
});

test("persisted provider identity cannot be replaced and a competing payment method is rejected", async () => {
    const existing = installOrderCreationMock(readyRazorpayOrder({
        payment_method: "razorpay",
        razorpay_order_id: "order_persisted_original",
        razorpay_order_creation_state: "completed",
    }));
    let providerCalls = 0;
    try {
        assert.deepEqual(
            await createRazorpayOrderAtomically(createOrderInput(async () => {
                providerCalls += 1;
                return { id: "order_conflict" };
            })),
            { kind: "existing", razorpayOrderId: "order_persisted_original" },
        );
        assert.equal(providerCalls, 0);
        assert.equal(existing.state.razorpay_order_id, "order_persisted_original");
    } finally {
        existing.restore();
    }

    const competing = installOrderCreationMock(readyRazorpayOrder({ payment_method: "upi_direct" }));
    try {
        assert.equal((await createRazorpayOrderAtomically(createOrderInput(async () => {
            providerCalls += 1;
            return { id: "order_must_not_be_created" };
        }))).kind, "conflict");
        assert.equal(providerCalls, 0);
    } finally {
        competing.restore();
    }

    const conflictingPersisted = installOrderCreationMock(readyRazorpayOrder());
    try {
        const result = await createRazorpayOrderAtomically(createOrderInput(async () => {
            conflictingPersisted.state.razorpay_order_id = "order_persisted_by_other_writer";
            return { id: "order_provider_response" };
        }));
        assert.equal(result.kind, "conflict");
        assert.equal(conflictingPersisted.state.razorpay_order_id, "order_persisted_by_other_writer");
    } finally {
        conflictingPersisted.restore();
    }
});
