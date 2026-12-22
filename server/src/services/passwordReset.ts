import {
    createHash,
    createHmac,
    randomBytes,
    randomInt,
    timingSafeEqual,
    createCipheriv,
    createDecipheriv,
    hkdfSync,
} from "node:crypto";
import type { Request } from "express";

export const PASSWORD_RESET_CODE_TTL_MS = 10 * 60_000;
export const PASSWORD_RESET_AUTH_TTL_MS = 10 * 60_000;
export const PASSWORD_RESET_MAX_ATTEMPTS = 5;
export const PASSWORD_RESET_MIN_RESPONSE_MS = 150;

export async function enforceMinimumPasswordResetResponseDuration(
    startedAt: number,
    minimumMs = PASSWORD_RESET_MIN_RESPONSE_MS
): Promise<void> {
    const remaining = minimumMs - (Date.now() - startedAt);
    if (remaining > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, remaining));
    }
}

export function normalizeResetEmail(value: string): string {
    return value.trim().toLowerCase();
}

export function generatePasswordResetCode(): string {
    return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

export function generatePasswordResetSalt(): string {
    return randomBytes(16).toString("hex");
}

export function generatePasswordResetToken(): string {
    return randomBytes(32).toString("base64url");
}

export function getPasswordResetPepper(): string {
    const pepper = process.env.PASSWORD_RESET_CODE_PEPPER;
    if (!pepper || !/^[A-Za-z0-9_-]+$/.test(pepper)) {
        throw new Error("Password reset code pepper is not configured.");
    }
    const material = Buffer.from(pepper, "base64url");
    if (
        material.byteLength < 32 ||
        material.toString("base64url") !== pepper ||
        pepper.trim() !== pepper
    ) {
        throw new Error("Password reset code pepper is not configured.");
    }
    return pepper;
}

export function isPasswordResetPepperConfigured(): boolean {
    try {
        getPasswordResetPepper();
    } catch {
        return false;
    }
    return true;
}

export function isPasswordResetEmailConfigured(): boolean {
    return Boolean(
        process.env.PASSWORD_RESET_FROM_EMAIL?.trim() &&
        process.env.RESEND_API_KEY?.trim()
    );
}

export function isPasswordResetConfigured(): boolean {
    return (
        isPasswordResetPepperConfigured() &&
        isPasswordResetEmailConfigured()
    );
}

export function hashPasswordResetCode(
    userId: string,
    salt: string,
    code: string
): string {
    return createHmac("sha256", getPasswordResetPepper())
        .update(`${userId}\0${salt}\0${code}`, "utf8")
        .digest("hex");
}

export function passwordResetCodeMatches(
    storedHash: string,
    candidateHash: string
): boolean {
    if (!/^[\da-f]{64}$/i.test(storedHash) || !/^[\da-f]{64}$/i.test(candidateHash)) {
        return false;
    }
    return timingSafeEqual(
        Buffer.from(storedHash, "hex"),
        Buffer.from(candidateHash, "hex")
    );
}

export function hashPasswordResetToken(token: string): string {
    return createHash("sha256").update(token, "utf8").digest("hex");
}

function resetEncryptionKey(): Buffer {
    return Buffer.from(hkdfSync("sha256", Buffer.from(getPasswordResetPepper(), "base64url"), Buffer.from("PrintNAI/password-reset-outbox"), Buffer.from("v1"), 32));
}

export function encryptPasswordResetCode(code: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", resetEncryptionKey(), iv);
    const ciphertext = Buffer.concat([cipher.update(code, "utf8"), cipher.final()]);
    return `v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${ciphertext.toString("base64url")}`;
}

export function decryptPasswordResetCode(value: string): string {
    const [version, ivText, tagText, ciphertextText] = value.split(".");
    if (version !== "v1" || !ivText || !tagText || !ciphertextText) throw new Error("Invalid outbox payload");
    const decipher = createDecipheriv("aes-256-gcm", resetEncryptionKey(), Buffer.from(ivText, "base64url"));
    decipher.setAuthTag(Buffer.from(tagText, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertextText, "base64url")), decipher.final()]).toString("utf8");
}

export function passwordResetEmailRateLimitKey(req: Request): string {
    const body = req.body;
    const email =
        typeof body === "object" &&
        body !== null &&
        !Array.isArray(body) &&
        "email" in body &&
        typeof body.email === "string"
            ? normalizeResetEmail(body.email)
            : "";
    return `password-reset-email:${createHash("sha256")
        .update(email, "utf8")
        .digest("hex")}`;
}
