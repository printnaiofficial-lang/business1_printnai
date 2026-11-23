import razorpay from "../config/razorpay.js";
import crypto from "crypto";
import { Router, Response } from "express";
import mongoose from "mongoose";
import { Order } from "../models/Order.js";
import { UploadedFile } from "../models/UploadedFile.js";
import { Shop } from "../models/Shop.js";
import {
    authenticate,
    AuthRequest,
} from "../middleware/auth.js";

const router = Router();

/*
|--------------------------------------------------------------------------
| Helper: Parse page ranges
|--------------------------------------------------------------------------
*/

function parsePageRanges(
    input: string,
    totalPages: number
): number[] {
    if (!input.trim()) {
        return [];
    }

    const pages = new Set<number>();

    const parts = input
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);

    for (const part of parts) {
        if (part.includes("-")) {
            const [startText, endText] = part
                .split("-")
                .map((value) => value.trim());

            const start = Number(startText);
            const end = Number(endText);

            if (
                !Number.isInteger(start) ||
                !Number.isInteger(end) ||
                start < 1 ||
                end < start ||
                end > totalPages
            ) {
                throw new Error(
                    `Invalid page range: ${part}`
                );
            }

            for (
                let page = start;
                page <= end;
                page++
            ) {
                pages.add(page);
            }
        } else {
            const page = Number(part);

            if (
                !Number.isInteger(page) ||
                page < 1 ||
                page > totalPages
            ) {
                throw new Error(
                    `Invalid page number: ${part}`
                );
            }

            pages.add(page);
        }
    }

    return Array.from(pages).sort(
        (a, b) => a - b
    );
}

/*
|--------------------------------------------------------------------------
| GET CUSTOMER ORDERS
|--------------------------------------------------------------------------
|
| Returns order history.
|
| IMPORTANT:
| The actual document may already have been deleted after
| the order was collected. That is intentional.
|
| The order's printing details remain available.
|--------------------------------------------------------------------------
*/

router.get(
    "/",
    authenticate,
    async (
        req: AuthRequest,
        res: Response
    ) => {
        try {
            const orders = await Order.find({
                customer_id:
                    req.user!.userId,
            })
                .sort({ _id: -1 })
                .lean();

            return res.json({
                success: true,

                orders: orders.map((order) => ({
                    id:
                        order._id.toString(),

                    orderNumber:
                        order.order_number,

                    shopId:
                        order.shop_id.toString(),

                    // ==================================================
                    // DOCUMENT INFORMATION
                    // ==================================================

                    fileName:
                        order.file_name,

                    // ==================================================
                    // PRINTING INFORMATION
                    // ==================================================

                    totalPages:
                        order.total_pages,

                    copies:
                        order.copies,

                    paperSize:
                        order.paper_size,

                    sides:
                        order.sides,

                    colorMode:
                        order.color_mode,

                    pageSelection:
                        order.pageSelection,

                    customPages:
                        order.customPages,

                    colorPages:
                        order.colorPages,

                    bwPages:
                        order.bwPages,

                    pagesPerSide:
                        order.pagesPerSide,

                    // ==================================================
                    // ORDER INFORMATION
                    // ==================================================

                    status:
                        order.status,

                    finalPrice: order.final_price ?? null,
                    estimateStatus: order.estimate_status,
                    estimateNote: order.estimate_note ?? "",
                    paymentQrUrl: order.payment_qr_url ?? "",
                    paymentUpiId: order.payment_upi_id ?? "",
                    paymentStatus: order.payment_status ?? "not_submitted",
                    paymentUtr: order.payment_utr ?? "",

                    // ==================================================
                    // DOCUMENT AVAILABILITY
                    // ==================================================
                    //
                    // file_path may have been removed after collection.
                    //
                    // This tells the frontend whether the actual
                    // document still exists.
                    //
                    // Do NOT use this to expose the physical path.
                    //
                    // ==================================================

                    documentAvailable:
                        Boolean(
                            order.file_path
                        ),
                })),
            });
        } catch (error) {
            console.error(
                "Get orders error:",
                error
            );

            return res.status(500).json({
                success: false,
                message:
                    "Failed to load orders",
            });
        }
    }
);


/*
|--------------------------------------------------------------------------
| GET SINGLE CUSTOMER ORDER
|--------------------------------------------------------------------------
*/

router.get(
    "/:orderId",
    authenticate,
    async (
        req: AuthRequest,
        res: Response,
    ) => {
        try {
            const orderId =
                String(req.params.orderId);

            if (
                !mongoose.Types.ObjectId.isValid(
                    orderId
                )
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid order ID",
                });
            }

            const order =
                await Order.findOne({
                    _id: orderId,
                    customer_id:
                        req.user!.userId,
                }).lean();

            if (!order) {
                return res.status(404).json({
                    success: false,
                    message:
                        "Order not found",
                });
            }

            return res.json({
                success: true,

                order: {
                    id:
                        order._id.toString(),

                    orderNumber:
                        order.order_number,

                    shopId:
                        order.shop_id.toString(),

                    // ==================================================
                    // FILE INFORMATION
                    // ==================================================

                    fileId:
                        order.file_id?.toString(),

                    fileName:
                        order.file_name,

                    documentAvailable:
                        Boolean(
                            order.file_path
                        ),

                    // ==================================================
                    // PRINTING INFORMATION
                    // ==================================================

                    totalPages:
                        order.total_pages,

                    copies:
                        order.copies,

                    paperSize:
                        order.paper_size,

                    sides:
                        order.sides,

                    colorMode:
                        order.color_mode,

                    pageSelection:
                        order.pageSelection,

                    customPages:
                        order.customPages,

                    colorPages:
                        order.colorPages,

                    bwPages:
                        order.bwPages,

                    pagesPerSide:
                        order.pagesPerSide,

                    // ==================================================
                    // ORDER INFORMATION
                    // ==================================================

                    status:
                        order.status,
                    finalPrice: order.final_price ?? null,
                    estimateStatus: order.estimate_status,
                    estimateNote: order.estimate_note ?? "",
                },
            });
        } catch (error) {
            console.error(
                "Get order error:",
                error
            );

            return res.status(500).json({
                success: false,
                message:
                    "Failed to load order",
            });
        }
    }
);

/*
|--------------------------------------------------------------------------
| CREATE ORDER
|--------------------------------------------------------------------------
*/

router.post(
    "/",
    authenticate,
    async (
        req: AuthRequest,
        res: Response
    ) => {
        try {
            const {
                shopId,
                fileId,

                copies = 1,
                paperSize = "A4",
                sides = "single",

                pageSelection = "all",
                customPages = "",

                colorPages = "",
                bwPages = "",

                pagesPerSide = 1,
            } = req.body;

            /*
            |--------------------------------------------------------------------------
            | Basic validation
            |--------------------------------------------------------------------------
            */

            if (!shopId || !fileId) {
                return res.status(400).json({
                    success: false,
                    message:
                        "shopId and fileId are required",
                });
            }

            if (
                !mongoose.Types.ObjectId.isValid(
                    shopId
                )
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid shop ID",
                });
            }

            if (
                !mongoose.Types.ObjectId.isValid(
                    fileId
                )
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid file ID",
                });
            }

            /*
            |--------------------------------------------------------------------------
            | Validate file ownership
            |--------------------------------------------------------------------------
            */

            const uploadedFile =
                await UploadedFile.findOne({
                    _id: fileId,
                    user_id:
                        req.user!.userId,
                });

            if (!uploadedFile) {
                return res.status(404).json({
                    success: false,
                    message:
                        "Uploaded file not found",
                });
            }

            /*
            |--------------------------------------------------------------------------
            | Validate shop
            |--------------------------------------------------------------------------
            */

            const shop = await Shop.findById(shopId);

            if (!shop) {
                return res.status(404).json({
                    success: false,
                    message: "Selected shop was not found.",
                });
            }

            /*
            |--------------------------------------------------------------------------
            | Validate copies
            |--------------------------------------------------------------------------
            */

            const parsedCopies =
                Number(copies);

            if (
                !Number.isInteger(
                    parsedCopies
                ) ||
                parsedCopies < 1 ||
                parsedCopies > 100
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Copies must be between 1 and 100",
                });
            }

            /*
            |--------------------------------------------------------------------------
            | Validate paper size
            |--------------------------------------------------------------------------
            */

            const validPaperSizes = [
                "A4",
                "A3",
                "Letter",
            ];

            if (
                !validPaperSizes.includes(
                    paperSize
                )
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid paper size",
                });
            }

            /*
            |--------------------------------------------------------------------------
            | Validate sides
            |--------------------------------------------------------------------------
            */

            if (
                ![
                    "single",
                    "double",
                ].includes(sides)
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid printing side",
                });
            }

            /*
            |--------------------------------------------------------------------------
            | Validate pages per side
            |--------------------------------------------------------------------------
            */

            const validPagesPerSide = [
                1,
                2,
                4,
                6,
                9,
                16,
            ];

            const parsedPagesPerSide =
                Number(pagesPerSide);

            if (
                !validPagesPerSide.includes(
                    parsedPagesPerSide
                )
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid pages per side",
                });
            }

            /*
            |--------------------------------------------------------------------------
            | Validate page selection
            |--------------------------------------------------------------------------
            */

            if (
                ![
                    "all",
                    "custom",
                ].includes(pageSelection)
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid page selection",
                });
            }

            /*
            |--------------------------------------------------------------------------
            | Determine selected pages
            |--------------------------------------------------------------------------
            */

            let selectedPages: number[];

            try {
                if (
                    pageSelection ===
                    "custom"
                ) {
                    if (
                        !customPages ||
                        !customPages.trim()
                    ) {
                        return res.status(400).json({
                            success: false,
                            message:
                                "Custom pages are required",
                        });
                    }

                    selectedPages =
                        parsePageRanges(
                            customPages,
                            uploadedFile.total_pages
                        );
                } else {
                    selectedPages =
                        Array.from(
                            {
                                length:
                                    uploadedFile.total_pages,
                            },
                            (_, index) =>
                                index + 1
                        );
                }
            } catch (error) {
                return res.status(400).json({
                    success: false,
                    message:
                        error instanceof Error
                            ? error.message
                            : "Invalid page selection",
                });
            }

            /*
            |--------------------------------------------------------------------------
            | Parse color / B&W pages
            |--------------------------------------------------------------------------
            */

            let parsedColorPages: number[] =
                [];

            let parsedBwPages: number[] =
                [];

            try {
                if (
                    colorPages &&
                    colorPages.trim()
                ) {
                    parsedColorPages =
                        parsePageRanges(
                            colorPages,
                            uploadedFile.total_pages
                        );
                }

                if (
                    bwPages &&
                    bwPages.trim()
                ) {
                    parsedBwPages =
                        parsePageRanges(
                            bwPages,
                            uploadedFile.total_pages
                        );
                }
            } catch (error) {
                return res.status(400).json({
                    success: false,
                    message:
                        error instanceof Error
                            ? error.message
                            : "Invalid color/B&W pages",
                });
            }

            /*
            |--------------------------------------------------------------------------
            | Ensure color/B&W pages are inside selected pages
            |--------------------------------------------------------------------------
            */

            const selectedPageSet =
                new Set(selectedPages);

            const invalidColorPage =
                parsedColorPages.find(
                    (page) =>
                        !selectedPageSet.has(
                            page
                        )
                );

            if (
                invalidColorPage !==
                undefined
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        `Color page ${invalidColorPage} is not in the selected pages`,
                });
            }

            const invalidBwPage =
                parsedBwPages.find(
                    (page) =>
                        !selectedPageSet.has(
                            page
                        )
                );

            if (
                invalidBwPage !==
                undefined
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        `B&W page ${invalidBwPage} is not in the selected pages`,
                });
            }

            /*
            |--------------------------------------------------------------------------
            | Prevent same page being both color and B&W
            |--------------------------------------------------------------------------
            */

            const colorPageSet =
                new Set(parsedColorPages);

            const overlappingPage =
                parsedBwPages.find(
                    (page) =>
                        colorPageSet.has(
                            page
                        )
                );

            if (
                overlappingPage !==
                undefined
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        `Page ${overlappingPage} cannot be both color and B&W`,
                });
            }

            /*
            |--------------------------------------------------------------------------
            | Determine color mode
            |--------------------------------------------------------------------------
            */

            let colorMode:
                | "bw"
                | "color";

            if (
                parsedColorPages.length > 0
            ) {
                colorMode = "color";
            } else {
                colorMode = "bw";
            }

            /*
            |--------------------------------------------------------------------------
            | SERVER-SIDE PRICE CALCULATION
            |--------------------------------------------------------------------------
            */

            const colorCount =
                parsedColorPages.length;

            const bwCount =
                selectedPages.length -
                colorCount;

            if (bwCount < 0) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid color page selection",
                });
            }

            const bwPrice =
                bwCount * 1;

            const colorPrice =
                colorCount * 5;

            let basePrice =
                bwPrice + colorPrice;

            /*
            |--------------------------------------------------------------------------
            | Double-side adjustment
            |--------------------------------------------------------------------------
            */

            if (sides === "double") {
                basePrice *= 0.5;
            }

            /*
            |--------------------------------------------------------------------------
            | Create order number
            |--------------------------------------------------------------------------
            */

            const orderNumber =
                `PN-${Date.now()}-${Math.floor(
                    Math.random() * 1000
                )}`;

            /*
            |--------------------------------------------------------------------------
            | Create order
            |--------------------------------------------------------------------------
            */

            const order =
                await Order.create({
                    order_number:
                        orderNumber,

                    customer_id:
                        req.user!.userId,

                    shop_id:
                        shop._id,
                    payment_qr_url: shop.payment_qr_url,
                    payment_upi_id: shop.upi_id,
                    payment_status: "not_submitted",
                    file_id:
                        uploadedFile._id,

                    file_name:
                        uploadedFile.file_name,

                    file_path:
                        uploadedFile.file_path,

                    file_type:
                        uploadedFile.file_type,

                    file_size:
                        uploadedFile.file_size,

                    total_pages:
                        selectedPages.length,

                    copies:
                        parsedCopies,

                    paper_size:
                        paperSize,

                    sides,

                    color_mode:
                        colorMode,

                    pageSelection,

                    customPages,

                    colorPages,

                    bwPages,

                    pagesPerSide:
                        parsedPagesPerSide,


                    price_estimate: basePrice * parsedCopies,

                    estimate_status: "pending",
                    status: "placed",
                });

            /*
            |--------------------------------------------------------------------------
            | Response
            |--------------------------------------------------------------------------
            */

            return res.status(201).json({
                success: true,

                message:
                    "Print order created successfully",

                order: {
                    id:
                        order._id.toString(),

                    orderNumber:
                        order.order_number,

                    shopId:
                        order.shop_id.toString(),

                    fileId:
                        order.file_id.toString(),

                    fileName:
                        order.file_name,

                    totalPages:
                        order.total_pages,

                    copies:
                        order.copies,

                    paperSize:
                        order.paper_size,

                    sides:
                        order.sides,

                    colorMode:
                        order.color_mode,

                    pageSelection:
                        order.pageSelection,

                    customPages:
                        order.customPages,

                    colorPages:
                        order.colorPages,

                    bwPages:
                        order.bwPages,

                    pagesPerSide:
                        order.pagesPerSide,

                    status:
                        order.status,
                },
            });
        } catch (error) {
            console.error(
                "Create order error:",
                error
            );

            return res.status(500).json({
                success: false,
                message:
                    "Failed to create order",
            });
        }
    }
);
// ==================================================
// CREATE RAZORPAY PAYMENT ORDER
// ==================================================

router.post(
    "/:orderId/create-payment",
    authenticate,
    async (req: AuthRequest, res: Response) => {
        try {
            if (!req.user) {
                return res.status(401).json({
                    success: false,
                    message: "Authentication required",
                });
            }

            if (req.user.role !== "customer") {
                return res.status(403).json({
                    success: false,
                    message: "Only customers can create payments",
                });
            }

            const orderId = String(req.params.orderId);

            if (!mongoose.isValidObjectId(orderId)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid order ID",
                });
            }

            const order = await Order.findOne({
                _id: orderId,
                customer_id: req.user.userId,
            });

            if (!order) {
                return res.status(404).json({
                    success: false,
                    message: "Order not found",
                });
            }

            if (
                order.status !== "awaiting_payment" ||
                order.final_price == null ||
                !Number.isFinite(order.final_price) ||
                order.final_price <= 0
            ) {
                return res.status(409).json({
                    success: false,
                    message: "Order is not ready for payment",
                });
            }

            if (!process.env.RAZORPAY_KEY_ID) {
                return res.status(500).json({
                    success: false,
                    message: "Payment configuration is missing",
                });
            }

            // Reuse an existing Razorpay order
            if (order.razorpay_order_id) {
                return res.json({
                    success: true,
                    keyId: process.env.RAZORPAY_KEY_ID,
                    razorpayOrderId: order.razorpay_order_id,
                    amount: Math.round(order.final_price * 100),
                    currency: "INR",
                    orderNumber: order.order_number,
                });
            }

            const amountInPaise = Math.round(
                order.final_price * 100
            );

            const razorpayOrder = await razorpay.orders.create({
                amount: amountInPaise,
                currency: "INR",
                receipt: `PN-${order.order_number}`.slice(0, 40),
                notes: {
                    printnaiOrderId: order._id.toString(),
                    orderNumber: order.order_number,
                },
            });

            order.razorpay_order_id = razorpayOrder.id;

            await order.save();

            return res.status(201).json({
                success: true,
                keyId: process.env.RAZORPAY_KEY_ID,
                razorpayOrderId: razorpayOrder.id,
                amount: amountInPaise,
                currency: "INR",
                orderNumber: order.order_number,
            });

        } catch (error) {
            console.error("Razorpay order creation error:", error);

            return res.status(500).json({
                success: false,
                message: "Unable to create payment order",
            });
        }
    }
);


// ==================================================
// VERIFY RAZORPAY PAYMENT
// ==================================================

router.post(
    "/:orderId/verify-payment",
    authenticate,
    async (req: AuthRequest, res: Response) => {
        try {
            if (!req.user) {
                return res.status(401).json({
                    success: false,
                    message: "Authentication required",
                });
            }

            if (req.user.role !== "customer") {
                return res.status(403).json({
                    success: false,
                    message: "Only customers can verify payments",
                });
            }

            const orderId = String(req.params.orderId);

            if (!mongoose.isValidObjectId(orderId)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid order ID",
                });
            }

            const {
                razorpay_order_id,
                razorpay_payment_id,
                razorpay_signature,
            } = req.body;

            if (
                !razorpay_order_id ||
                !razorpay_payment_id ||
                !razorpay_signature
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Payment verification details are missing",
                });
            }

            const order = await Order.findOne({
                _id: orderId,
                customer_id: req.user.userId,
            });

            if (!order) {
                return res.status(404).json({
                    success: false,
                    message: "Order not found",
                });
            }

            // Handle an already confirmed payment safely
            if (
                order.status === "confirmed" &&
                order.razorpay_payment_id === razorpay_payment_id
            ) {
                return res.json({
                    success: true,
                    message: "Payment already verified",
                    paymentStatus: "verified",
                    orderStatus: "confirmed",
                });
            }

            if (
                order.status !== "awaiting_payment" ||
                order.razorpay_order_id !== razorpay_order_id
            ) {
                return res.status(409).json({
                    success: false,
                    message: "Order is not awaiting this payment",
                });
            }

            const secret = process.env.RAZORPAY_KEY_SECRET;

            if (!secret) {
                return res.status(500).json({
                    success: false,
                    message: "Payment verification is not configured",
                });
            }

            // Generate expected HMAC signature
            const expectedSignature = crypto
                .createHmac("sha256", secret)
                .update(
                    `${razorpay_order_id}|${razorpay_payment_id}`
                )
                .digest("hex");

            const expectedBuffer = Buffer.from(
                expectedSignature,
                "hex"
            );

            const receivedBuffer = Buffer.from(
                String(razorpay_signature),
                "hex"
            );

            if (
                expectedBuffer.length !== receivedBuffer.length ||
                !crypto.timingSafeEqual(
                    expectedBuffer,
                    receivedBuffer
                )
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid payment signature",
                });
            }

            // Independently verify payment with Razorpay
            const payment = await razorpay.payments.fetch(
                razorpay_payment_id
            );

            const expectedAmount = Math.round(
                order.final_price! * 100
            );

            if (
                payment.order_id !== razorpay_order_id ||
                payment.status !== "captured" ||
                payment.amount !== expectedAmount ||
                payment.currency !== "INR"
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Payment has not been successfully captured",
                });
            }

            // Save verified payment
            order.razorpay_payment_id = razorpay_payment_id;
            order.razorpay_signature = razorpay_signature;
            order.payment_status = "verified";
            order.payment_verified_at = new Date();
            order.status = "confirmed";

            await order.save();

            // Notify customer and shop
            const io = req.app.get("io");

            const updateData = {
                orderId: order._id.toString(),
                orderNumber: order.order_number,
                status: "confirmed",
                paymentStatus: "verified",
                finalPrice: order.final_price,
            };

            io?.to(`order:${order._id.toString()}`).emit(
                "order:status-updated",
                updateData
            );

            io?.to(`shop:${order.shop_id.toString()}`).emit(
                "order:status-updated",
                updateData
            );

            return res.json({
                success: true,
                message: "Payment verified successfully",
                paymentStatus: "verified",
                orderStatus: "confirmed",
            });

        } catch (error) {
            console.error("Payment verification error:", error);

            return res.status(500).json({
                success: false,
                message: "Unable to verify payment",
            });
        }
    }
);


// ==================================================
// CUSTOMER ACCEPTS OR REJECTS SHOP QUOTATION
// ==================================================

router.patch(
    "/:orderId/quote-response",
    authenticate,
    async (req: AuthRequest, res: Response) => {
        try {
            if (!req.user) {
                return res.status(401).json({
                    success: false,
                    message: "Authentication required",
                });
            }

            const orderId = String(req.params.orderId);
            const { decision } = req.body;

            if (!mongoose.Types.ObjectId.isValid(orderId)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid order ID",
                });
            }

            if (decision !== "accept" && decision !== "reject") {
                return res.status(400).json({
                    success: false,
                    message: "Decision must be accept or reject",
                });
            }

            // Only the customer who owns this order may respond.
            const order = await Order.findOne({
                _id: orderId,
                customer_id: req.user.userId,
            });

            if (!order) {
                return res.status(404).json({
                    success: false,
                    message: "Order not found",
                });
            }

            // The shop must send a quotation before the customer responds.
            if (
                order.status !== "placed" ||
                order.estimate_status !== "sent"
            ) {
                return res.status(409).json({
                    success: false,
                    message: "This order is not awaiting a quotation response",
                });
            }

            if (decision === "accept") {
                order.status = "awaiting_payment";
                order.accepted_at = new Date();
            } else {
                order.status = "rejected";
            }

            await order.save();

            // Notify clients subscribed to this order.
            const io = req.app.get("io");

            io?.to(`order:${order._id.toString()}`).emit(
                "order:status-updated",
                {
                    orderId: order._id.toString(),
                    orderNumber: order.order_number,
                    status: order.status,
                    finalPrice: order.final_price,
                    estimatedTimeMinutes: order.estimated_time_minutes ?? null,
                    estimateStatus: order.estimate_status ?? "pending",
                    estimateNote: order.estimate_note ?? "",
                    estimated_time_minutes: order.estimated_time_minutes,
                    estimate_status: order.estimate_status,
                    estimate_note: order.estimate_note,
                    accepted_at: order.accepted_at,
                }
            );

            return res.json({
                success: true,
                message:
                    decision === "accept"
                        ? "Quotation accepted successfully"
                        : "Quotation rejected successfully",
                order: {
                    id: order._id.toString(),
                    orderNumber: order.order_number,
                    status: order.status,
                    finalPrice: order.final_price,
                    estimatedTimeMinutes: order.estimated_time_minutes,
                    estimateStatus: order.estimate_status,
                    estimateNote: order.estimate_note,
                    acceptedAt: order.accepted_at,
                },
            });

        } catch (error) {
            console.error(
                "Customer quotation response error:",
                error
            );

            return res.status(500).json({
                success: false,
                message: "Failed to respond to quotation",
            });
        }
    }
);

/**
 * CUSTOMER SUBMITS PAYMENT DETAILS
 */
router.post(
    "/:orderId/payment-proof",
    authenticate,
    async (req: AuthRequest, res: Response) => {
        try {
            if (!req.user || req.user.role !== "customer") {
                return res.status(403).json({
                    success: false,
                    message: "Only customers can submit payment details",
                });
            }

            const orderId = String(req.params.orderId);

            if (!mongoose.Types.ObjectId.isValid(orderId)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid order ID",
                });
            }

            const order = await Order.findOne({
                _id: orderId,
                customer_id: req.user.userId,
            });

            if (!order) {
                return res.status(404).json({
                    success: false,
                    message: "Order not found",
                });
            }

            if (order.status !== "awaiting_payment") {
                return res.status(409).json({
                    success: false,
                    message: "Accept the quotation before submitting payment",
                });
            }

            if (order.payment_status === "verified") {
                return res.status(409).json({
                    success: false,
                    message: "Payment has already been verified",
                });
            }

            const utr =
                typeof req.body.utr === "string"
                    ? req.body.utr.trim()
                    : "";

            if (!/^[A-Za-z0-9]{8,30}$/.test(utr)) {
                return res.status(400).json({
                    success: false,
                    message: "Enter a valid UTR/reference number",
                });
            }

            order.payment_utr = utr;
            order.payment_status = "pending_verification";
            order.payment_submitted_at = new Date();
            order.payment_rejection_reason = "";
            order.status = "payment_submitted";

            await order.save();

            const io = req.app.get("io");

            io?.to(`order:${order._id.toString()}`).emit(
                "order:status-updated",
                {
                    orderId: order._id.toString(),
                    orderNumber: order.order_number,
                    status: order.status,
                    paymentStatus: order.payment_status,
                }
            );

            return res.json({
                success: true,
                message: "Payment details submitted. Waiting for shop verification.",
                order: {
                    id: order._id.toString(),
                    status: order.status,
                    paymentStatus: order.payment_status,
                },
            });
        } catch (error) {
            console.error("Payment proof error:", error);

            return res.status(500).json({
                success: false,
                message: "Failed to submit payment details",
            });
        }
    }
);


export default router;