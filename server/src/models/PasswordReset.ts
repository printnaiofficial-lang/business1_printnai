import mongoose, { Schema } from "mongoose";
import type { Document, Types } from "mongoose";

export interface IPasswordReset extends Document {
    userId: Types.ObjectId;
    codeHash: string;
    codeSalt: string;
    attempts: number;
    expiresAt: Date;
    verifiedAt?: Date;
    resetTokenHash?: string;
    consumedAt?: Date;
    generation: number;
    lastRequestedAt?: Date;
    deliveryLeaseUntil?: Date;
}

const passwordResetSchema = new Schema<IPasswordReset>(
    {
        userId: {
            type: Schema.Types.ObjectId,
            ref: "User",
            required: true,
        },
        codeHash: {
            type: String,
            select: false,
        },
        codeSalt: {
            type: String,
            select: false,
        },
        attempts: {
            type: Number,
            required: true,
            default: 0,
        },
        expiresAt: {
            type: Date,
            required: true,
        },
        verifiedAt: Date,
        resetTokenHash: {
            type: String,
            select: false,
        },
        consumedAt: Date,
        generation: { type: Number, required: true, default: 0 },
        lastRequestedAt: Date,
        deliveryLeaseUntil: Date,
    },
    {
        timestamps: true,
    }
);

passwordResetSchema.index({ userId: 1 }, { unique: true, name: "password_reset_user_unique" });
passwordResetSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "password_reset_expires_ttl" });

export const PasswordReset =
    mongoose.models.PasswordReset ??
    mongoose.model<IPasswordReset>("PasswordReset", passwordResetSchema);
