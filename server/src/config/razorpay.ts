import Razorpay from "razorpay";

const securityTestModeRequested =
    process.env.SECURITY_TEST_ENABLED !== undefined ||
    process.env.NODE_ENV === "test";
const securityTestMode =
    process.env.SECURITY_TEST_ENABLED === "true" &&
    process.env.NODE_ENV === "test";

if (securityTestModeRequested && !securityTestMode) {
    throw new Error(
        "Razorpay configuration requires explicit security-test mode."
    );
}

const keyId = process.env.RAZORPAY_KEY_ID;
const keySecret = process.env.RAZORPAY_KEY_SECRET;

if (securityTestMode && (keyId || keySecret)) {
    throw new Error(
        "Razorpay credentials must not be provided in security-test mode."
    );
}

if (!securityTestMode && (!keyId || !keySecret)) {
    throw new Error("Razorpay environment variables are missing");
}

const razorpay = securityTestMode
    ? undefined
    : new Razorpay({
          key_id: keyId,
          key_secret: keySecret,
      });

export const razorpayDisabled = securityTestMode;

export async function createRazorpayOrder(params: {
    amount: number;
    currency: string;
    receipt: string;
    notes: {
        printnaiOrderId: string;
        orderNumber: string;
    };
}) {
    if (!razorpay) {
        throw new Error(
            "Razorpay operations are disabled in security-test mode."
        );
    }

    return razorpay.orders.create(params);
}

export async function fetchRazorpayPayment(paymentId: string) {
    if (!razorpay) {
        throw new Error(
            "Razorpay operations are disabled in security-test mode."
        );
    }

    return razorpay.payments.fetch(paymentId);
}