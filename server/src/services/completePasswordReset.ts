import mongoose from "mongoose";
import { PasswordReset } from "../models/PasswordReset.js";
import { User } from "../models/User.js";
import { runPasswordResetTransaction } from "./passwordResetTransaction.js";

export async function completePasswordResetTransaction(
    resetId: mongoose.Types.ObjectId,
    tokenHash: string,
    passwordHash: string
): Promise<boolean> {
    const session = await mongoose.startSession();
    let changed = false;
    await runPasswordResetTransaction(session, async () => {
        changed = false;
        const consumedReset = await PasswordReset.findOneAndUpdate(
            {
                _id: resetId,
                resetTokenHash: tokenHash,
                verifiedAt: { $ne: null },
                consumedAt: null,
                expiresAt: { $gt: new Date() },
            },
            {
                $set: { consumedAt: new Date() },
                $unset: { resetTokenHash: "" },
            },
            { returnDocument: "after", session }
        ).maxTimeMS(5000);
        if (!consumedReset) return;

        const updateResult = await User.updateOne(
            {
                _id: consumedReset.userId,
                role: "customer",
                isActive: true,
            },
            { $set: { passwordHash }, $inc: { tokenVersion: 1 } },
            { session }
        ).maxTimeMS(5000);
        if (updateResult.matchedCount !== 1) {
            throw new Error("Reset customer unavailable");
        }
        changed = true;
    });
    return changed;
}
