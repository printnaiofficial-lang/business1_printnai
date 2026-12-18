import mongoose, { Document, Schema } from "mongoose";
export const ORDER_STATUSES = [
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
    "rejected",
    "failed",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];


export type EstimateStatus = "pending" | "sent";
export type ManualPaymentVerificationMethod =
    | "customer_utr"
    | "manual_off_platform";
export type OrderPaymentMethod = "upi_direct" | "razorpay";

export interface IOrder extends Document {
    order_number: string;
    idempotency_fingerprint?: string;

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
    payment_method?: OrderPaymentMethod;
    razorpay_order_id?: string;
    razorpay_payment_id?: string;
    razorpay_signature?: string;
    razorpay_order_creation_state?: "creating" | "uncertain" | "completed";
    razorpay_order_creation_started_at?: Date;
    payment_utr?: string;
    payment_proof_url?: string;
    payment_submitted_at?: Date;
    payment_verified_at?: Date;
    payment_verification_audit: Array<{
        shop_owner_id: mongoose.Types.ObjectId;
        method: ManualPaymentVerificationMethod;
        evidence_reference: string;
        verified_at: Date;
    }>;
    payment_rejection_reason?: string;
    payment_claims: Array<{
        utr: string;
        submitted_at: Date;
        status: "pending_verification" | "verified" | "rejected";
        rejection_reason?: string;
        decided_by?: mongoose.Types.ObjectId;
        decided_at?: Date;
    }>;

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

        // Optional request fingerprint used to reject key reuse with a
        // different order payload. It is excluded from normal query results.
        idempotency_fingerprint: {
            type: String,
            select: false,
            match: /^[a-f0-9]{64}$/,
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
            enum: ORDER_STATUSES,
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
            max: 1440,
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
        razorpay_order_creation_state: {
            type: String,
            enum: ["creating", "uncertain", "completed"],
            default: undefined,
        },
        razorpay_order_creation_started_at: {
            type: Date,
            default: undefined,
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

        payment_method: {
            type: String,
            enum: ["upi_direct", "razorpay"],
            default: undefined,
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

        payment_verification_audit: {
            type: [
                new Schema(
                    {
                        shop_owner_id: {
                            type: Schema.Types.ObjectId,
                            ref: "User",
                            required: true,
                        },
                        method: {
                            type: String,
                            enum: ["customer_utr", "manual_off_platform"],
                            required: true,
                        },
                        evidence_reference: {
                            type: String,
                            required: true,
                            trim: true,
                            maxlength: 120,
                        },
                        verified_at: {
                            type: Date,
                            required: true,
                        },
                    },
                    { _id: false }
                ),
            ],
            default: [],
        },

        payment_rejection_reason: {
            type: String,
            default: "",
            trim: true,
            maxlength: 500,
        },

        // Keep every UPI claim and shop decision; the scalar payment_utr and
        // payment_status fields remain the current-claim compatibility view.
        payment_claims: {
            type: [
                new Schema(
                    {
                        utr: { type: String, required: true, trim: true, maxlength: 30 },
                        submitted_at: { type: Date, required: true },
                        status: {
                            type: String,
                            enum: ["pending_verification", "verified", "rejected"],
                            required: true,
                        },
                        rejection_reason: { type: String, trim: true, maxlength: 500 },
                        decided_by: { type: Schema.Types.ObjectId, ref: "User" },
                        decided_at: Date,
                    },
                    { _id: false }
                ),
            ],
            default: [],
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

// Deployment must provision this index before accepting UPI submissions.
// Multikey uniqueness prevents the same reference being claimed by two orders.
orderSchema.index(
    { "payment_claims.utr": 1 },
    {
        unique: true,
        name: "payment_claims_utr_unique",
        partialFilterExpression: { "payment_claims.utr": { $type: "string" } },
    }
);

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
