import mongoose, { Document, Schema } from "mongoose";

export const ADMIN_ACTIVITY_ACTIONS = [
    "admin_login",
    "shop_approved",
    "shop_rejected",
    "shop_deleted",
] as const;

export type AdminActivityAction = (typeof ADMIN_ACTIVITY_ACTIONS)[number];
export type AdminActivityTargetType = "authentication" | "shop";

export interface IAdminActivityLog extends Document {
    adminId: mongoose.Types.ObjectId;
    action: AdminActivityAction;
    description: string;
    targetType?: AdminActivityTargetType;
    targetId?: mongoose.Types.ObjectId;
    createdAt: Date;
}

const adminActivityLogSchema = new Schema<IAdminActivityLog>(
    {
        adminId: {
            type: Schema.Types.ObjectId,
            ref: "User",
            required: true,
        },
        action: {
            type: String,
            enum: ADMIN_ACTIVITY_ACTIONS,
            required: true,
        },
        description: {
            type: String,
            required: true,
            trim: true,
            maxlength: 240,
        },
        targetType: {
            type: String,
            enum: ["authentication", "shop"],
        },
        targetId: {
            type: Schema.Types.ObjectId,
        },
    },
    {
        collection: "admin_activity_logs",
        timestamps: { createdAt: true, updatedAt: false },
    }
);

adminActivityLogSchema.index({ createdAt: -1 });
adminActivityLogSchema.index({ action: 1, createdAt: -1 });
adminActivityLogSchema.index({ adminId: 1, createdAt: -1 });
adminActivityLogSchema.index({ description: "text" });

export const AdminActivityLog = mongoose.model<IAdminActivityLog>(
    "AdminActivityLog",
    adminActivityLogSchema
);
