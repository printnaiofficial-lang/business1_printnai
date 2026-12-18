import type { OrderStatus } from "../models/Order.js";

/**
 * Shop-controlled fulfillment transitions. Legacy statuses are intentionally
 * absent from the target map so they remain readable without being newly set.
 */
export const SHOP_FULFILLMENT_TRANSITIONS: Partial<
    Record<OrderStatus, readonly OrderStatus[]>
> = {
    placed: ["rejected"],
    pending: ["rejected"],
    confirmed: ["accepted"],
    accepted: ["printing", "failed"],
    printing: ["ready", "failed"],
    ready: ["collected"],
};

export function isShopFulfillmentTransition(
    current: OrderStatus,
    target: unknown,
): target is OrderStatus {
    return (
        typeof target === "string" &&
        (SHOP_FULFILLMENT_TRANSITIONS[current] ?? []).includes(
            target as OrderStatus,
        )
    );
}

export function isShopFulfillmentTarget(target: unknown): target is OrderStatus {
    return Object.values(SHOP_FULFILLMENT_TRANSITIONS).some((targets) =>
        targets.includes(target as OrderStatus),
    );
}

export function requiresVerifiedPaymentForFulfillment(
    target: OrderStatus,
): boolean {
    return ["accepted", "printing", "ready", "collected", "failed"].includes(
        target,
    );
}
