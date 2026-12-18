export type PaymentReconciliationRecord = {
    status?: string;
    payment_status?: string;
    payment_method?: string;
    razorpay_order_id?: string;
    razorpay_payment_id?: string;
    payment_utr?: string;
    payment_claims?: Array<{ utr?: string; status?: string }>;
};

/** Classify local inconsistencies only; it cannot prove provider settlement. */
export function inspectPaymentRecord(order: PaymentReconciliationRecord): string[] {
    const findings: string[] = [];
    const hasRazorpayIds = Boolean(order.razorpay_order_id || order.razorpay_payment_id);
    const hasUtr = typeof order.payment_utr === "string" && order.payment_utr.trim() !== "";
    const claims = Array.isArray(order.payment_claims) ? order.payment_claims : [];
    const latestClaim = claims.at(-1);

    if (order.payment_method === "upi_direct" && hasRazorpayIds) findings.push("method_mixing_upi_with_razorpay_ids");
    if (order.payment_method === "razorpay" && (hasUtr || claims.length > 0)) findings.push("method_mixing_razorpay_with_upi_claims");
    if (order.payment_status === "verified" && order.payment_method === "razorpay" && (!order.razorpay_order_id || !order.razorpay_payment_id)) findings.push("verified_razorpay_missing_provider_ids");
    if (order.payment_status === "verified" && order.payment_method === "razorpay" && order.status === "awaiting_payment") findings.push("verified_razorpay_order_still_awaiting_payment");
    if (order.payment_status === "verified" && ["cancelled", "rejected", "failed"].includes(order.status ?? "")) findings.push("verified_payment_terminal_order_needs_reconciliation");
    if (order.payment_status !== "verified" && ["confirmed", "printing", "ready", "collected"].includes(order.status ?? "")) findings.push("fulfillment_advanced_without_verified_payment");

    if (order.payment_method === "upi_direct" && ["pending_verification", "verified", "rejected"].includes(order.payment_status ?? "")) {
        if (!hasUtr || !latestClaim) findings.push("upi_current_claim_history_missing");
        else if (latestClaim.utr !== order.payment_utr || latestClaim.status !== order.payment_status) findings.push("upi_current_claim_differs_from_latest_history");
    }
    if (order.payment_method === "upi_direct" && order.payment_status === "not_submitted" && (hasUtr || claims.length > 0)) findings.push("upi_unsubmitted_order_has_claim_data");
    return findings;
}
