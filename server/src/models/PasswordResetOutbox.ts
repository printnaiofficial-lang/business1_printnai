import mongoose, { Schema } from "mongoose";
import type { Document, Types } from "mongoose";

export interface IPasswordResetOutbox extends Document {
    userId: Types.ObjectId;
    generation: number;
    encryptedCode: string;
    status: "pending" | "processing" | "sent" | "failed";
    attempts: number;
    nextAttemptAt: Date;
    leaseUntil?: Date;
    createdAt: Date;
}

const schema = new Schema<IPasswordResetOutbox>({
    userId: { type: Schema.Types.ObjectId, required: true, ref: "User" },
    generation: { type: Number, required: true },
    encryptedCode: { type: String, required: true, select: false },
    status: { type: String, enum: ["pending", "processing", "sent", "failed"], required: true, default: "pending" },
    attempts: { type: Number, required: true, default: 0 },
    nextAttemptAt: { type: Date, required: true, default: Date.now },
    leaseUntil: Date,
    createdAt: { type: Date, required: true, default: Date.now },
});

schema.index({ userId: 1, generation: 1 }, { unique: true, name: "password_reset_outbox_generation_unique" });
schema.index({ status: 1, nextAttemptAt: 1 }, { name: "password_reset_outbox_due" });
schema.index({ createdAt: 1 }, { expireAfterSeconds: 86400, name: "password_reset_outbox_created_ttl" });

export const PasswordResetOutbox = mongoose.models.PasswordResetOutbox ?? mongoose.model<IPasswordResetOutbox>("PasswordResetOutbox", schema);
