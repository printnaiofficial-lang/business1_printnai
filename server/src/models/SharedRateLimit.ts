import mongoose, { Schema } from "mongoose";
import type { Document } from "mongoose";

interface ISharedRateLimit extends Document {
    key: string;
    count: number;
    expiresAt: Date;
}

const schema = new Schema<ISharedRateLimit>({
    key: { type: String, required: true },
    count: { type: Number, required: true, default: 0 },
    expiresAt: { type: Date, required: true },
});
schema.index({ key: 1 }, { unique: true, name: "shared_rate_limit_key_unique" });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "shared_rate_limit_expires_ttl" });

export const SharedRateLimit = mongoose.models.SharedRateLimit ?? mongoose.model<ISharedRateLimit>("SharedRateLimit", schema);
