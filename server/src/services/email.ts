const RESEND_EMAILS_URL = "https://api.resend.com/emails";

export class EmailDeliveryError extends Error {
    constructor() {
        super("Transactional email delivery failed.");
        this.name = "EmailDeliveryError";
    }
}

export async function sendPasswordResetCodeEmail(
    recipient: string,
    code: string,
    fetcher: typeof fetch = globalThis.fetch,
    idempotencyKey?: string
): Promise<void> {
    const apiKey = process.env.RESEND_API_KEY?.trim();
    const from = process.env.PASSWORD_RESET_FROM_EMAIL?.trim();
    if (!apiKey || !from) {
        throw new EmailDeliveryError();
    }

    let response: Response;
    try {
        response = await fetcher(RESEND_EMAILS_URL, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${apiKey}`,
                "Content-Type": "application/json",
                ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
            },
            body: JSON.stringify({
                from,
                to: [recipient],
                subject: "Your PrintNAI password reset code",
                text: `Your PrintNAI password reset code is ${code}. It expires in 10 minutes. If you did not request this, you can ignore this email.`,
            }),
            signal: AbortSignal.timeout(10_000),
        });
    } catch {
        throw new EmailDeliveryError();
    }

    if (!response.ok) {
        throw new EmailDeliveryError();
    }
}
