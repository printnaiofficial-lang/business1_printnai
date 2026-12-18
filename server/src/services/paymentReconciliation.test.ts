import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectPaymentRecord } from "./paymentReconciliation.js";

test("read-only reconciliation detects UPI and Razorpay method mixing", () => {
    assert.deepEqual(inspectPaymentRecord({
        payment_method: "upi_direct",
        razorpay_order_id: "order-1",
    }), ["method_mixing_upi_with_razorpay_ids"]);
    assert.deepEqual(inspectPaymentRecord({
        payment_method: "razorpay",
        payment_claims: [{ utr: "TEST12345678", status: "pending_verification" }],
    }), ["method_mixing_razorpay_with_upi_claims"]);
});

test("read-only reconciliation flags incomplete or contradictory Razorpay state", () => {
    assert.deepEqual(inspectPaymentRecord({
        status: "awaiting_payment",
        payment_status: "verified",
        payment_method: "razorpay",
        razorpay_payment_id: "pay-1",
    }), ["verified_razorpay_missing_provider_ids", "verified_razorpay_order_still_awaiting_payment"]);
    assert.deepEqual(inspectPaymentRecord({ status: "confirmed", payment_status: "not_submitted" }), ["fulfillment_advanced_without_verified_payment"]);
    assert.deepEqual(inspectPaymentRecord({ status: "rejected", payment_status: "verified", payment_method: "razorpay", razorpay_order_id: "order-1", razorpay_payment_id: "pay-1" }), ["verified_payment_terminal_order_needs_reconciliation"]);
});

test("read-only reconciliation checks current UPI claim against the latest attempt", () => {
    assert.deepEqual(inspectPaymentRecord({
        payment_method: "upi_direct",
        payment_status: "pending_verification",
        payment_utr: "NEW12345678",
        payment_claims: [
            { utr: "OLD12345678", status: "rejected" },
            { utr: "NEW12345678", status: "pending_verification" },
        ],
    }), []);
    assert.deepEqual(inspectPaymentRecord({
        payment_method: "upi_direct",
        payment_status: "pending_verification",
        payment_utr: "NEW12345678",
        payment_claims: [{ utr: "OLD12345678", status: "rejected" }],
    }), ["upi_current_claim_differs_from_latest_history"]);
});

test("reconciliation treats legacy UPI without claim history as review, not proof of missing funds", () => {
    assert.deepEqual(inspectPaymentRecord({
        payment_method: "upi_direct",
        payment_status: "verified",
        payment_utr: "LEGACY12345678",
    }), ["upi_current_claim_history_missing"]);
});
