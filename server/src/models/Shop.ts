
import mongoose, { Document, Schema } from "mongoose";

export interface IShop extends Document {
    approvalStatus: "pending" | "approved" | "rejected";
    rejectionReason?: string;
    approvedAt?: Date;
    approvedBy?: mongoose.Types.ObjectId;
    name: string;
    address: string;
    owner_id?: mongoose.Types.ObjectId;

    owner_name?: string;
    phone?: string;
    city?: string;
    state?: string;
    pincode?: string;

    shop_photo_url?: string;
    // Add inside your existing Shop schema definition.

    payment_qr_url?: string;
    upi_id?: string;

    latitude?: number;
    longitude?: number;

    prices: {
        bw_single: number;
        bw_double: number;
        color_single: number;
        color_double: number;
    };

    distance_km?: number;
    wait_minutes?: number;
    is_open: boolean;
}

const shopSchema = new Schema<IShop>(
    {
        approvalStatus: {
            type: String,
            enum: ["pending", "approved", "rejected"],
            default: "pending",
            index: true,
        },

        rejectionReason: {
            type: String,
            trim: true,
            maxlength: 500,
            default: "",
        },

        approvedAt: {
            type: Date,
        },

        approvedBy: {
            type: Schema.Types.ObjectId,
            ref: "User",
        },
        name: {
            type: String,
            required: true,
            trim: true,
        },

        address: {
            type: String,
            required: true,
            trim: true,
        },

        owner_id: {
            type: Schema.Types.ObjectId,
            ref: "User",
            index: true,
        },

        owner_name: {
            type: String,
            trim: true,
        },

        phone: {
            type: String,
            trim: true,
        },

        city: {
            type: String,
            trim: true,
        },

        state: {
            type: String,
            trim: true,
        },

        pincode: {
            type: String,
            trim: true,
            match: /^\d{6}$/,
        },

        shop_photo_url: {
            type: String,
            trim: true,
        },

        payment_qr_url: {
            type: String,
            trim: true,
        },
        upi_id: {
            type: String,
            trim: true,
            maxlength: 100,
            default: "",
        },

        latitude: {
            type: Number,
            min: -90,
            max: 90,
        },

        longitude: {
            type: Number,
            min: -180,
            max: 180,
        },

        prices: {
            bw_single: {
                type: Number,
                default: 0,
                min: 0,
            },
            bw_double: {
                type: Number,
                default: 0,
                min: 0,
            },
            color_single: {
                type: Number,
                default: 0,
                min: 0,
            },
            color_double: {
                type: Number,
                default: 0,
                min: 0,
            },
        },

        distance_km: {
            type: Number,
            min: 0,
        },

        wait_minutes: {
            type: Number,
            min: 0,
        },

        is_open: {
            type: Boolean,
            default: true,
        },
    },
    {
        collection: "shops",
        timestamps: true,
    }
);

export const Shop = mongoose.model<IShop>("Shop", shopSchema);
