import mongoose, { Document, Schema } from "mongoose";
export type OrderStatus =
    | "placed"
    | "accepted"
    | "awaiting_payment"
    | "payment_submitted"
    | "confirmed"
    | "printing"
    | "ready"
    | "collected"
    | "cancelled"
    | "rejected"
    | "failed"
    | "pending";


export type EstimateStatus = "pending" | "sent";

export interface IOrder extends Document {
    order_number: string;

    customer_id: mongoose.Types.ObjectId;
    shop_id: mongoose.Types.ObjectId;
    file_id: mongoose.Types.ObjectId;

    pageSelection?: "all" | "custom";
    customPages?: string;
    colorPages?: string;
    bwPages?: string;
    pagesPerSide?: number;

    file_name: string;
    file_path: string;
    file_type: string;
    file_size: number;
    total_pages: number;

    copies: number;

    paper_size: "A4" | "A3" | "Letter";

    sides: "single" | "double";

    color_mode: "bw" | "color";

    special_instructions?: string;

    status: OrderStatus;

    price_estimate: number;

    // ============================================================
    // SHOPKEEPER ESTIMATE
    // ============================================================

    estimated_time_minutes?: number;

    final_price?: number;

    estimate_status: EstimateStatus;

    estimate_note?: string;

    // ============================================================
    // ORDER TIMER
    // ============================================================

    /**
     * Time when the shop accepted the order.
     */
    accepted_at?: Date;

    /**
     * 10-minute target deadline.
     */
    completion_deadline?: Date;

    /**
     * Time when the order was marked ready.
     */
    completed_at?: Date;

    /**
     * 15-minute maximum deadline.
     *
     * accepted_at + 15 minutes
     */
    expiration_deadline?: Date;




    // ============================================================
    // PAYMENT DETAILS — snapshot saved when order is created
    // ============================================================

    payment_qr_url: string;
    payment_upi_id: string;

    payment_status:
    | "not_submitted"
    | "pending_verification"
    | "verified"
    | "rejected";
    razorpay_order_id?: string;
    razorpay_payment_id?: string;
    razorpay_signature?: string;
    payment_utr?: string;
    payment_proof_url?: string;
    payment_submitted_at?: Date;
    payment_verified_at?: Date;
    payment_rejection_reason?: string;

}



const orderSchema = new Schema<IOrder>(
    {
        // ============================================================
        // ORDER IDENTIFICATION
        // ============================================================

        order_number: {
            type: String,
            required: true,
            unique: true,
            trim: true,
        },

        // ============================================================
        // USERS / SHOP
        // ============================================================

        customer_id: {
            type: Schema.Types.ObjectId,
            ref: "User",
            required: true,
        },

        shop_id: {
            type: Schema.Types.ObjectId,
            ref: "Shop",
            required: true,
        },

        file_id: {
            type: Schema.Types.ObjectId,
            ref: "UploadedFile",
        },

        // ============================================================
        // FILE INFORMATION
        // ============================================================

        file_name: {
            type: String,
            required: true,
        },

        file_path: {
            type: String,
            required: true,
        },

        file_type: {
            type: String,
            required: true,
        },

        file_size: {
            type: Number,
            required: true,
        },

        total_pages: {
            type: Number,
            required: true,
            min: 1,
        },

        // ============================================================
        // PAGE SELECTION
        // ============================================================

        pageSelection: {
            type: String,
            enum: ["all", "custom"],
            default: "all",
        },

        customPages: {
            type: String,
            default: "",
            trim: true,
        },

        colorPages: {
            type: String,
            default: "",
            trim: true,
        },

        bwPages: {
            type: String,
            default: "",
            trim: true,
        },

        // ============================================================
        // PRINTING OPTIONS
        // ============================================================

        copies: {
            type: Number,
            required: true,
            min: 1,
            default: 1,
        },

        paper_size: {
            type: String,
            enum: ["A4", "A3", "Letter"],
            default: "A4",
        },

        sides: {
            type: String,
            enum: ["single", "double"],
            default: "single",
        },

        pagesPerSide: {
            type: Number,
            enum: [1, 2, 4, 6, 9, 16],
            default: 1,
        },

        color_mode: {
            type: String,
            enum: ["bw", "color"],
            default: "bw",
        },

        // ============================================================
        // SPECIAL INSTRUCTIONS
        // ============================================================

        special_instructions: {
            type: String,
            trim: true,
        },


        // ============================================================
        // ORDER STATUS
        // ============================================================

        status: {
            type: String,
            enum: [
                "pending",
                "placed",
                "accepted",
                "awaiting_payment",
                "payment_submitted",
                "confirmed",
                "printing",
                "ready",
                "collected",
                "cancelled",
            ],
            default: "pending",
        },

        // ============================================================
        // CUSTOMER PRICE ESTIMATE
        // ============================================================

        price_estimate: {
            type: Number,
            required: true,
            min: 0,
        },

        // ============================================================
        // SHOPKEEPER PREPARATION ESTIMATE
        // ============================================================

        estimated_time_minutes: {
            type: Number,
            min: 1,
            max: 20,
        },

        // ============================================================
        // FINAL QUOTED PRICE
        // ============================================================

        final_price: {
            type: Number,
            min: 0,
        },

        // ============================================================
        // ESTIMATE WORKFLOW
        // ============================================================

        estimate_status: {
            type: String,
            enum: ["pending", "sent"],
            default: "pending",
        },

        estimate_note: {
            type: String,
            trim: true,
            maxlength: 300,
        },

        // ============================================================
        // ORDER TIMER
        // ============================================================

        accepted_at: {
            type: Date,
        },

        completion_deadline: {
            type: Date,
            index: true,
        },

        completed_at: {
            type: Date,
        },

        expiration_deadline: {
            type: Date,
            index: true,
        },


        // ============================================================
        // PAYMENT DETAILS
        // ============================================================

        payment_qr_url: {
            type: String,
            default: "",
            maxlength: 2048,
        },

        payment_upi_id: {
            type: String,
            default: "",
            trim: true,
            maxlength: 100,
        },
        razorpay_order_id: {
            type: String,
            default: "",
            trim: true,
            index: true,
        },
        razorpay_payment_id: {
            type: String,
            default: "",
            trim: true,
            index: true,
        },

        razorpay_signature: {
            type: String,
            default: "",
            select: false,
        },

        payment_status: {
            type: String,
            enum: [
                "not_submitted",
                "pending_verification",
                "verified",
                "rejected",
            ],
            default: "not_submitted",
            index: true,
        },

        payment_utr: {
            type: String,
            default: "",
            trim: true,
            maxlength: 100,
        },

        payment_proof_url: {
            type: String,
            default: "",
            maxlength: 2048,
        },

        payment_submitted_at: {
            type: Date,
            default: undefined,
        },

        payment_verified_at: {
            type: Date,
            default: undefined,
        },

        payment_rejection_reason: {
            type: String,
            default: "",
            trim: true,
            maxlength: 500,
        },
    },
    {
        collection: "orders",
        timestamps: false,
    }
);

// ============================================================
// INDEXES
// ============================================================

orderSchema.index({
    shop_id: 1,
    status: 1,
});

orderSchema.index({
    customer_id: 1,
    status: 1,
});





// ============================================================
// MODEL
// ============================================================

export const Order = mongoose.model<IOrder>(
    "Order",
    orderSchema
);