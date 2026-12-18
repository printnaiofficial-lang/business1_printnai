import mongoose, { Document, Schema } from "mongoose";

export interface IAdminSettings extends Document {
    scope: "platform";
    supportEmail: string;
    supportPhone: string;
    createdAt: Date;
    updatedAt: Date;
}

const adminSettingsSchema = new Schema<IAdminSettings>(
    {
        scope: {
            type: String,
            enum: ["platform"],
            default: "platform",
            required: true,
            unique: true,
        },
        supportEmail: {
            type: String,
            trim: true,
            lowercase: true,
            maxlength: 254,
            default: "",
        },
        supportPhone: {
            type: String,
            trim: true,
            maxlength: 32,
            default: "",
        },
    },
    {
        collection: "admin_settings",
        timestamps: true,
    }
);

export const AdminSettings = mongoose.model<IAdminSettings>(
    "AdminSettings",
    adminSettingsSchema
);
