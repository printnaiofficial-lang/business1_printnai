import { PasswordReset } from "../models/PasswordReset.js";
import { PasswordResetOutbox } from "../models/PasswordResetOutbox.js";
import { User } from "../models/User.js";
import { decryptPasswordResetCode } from "./passwordReset.js";
import { sendPasswordResetCodeEmail } from "./email.js";

const LEASE_MS = 30_000;
const MAX_ATTEMPTS = 6;
let running = false;

export async function processPasswordResetOutboxBatch(now = new Date()): Promise<number> {
    if (running) return 0;
    running = true;
    let processed = 0;
    try {
        for (let index = 0; index < 20; index += 1) {
            const job = await PasswordResetOutbox.findOneAndUpdate(
                { $or: [
                    { status: "pending", nextAttemptAt: { $lte: now } },
                    { status: "processing", leaseUntil: { $lte: now } },
                ] },
                { $set: { status: "processing", leaseUntil: new Date(now.getTime() + LEASE_MS) }, $inc: { attempts: 1 } },
                { returnDocument: "after", sort: { nextAttemptAt: 1, createdAt: 1 } }
            ).select("+encryptedCode");
            if (!job) break;
            processed += 1;
            try {
                const active = await PasswordReset.exists({ userId: job.userId, generation: job.generation, consumedAt: null, expiresAt: { $gt: now } });
                if (!active) {
                    await PasswordResetOutbox.updateOne({ _id: job._id, status: "processing" }, { $set: { status: "failed" }, $unset: { encryptedCode: "", leaseUntil: "" } });
                    continue;
                }
                const dispatch = await PasswordReset.findOneAndUpdate(
                    { userId: job.userId, generation: job.generation, consumedAt: null, expiresAt: { $gt: now }, $or: [{ deliveryLeaseUntil: null }, { deliveryLeaseUntil: { $lte: now } }] },
                    { $set: { deliveryLeaseUntil: new Date(now.getTime() + LEASE_MS) } },
                    { returnDocument: "after" }
                );
                if (!dispatch) {
                    await PasswordResetOutbox.updateOne({ _id: job._id, status: "processing" }, { $set: { status: "failed" }, $unset: { encryptedCode: "", leaseUntil: "" } });
                    continue;
                }
                const user = await User.findOne({ _id: job.userId, role: "customer", isActive: true }).select("email");
                if (!user) {
                    await PasswordResetOutbox.updateOne({ _id: job._id, status: "processing" }, { $set: { status: "failed" }, $unset: { encryptedCode: "", leaseUntil: "" } });
                    continue;
                }
                await sendPasswordResetCodeEmail(user.email, decryptPasswordResetCode(job.encryptedCode), globalThis.fetch, `password-reset/${job._id}`);
                await PasswordReset.updateOne({ userId: job.userId, generation: job.generation }, { $unset: { deliveryLeaseUntil: "" } });
                await PasswordResetOutbox.updateOne({ _id: job._id, status: "processing" }, { $set: { status: "sent" }, $unset: { encryptedCode: "", leaseUntil: "" } });
            } catch {
                await PasswordReset.updateOne({ userId: job.userId, generation: job.generation }, { $unset: { deliveryLeaseUntil: "" } }).catch(() => undefined);
                if (job.attempts >= MAX_ATTEMPTS) {
                    await PasswordResetOutbox.updateOne({ _id: job._id, status: "processing" }, { $set: { status: "failed" }, $unset: { encryptedCode: "", leaseUntil: "" } });
                } else {
                    const delay = Math.min(60_000 * 2 ** Math.max(0, job.attempts - 1), 60 * 60_000);
                    await PasswordResetOutbox.updateOne({ _id: job._id, status: "processing" }, { $set: { status: "pending", nextAttemptAt: new Date(now.getTime() + delay) }, $unset: { leaseUntil: "" } });
                }
            }
        }
    } finally {
        running = false;
    }
    return processed;
}

export function startPasswordResetOutboxWorker(): ReturnType<typeof setInterval> {
    const timer = setInterval(() => { void processPasswordResetOutboxBatch().catch(() => console.error("Password reset outbox processing failed.")); }, 5_000);
    timer.unref();
    void processPasswordResetOutboxBatch().catch(() => console.error("Password reset outbox recovery failed."));
    return timer;
}
