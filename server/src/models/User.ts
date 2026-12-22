import mongoose, { Document, Schema } from "mongoose";

export type UserRole =
    | "customer"
    | "shop_owner"
    | "shop_staff"
    | "admin";

export interface IUser extends Document {
    name: string;
    email: string;
    phone?: string;
    passwordHash: string;
    googleId?: string;
    tokenVersion: number;
    role: UserRole;
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
}

const userSchema = new Schema<IUser>(
    {
        name: {
            type: String,
            required: true,
            trim: true,
        },

        email: {
            type: String,
            required: true,
            unique: true,
            lowercase: true,
            trim: true,
        },

        phone: {
            type: String,
            trim: true,
        },

        passwordHash: {
            type: String,
            required: true,
        },

        googleId: {
            type: String,
            unique: true,
            sparse: true,
        },

        tokenVersion: {
            type: Number,
            required: true,
            default: 0,
            min: 0,
        },

        role: {
            type: String,
            enum: ["customer", "shop_owner", "shop_staff", "admin"],
            default: "customer",
        },

        isActive: {
            type: Boolean,
            default: true,
        },
    },
    {
        timestamps: true,
    }
);

export const User = mongoose.model<IUser>("User", userSchema);