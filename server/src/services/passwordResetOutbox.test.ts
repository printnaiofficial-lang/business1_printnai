import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { PasswordReset } from "../models/PasswordReset.js";
import { PasswordResetOutbox } from "../models/PasswordResetOutbox.js";
import { User } from "../models/User.js";
import { encryptPasswordResetCode } from "./passwordReset.js";
import { processPasswordResetOutboxBatch } from "./passwordResetOutbox.js";

const pepperName = "PASSWORD_RESET_CODE_PEPPER";
const originalPepper = process.env[pepperName];
const originalResendKey = process.env.RESEND_API_KEY;
const originalSender = process.env.PASSWORD_RESET_FROM_EMAIL;
process.env[pepperName] = randomBytes(32).toString("base64url");
process.env.RESEND_API_KEY = "test-key";
process.env.PASSWORD_RESET_FROM_EMAIL = "PrintNAI <no-reply@example.test>";

function setMethod(target: object, name: string, value: unknown): () => void {
    const original = Object.getOwnPropertyDescriptor(target, name);
    Object.defineProperty(target, name, { configurable: true, writable: true, value });
    return () => original ? Object.defineProperty(target, name, original) : Reflect.deleteProperty(target, name);
}

function setup(active: boolean, fetcher: typeof fetch) {
    const job: Record<string, unknown> = { _id: "outbox-1", userId: "user-1", generation: 4, encryptedCode: encryptPasswordResetCode("123456"), attempts: 0, status: "pending", nextAttemptAt: new Date(0) };
    const updates: Array<Record<string, unknown>> = [];
    const restores = [
        setMethod(PasswordResetOutbox, "findOneAndUpdate", (filter: { $or: Array<Record<string, unknown>> }) => {
            if (job.status === "sent" || job.status === "failed") return { select: () => Promise.resolve(null) };
            const pendingFilter = filter.$or[0] as { nextAttemptAt: { $lte: Date } };
            if (job.status === "pending" && new Date(String(job.nextAttemptAt)).getTime() > pendingFilter.nextAttemptAt.$lte.getTime()) return { select: () => Promise.resolve(null) };
            job.status = "processing";
            job.attempts = Number(job.attempts) + 1;
            return { select: () => Promise.resolve({ ...job }) };
        }),
        setMethod(PasswordResetOutbox, "updateOne", async (_filter: unknown, update: Record<string, unknown>) => {
            updates.push(update);
            Object.assign(job, (update.$set ?? {}) as object);
            if (update.$unset && "encryptedCode" in (update.$unset as object)) delete job.encryptedCode;
            return { modifiedCount: 1 };
        }),
        setMethod(PasswordReset, "exists", async () => active ? { _id: "reset-1" } : null),
        setMethod(PasswordReset, "findOneAndUpdate", async () => ({ _id: "reset-1" })),
        setMethod(PasswordReset, "updateOne", async () => ({ modifiedCount: 1 })),
        setMethod(User, "findOne", () => ({ select: () => Promise.resolve({ email: "safe@example.test" }) })),
    ];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetcher;
    return { job, updates, restore() { restores.reverse().forEach((restore) => restore()); globalThis.fetch = originalFetch; } };
}

test("outbox retries failed delivery and recovers a pending job on a later worker pass", async () => {
    let calls = 0;
    const state = setup(true, async (_input, init) => {
        calls += 1;
        assert.equal(new Headers(init?.headers).get("Idempotency-Key"), "password-reset/outbox-1");
        return new Response(null, { status: calls === 1 ? 503 : 200 });
    });
    try {
        await processPasswordResetOutboxBatch(new Date());
        assert.equal(state.job.status, "pending");
        await processPasswordResetOutboxBatch(new Date(Date.now() + 3_600_000));
        assert.equal(state.job.status, "sent");
        assert.equal(calls, 2);
    } finally { state.restore(); }
});

test("outbox rejects stale generations and does not send duplicate completed jobs", async () => {
    let calls = 0;
    const state = setup(false, async () => { calls += 1; return new Response(null, { status: 200 }); });
    try {
        await processPasswordResetOutboxBatch();
        await processPasswordResetOutboxBatch();
        assert.equal(calls, 0);
        assert.equal(state.job.status, "failed");
    } finally { state.restore(); }
});

test("outbox recovers an abandoned processing lease after a worker restart", async () => {
    let sent = 0;
    const state = setup(true, async () => { sent += 1; return new Response(null, { status: 200 }); });
    try {
        state.job.status = "processing";
        state.job.leaseUntil = new Date(0);
        await processPasswordResetOutboxBatch(new Date());
        assert.equal(state.job.status, "sent");
        assert.equal(sent, 1);
    } finally { state.restore(); }
});

test.after(() => {
    if (originalPepper === undefined) delete process.env[pepperName]; else process.env[pepperName] = originalPepper;
    if (originalResendKey === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = originalResendKey;
    if (originalSender === undefined) delete process.env.PASSWORD_RESET_FROM_EMAIL; else process.env.PASSWORD_RESET_FROM_EMAIL = originalSender;
});
