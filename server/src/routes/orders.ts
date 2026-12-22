import {
    createRazorpayOrder,
    fetchRazorpayPayment,
    razorpayDisabled,
} from "../config/razorpay.js";
import crypto from "crypto";
import { Router, Response } from "express";
import mongoose from "mongoose";
import { Order } from "../models/Order.js";
import { UploadedFile, type IUploadedFile } from "../models/UploadedFile.js";
import { Shop } from "../models/Shop.js";
import {
    confirmRazorpayPaymentAtomically,
    createRazorpayOrderAtomically,
    isCapturedRazorpayPaymentForOrder,
    isValidRazorpaySignature,
} from "../services/razorpayPayment.js";
import {
    authenticate,
    AuthRequest,
} from "../middleware/auth.js";
import { findFileOwnedByUser } from "../utils/fileAuthorization.js";
import {
    emitToAuthorizedOrderRoom,
    emitToAuthorizedShopRoom,
} from "../utils/socketAuthorization.js";
import {
    authenticatedUserKey,
    createRateLimitMiddleware,
} from "../utils/rateLimit.js";

const router = Router();
const createOrderRateLimit = createRateLimitMiddleware([
    { limit: 5, windowMs: 10 * 60_000, key: authenticatedUserKey },
    { limit: 20, windowMs: 60 * 60_000, key: authenticatedUserKey },
]);
const createPaymentRateLimit = createRateLimitMiddleware([
    { limit: 5, windowMs: 60_000, key: authenticatedUserKey },
]);
const verifyPaymentRateLimit = createRateLimitMiddleware([
    { limit: 10, windowMs: 15 * 60_000, key: authenticatedUserKey },
]);
const paymentProofRateLimit = createRateLimitMiddleware([
    { limit: 10, windowMs: 15 * 60_000, key: authenticatedUserKey },
]);
const quoteResponseRateLimit = createRateLimitMiddleware([
    { limit: 10, windowMs: 15 * 60_000, key: authenticatedUserKey },
]);

type RazorpayOperation = "order creation" | "payment verification";

function getHttpStatusCode(error: unknown): number | undefined {
    if (typeof error !== "object" || error === null) {
        return undefined;
    }

    try {
        const descriptor = Object.getOwnPropertyDescriptor(
            error,
            "statusCode"
        );
        if (!descriptor || !("value" in descriptor)) {
            return undefined;
        }

        const statusCode = descriptor.value;
        if (
            typeof statusCode === "number" &&
            Number.isInteger(statusCode) &&
            statusCode >= 100 &&
            statusCode <= 599
        ) {
            return statusCode;
        }
    } catch {
        return undefined;
    }

    return undefined;
}

export function logRazorpayFailure(
    operation: RazorpayOperation,
    error: unknown
): void {
    const statusCode = getHttpStatusCode(error);
    const message = statusCode === undefined
        ? `Razorpay ${operation} failed.`
        : `Razorpay ${operation} failed (HTTP ${statusCode}).`;

    console.error(message);
}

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

type NormalizedCreateOrderRequest = {
    shopId: unknown;
    fileId: unknown;
    copies: number;
    paperSize: unknown;
    sides: unknown;
    pageSelection: unknown;
    customPages: unknown;
    colorPages: unknown;
    bwPages: unknown;
    pagesPerSide: number;
};

function normalizeCreateOrderRequest(
    body: Record<string, unknown>
): NormalizedCreateOrderRequest {
    const compactPageRanges = (value: unknown) =>
        typeof value === "string"
            ? value.trim().replace(/\s+/g, "")
            : value ?? "";

    return {
        shopId:
            typeof body.shopId === "string"
                ? body.shopId.toLowerCase()
                : body.shopId,
        fileId:
            typeof body.fileId === "string"
                ? body.fileId.toLowerCase()
                : body.fileId,
        copies: body.copies === undefined ? 1 : Number(body.copies),
        paperSize: body.paperSize ?? "A4",
        sides: body.sides ?? "single",
        pageSelection: body.pageSelection ?? "all",
        customPages: compactPageRanges(body.customPages),
        colorPages: compactPageRanges(body.colorPages),
        bwPages: compactPageRanges(body.bwPages),
        pagesPerSide:
            body.pagesPerSide === undefined ? 1 : Number(body.pagesPerSide),
    };
}

function getCreateOrderIdempotencyFingerprint(
    request: NormalizedCreateOrderRequest
): string {
    return crypto
        .createHash("sha256")
        .update(JSON.stringify(request))
        .digest("hex");
}

function getIdempotentOrderNumber(customerId: string, key: string): string {
    const digest = crypto
        .createHash("sha256")
        .update(`printnai-order-idempotency:v1\0${customerId}\0${key}`)
        .digest("hex");
    return `PN-${digest}`;
}

async function hasPhysicalPaymentUtrUniqueIndex(): Promise<boolean> {
    try {
        const indexes = await Order.collection.listIndexes().toArray();
        return indexes.some((index) =>
            index.name === "payment_claims_utr_unique" &&
            index.unique === true &&
            index.key?.["payment_claims.utr"] === 1 &&
            Object.keys(index.key).length === 1 &&
            index.partialFilterExpression?.["payment_claims.utr"]?.$type === "string"
        );
    } catch {
        return false;
    }
}

function isDuplicateKeyError(error: unknown): boolean {
    return (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === 11000
    );
}

function customerOrderCreateResponse(order: any) {
    return {
        success: true,
        message: "Print order created successfully",
        order: {
            id: order._id.toString(),
            orderNumber: order.order_number,
            shopId: order.shop_id.toString(),
            fileId: order.file_id.toString(),
            fileName: order.file_name,
            totalPages: order.total_pages,
            copies: order.copies,
            paperSize: order.paper_size,
            sides: order.sides,
            colorMode: order.color_mode,
            pageSelection: order.pageSelection,
            customPages: order.customPages,
            colorPages: order.colorPages,
            bwPages: order.bwPages,
            pagesPerSide: order.pagesPerSide,
            status: order.status,
        },
    };
}

function respondToIdempotentReplay(
    order: any,
    customerId: string,
    fingerprint: string,
    res: Response
) {
    if (
        order.customer_id?.toString() !== customerId ||
        order.idempotency_fingerprint !== fingerprint
    ) {
        return res.status(409).json({
            success: false,
            message: "Idempotency key conflicts with a different order request.",
        });
    }

    return res.status(200).json(customerOrderCreateResponse(order));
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
                    paymentMethod: order.payment_method ?? (order.razorpay_order_id ? "razorpay" : undefined),
                    paymentRejectionReason: order.payment_rejection_reason ?? "",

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
    createOrderRateLimit,
    async (
        req: AuthRequest,
        res: Response
    ) => {
        let idempotentOrderNumber: string | undefined;
        let idempotencyFingerprint: string | undefined;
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
                    message: "Only customers can create orders",
                });
            }

            const idempotencyKey = req.headers["idempotency-key"];
            if (
                typeof idempotencyKey !== "string" ||
                !/^[A-Za-z0-9._~-]{16,128}$/.test(idempotencyKey)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "A valid Idempotency-Key header is required.",
                });
            }

            if (
                typeof req.body !== "object" ||
                req.body === null ||
                Array.isArray(req.body)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Order details are required.",
                });
            }

            const normalizedRequest = normalizeCreateOrderRequest(req.body);
            idempotencyFingerprint =
                getCreateOrderIdempotencyFingerprint(normalizedRequest);
            idempotentOrderNumber = getIdempotentOrderNumber(
                req.user.userId,
                idempotencyKey
            );

            // order_number already has a declared unique index. Reusing a
            // stable value makes concurrent creates contend on that index.
            const existingOrder = await Order.findOne({
                customer_id: req.user.userId,
                order_number: idempotentOrderNumber,
            }).select("+idempotency_fingerprint");

            if (existingOrder) {
                return respondToIdempotentReplay(
                    existingOrder,
                    req.user.userId,
                    idempotencyFingerprint,
                    res
                );
            }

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

            const uploadedFile = await findFileOwnedByUser<IUploadedFile>(
                fileId,
                req.user!.userId,
                async (filter) => await UploadedFile.findOne(filter),
            );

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

            // Shop state may change after this lookup and before Order.create;
            // the current schema has no transactional eligibility lock.
            const shop = await Shop.findById(shopId);

            if (!shop) {
                return res.status(404).json({
                    success: false,
                    message: "Selected shop was not found.",
                });
            }

            if (
                shop.approvalStatus !== "approved" ||
                shop.is_open !== true
            ) {
                return res.status(409).json({
                    success: false,
                    message: "Selected shop is not available for new orders.",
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

            /*
            |--------------------------------------------------------------------------
            | Create order
            |--------------------------------------------------------------------------
            */

            const order =
                await Order.create({
                    order_number:
                        idempotentOrderNumber,

                    idempotency_fingerprint:
                        idempotencyFingerprint,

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

            return res
                .status(201)
                .json(customerOrderCreateResponse(order));
        } catch (error) {
            if (isDuplicateKeyError(error) && idempotentOrderNumber) {
                try {
                    const existingOrder = await Order.findOne({
                        order_number: idempotentOrderNumber,
                    }).select("+idempotency_fingerprint");

                    if (existingOrder && req.user && idempotencyFingerprint) {
                        return respondToIdempotentReplay(
                            existingOrder,
                            req.user.userId,
                            idempotencyFingerprint,
                            res
                        );
                    }

                    return res.status(409).json({
                        success: false,
                        message: "Idempotency key conflicts with a different order request.",
                    });
                } catch {
                    return res.status(500).json({
                        success: false,
                        message: "Failed to create order",
                    });
                }
            }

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
    "/:orderId/select-payment-method",
    authenticate,
    createPaymentRateLimit,
    async (req: AuthRequest, res: Response) => {
        try {
            if (!req.user || req.user.role !== "customer") {
                return res.status(403).json({ success: false, message: "Only customers can select a payment method" });
            }
            if (req.body?.paymentMethod !== "upi_direct") {
                return res.status(400).json({ success: false, message: "Select a supported payment method" });
            }
            const orderId = String(req.params.orderId);
            if (!mongoose.isValidObjectId(orderId)) {
                return res.status(400).json({ success: false, message: "Invalid order ID" });
            }
            const ownedOrder = await Order.findOne({ _id: orderId, customer_id: req.user.userId });
            if (!ownedOrder) return res.status(404).json({ success: false, message: "Order not found" });
            if (ownedOrder.status !== "awaiting_payment" || !Number.isFinite(ownedOrder.final_price) || !ownedOrder.final_price || ownedOrder.final_price <= 0) {
                return res.status(409).json({ success: false, message: "Order is not ready for payment" });
            }
            if (ownedOrder.payment_method && ownedOrder.payment_method !== "upi_direct") {
                return res.status(409).json({ success: false, message: "This order has already started payment using Razorpay" });
            }
            if (ownedOrder.razorpay_order_id || ownedOrder.razorpay_payment_id || (ownedOrder.payment_status === "pending_verification" && ownedOrder.payment_method !== "upi_direct") || ownedOrder.payment_status === "verified") {
                return res.status(409).json({ success: false, message: "This order already has a non-UPI payment in progress" });
            }
            if (!(await hasPhysicalPaymentUtrUniqueIndex())) {
                return res.status(503).json({ success: false, message: "Direct UPI claims are temporarily unavailable" });
            }
            const shop = await Shop.findById(ownedOrder.shop_id).select("name upi_id payment_qr_url");
            if (!shop || (!shop.upi_id?.trim() && !shop.payment_qr_url?.trim())) {
                return res.status(409).json({ success: false, message: "This shop has not configured UPI payment details" });
            }
            const lockedOrder = await Order.findOneAndUpdate(
                {
                    _id: ownedOrder._id,
                    customer_id: req.user.userId,
                    status: "awaiting_payment",
                    $or: [
                        { payment_method: { $exists: false } },
                        { payment_method: "upi_direct" },
                    ],
                    razorpay_order_id: { $in: [null, ""] },
                    razorpay_payment_id: { $in: [null, ""] },
                    payment_status: { $in: ["not_submitted", "rejected", "pending_verification"] },
                },
                { $set: { payment_method: "upi_direct" } },
                { returnDocument: "after" }
            );
            if (!lockedOrder) return res.status(409).json({ success: false, message: "The payment method for this order is already locked" });
            return res.json({
                success: true,
                payment: {
                    paymentMethod: "upi_direct",
                    shopName: shop.name,
                    upiId: shop.upi_id ?? "",
                    qrUrl: shop.payment_qr_url ?? "",
                    amount: lockedOrder.final_price,
                    orderNumber: lockedOrder.order_number,
                    paymentStatus: lockedOrder.payment_status,
                    paymentUtr: lockedOrder.payment_utr ?? "",
                    rejectionReason: lockedOrder.payment_rejection_reason ?? "",
                },
            });
        } catch {
            return res.status(500).json({ success: false, message: "Unable to load shop payment details" });
        }
    }
);

router.post(
    "/:orderId/create-payment",
    authenticate,
    createPaymentRateLimit,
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

            if (razorpayDisabled) {
                return res.status(503).json({
                    success: false,
                    message: "Payment operations are disabled in security-test mode",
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

            if (order.payment_method && order.payment_method !== "razorpay") {
                return res.status(409).json({
                    success: false,
                    message: "This order has already started payment using UPI",
                });
            }
            if (order.payment_utr || order.payment_status === "pending_verification" || order.payment_status === "verified") {
                return res.status(409).json({ success: false, message: "This order already has a UPI payment claim" });
            }

            if (!process.env.RAZORPAY_KEY_ID) {
                return res.status(500).json({
                    success: false,
                    message: "Payment configuration is missing",
                });
            }

            const amountInPaise = Math.round(order.final_price * 100);
            const creation = await createRazorpayOrderAtomically({
                orderId: order._id.toString(),
                customerId: req.user.userId,
                expectedFinalPrice: order.final_price,
                createProviderOrder: () => createRazorpayOrder({
                    amount: amountInPaise,
                    currency: "INR",
                    receipt: `PN-${order.order_number}`.slice(0, 40),
                    notes: {
                        printnaiOrderId: order._id.toString(),
                        orderNumber: order.order_number,
                    },
                }),
            });

            if (creation.kind === "in_progress") {
                return res.status(409).json({ success: false, message: "Payment order creation has not completed. Do not start another payment; contact support if this continues." });
            }
            if (creation.kind === "recovery_required") {
                return res.status(503).json({ success: false, message: "Payment order creation needs support recovery. Do not retry payment creation." });
            }
            if (creation.kind === "conflict") {
                return res.status(409).json({ success: false, message: "The order payment state changed. Refresh before continuing." });
            }
            if (creation.kind === "retryable_failure") {
                console.error("Razorpay order creation was rejected before an order was created.");
                return res.status(502).json({ success: false, message: "Unable to create payment order. You may retry." });
            }

            if (creation.kind === "created" || creation.kind === "existing") {
                return res.status(creation.kind === "created" ? 201 : 200).json({
                    success: true,
                    keyId: process.env.RAZORPAY_KEY_ID,
                    razorpayOrderId: creation.razorpayOrderId,
                    amount: amountInPaise,
                    currency: "INR",
                    orderNumber: order.order_number,
                });
            }
            return res.status(500).json({ success: false, message: "Unable to create payment order" });

        } catch (error: unknown) {
            logRazorpayFailure("order creation", error);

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
    verifyPaymentRateLimit,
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

            if (razorpayDisabled) {
                return res.status(503).json({
                    success: false,
                    message: "Payment operations are disabled in security-test mode",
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

            if (order.payment_method === "upi_direct") {
                return res.status(409).json({ success: false, message: "This order uses direct UPI payment" });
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

            if (!isValidRazorpaySignature({
                razorpayOrderId: String(razorpay_order_id),
                razorpayPaymentId: String(razorpay_payment_id),
                signature: String(razorpay_signature),
                secret,
            })) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid payment signature",
                });
            }

            // Independently verify payment with Razorpay
            const payment = await fetchRazorpayPayment(
                razorpay_payment_id
            );

            const expectedAmount = Math.round(
                order.final_price! * 100
            );

            if (!isCapturedRazorpayPaymentForOrder(payment, {
                razorpayOrderId: String(razorpay_order_id),
                amountInPaise: expectedAmount,
            })) {
                return res.status(400).json({
                    success: false,
                    message: "Payment has not been successfully captured",
                });
            }

            // The database compare-and-set chooses one winner when retries race.
            const confirmation = await confirmRazorpayPaymentAtomically({
                orderId: order._id.toString(),
                customerId: req.user.userId,
                razorpayOrderId: String(razorpay_order_id),
                razorpayPaymentId: String(razorpay_payment_id),
                razorpaySignature: String(razorpay_signature),
                verifiedAt: new Date(),
            });
            if (confirmation.kind === "conflict") {
                return res.status(409).json({
                    success: false,
                    message: "Order payment state changed during verification",
                });
            }
            if (confirmation.kind === "already_verified") {
                return res.json({
                    success: true,
                    message: "Payment already verified",
                    paymentStatus: "verified",
                    orderStatus: "confirmed",
                });
            }
            const confirmedOrder = confirmation.order;

            // Notify customer and shop
            const io = req.app.get("io");

            const updateData = {
                orderId: confirmedOrder._id.toString(),
                orderNumber: confirmedOrder.order_number,
                status: "confirmed",
                paymentStatus: "verified",
                finalPrice: confirmedOrder.final_price,
            };

            if (io) {
                void emitToAuthorizedOrderRoom(
                    io,
                    confirmedOrder._id.toString(),
                    "order:status-updated",
                    updateData
                ).catch((error: unknown) => {
                    console.error("Order room event delivery failed:", error);
                });
            }

            if (io) {
                void emitToAuthorizedShopRoom(
                    io,
                    confirmedOrder.shop_id.toString(),
                    "order:status-updated",
                    updateData
                ).catch((error: unknown) => {
                    console.error("Shop room event delivery failed:", error);
                });
            }

            return res.json({
                success: true,
                message: "Payment verified successfully",
                paymentStatus: "verified",
                orderStatus: "confirmed",
            });

        } catch (error: unknown) {
            logRazorpayFailure("payment verification", error);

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
    quoteResponseRateLimit,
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
                    message: "Only customers can respond to a quotation",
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

            const targetStatus = decision === "accept" ? "awaiting_payment" : "rejected";
            const responseFor = (persistedOrder: typeof order) => ({
                success: true,
                message: decision === "accept"
                    ? "Quotation accepted successfully"
                    : "Quotation rejected successfully",
                order: {
                    id: persistedOrder._id.toString(),
                    orderNumber: persistedOrder.order_number,
                    status: persistedOrder.status,
                    finalPrice: persistedOrder.final_price,
                    estimatedTimeMinutes: persistedOrder.estimated_time_minutes,
                    estimateStatus: persistedOrder.estimate_status,
                    estimateNote: persistedOrder.estimate_note,
                    acceptedAt: persistedOrder.accepted_at,
                },
            });

            // A retry is successful only while the order remains at the exact
            // result of this decision. It must not repeat timestamps or events.
            if (order.estimate_status === "sent" && order.status === targetStatus) {
                return res.json(responseFor(order));
            }

            if (order.status !== "placed" || order.estimate_status !== "sent") {
                return res.status(409).json({
                    success: false,
                    message: "This order is not awaiting a quotation response",
                });
            }

            const acceptedAt = decision === "accept" ? new Date() : undefined;
            const updatedOrder = await Order.findOneAndUpdate(
                {
                    _id: orderId,
                    customer_id: req.user.userId,
                    status: "placed",
                    estimate_status: "sent",
                },
                {
                    $set: {
                        status: targetStatus,
                        ...(acceptedAt ? { accepted_at: acceptedAt } : {}),
                    },
                },
                { returnDocument: "after", runValidators: true },
            );

            if (!updatedOrder) {
                const latestOrder = await Order.findOne({
                    _id: orderId,
                    customer_id: req.user.userId,
                });
                if (
                    latestOrder &&
                    latestOrder.estimate_status === "sent" &&
                    latestOrder.status === targetStatus
                ) {
                    return res.json(responseFor(latestOrder));
                }
                return res.status(409).json({
                    success: false,
                    message: "The quotation response was already decided",
                });
            }

            // Notify clients subscribed to this order.
            const io = req.app.get("io");

            if (io) {
                void emitToAuthorizedOrderRoom(
                    io,
                    updatedOrder._id.toString(),
                    "order:status-updated",
                    {
                        orderId: updatedOrder._id.toString(),
                        orderNumber: updatedOrder.order_number,
                        status: updatedOrder.status,
                        finalPrice: updatedOrder.final_price,
                        estimatedTimeMinutes: updatedOrder.estimated_time_minutes ?? null,
                        estimateStatus: updatedOrder.estimate_status ?? "pending",
                        estimateNote: updatedOrder.estimate_note ?? "",
                        estimated_time_minutes: updatedOrder.estimated_time_minutes,
                        estimate_status: updatedOrder.estimate_status,
                        estimate_note: updatedOrder.estimate_note,
                        accepted_at: updatedOrder.accepted_at,
                    }
                ).catch((error: unknown) => {
                    console.error("Order room event delivery failed:", error);
                });
            }

            return res.json(responseFor(updatedOrder));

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
    paymentProofRateLimit,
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
                typeof req.body?.utr === "string"
                    ? req.body.utr.trim().toUpperCase()
                    : "";

            if (!/^[A-Za-z0-9]{8,30}$/.test(utr)) {
                return res.status(400).json({
                    success: false,
                    message: "Enter a valid UTR/reference number",
                });
            }

            if (!(await hasPhysicalPaymentUtrUniqueIndex())) {
                return res.status(503).json({ success: false, message: "Direct UPI claims are temporarily unavailable" });
            }

            if (order.payment_method !== "upi_direct" || order.razorpay_order_id || order.razorpay_payment_id) {
                return res.status(409).json({ success: false, message: "Select direct UPI for this order before submitting a claim" });
            }
            if (order.payment_status === "pending_verification") {
                if (order.payment_utr === utr) {
                    return res.json({ success: true, message: "Payment claim already submitted and awaiting shop verification.", order: { id: order._id.toString(), status: order.status, paymentStatus: order.payment_status, paymentUtr: order.payment_utr } });
                }
                return res.status(409).json({ success: false, message: "A payment claim is already awaiting shop verification" });
            }
            if (order.payment_status !== "not_submitted" && order.payment_status !== "rejected") {
                return res.status(409).json({ success: false, message: "This order cannot accept another payment claim" });
            }
            if (await Order.exists({ $or: [{ "payment_claims.utr": utr }, { payment_utr: utr }] })) {
                return res.status(409).json({ success: false, message: "This transaction reference has already been submitted" });
            }

            const submittedAt = new Date();
            let updatedOrder;
            try {
                updatedOrder = await Order.findOneAndUpdate(
                    {
                        _id: order._id,
                        customer_id: req.user.userId,
                        status: "awaiting_payment",
                        payment_method: "upi_direct",
                        payment_status: order.payment_status,
                        payment_utr: order.payment_utr ?? "",
                        razorpay_order_id: { $in: [null, ""] },
                        razorpay_payment_id: { $in: [null, ""] },
                    },
                    {
                        $set: {
                            payment_utr: utr,
                            payment_status: "pending_verification",
                            payment_submitted_at: submittedAt,
                            payment_rejection_reason: "",
                        },
                        $push: { payment_claims: { utr, submitted_at: submittedAt, status: "pending_verification" } },
                    },
                    { returnDocument: "after", runValidators: true }
                );
            } catch (error: any) {
                if (error?.code === 11000) {
                    return res.status(409).json({ success: false, message: "This transaction reference has already been submitted" });
                }
                throw error;
            }
            if (!updatedOrder) {
                const latest = await Order.findById(order._id);
                if (latest?.payment_status === "pending_verification" && latest.payment_utr === utr) {
                    return res.json({ success: true, message: "Payment claim already submitted and awaiting shop verification.", order: { id: latest._id.toString(), status: latest.status, paymentStatus: latest.payment_status, paymentUtr: latest.payment_utr } });
                }
                return res.status(409).json({ success: false, message: "The order payment state changed. Refresh and try again." });
            }

            const io = req.app.get("io");

            if (io) {
                void emitToAuthorizedOrderRoom(
                    io,
                    updatedOrder._id.toString(),
                    "order:status-updated",
                    {
                        orderId: updatedOrder._id.toString(),
                        orderNumber: updatedOrder.order_number,
                        status: updatedOrder.status,
                        paymentStatus: updatedOrder.payment_status,
                    }
                ).catch((error: unknown) => {
                    console.error("Order room event delivery failed:", error);
                });
            }
            if (io) {
                void emitToAuthorizedShopRoom(
                    io,
                    updatedOrder.shop_id.toString(),
                    "order:payment-claim-submitted",
                    {
                        orderId: updatedOrder._id.toString(),
                        orderNumber: updatedOrder.order_number,
                        paymentStatus: updatedOrder.payment_status,
                    }
                ).catch((error: unknown) => {
                    console.error("Shop room event delivery failed:", error);
                });
            }

            return res.json({
                success: true,
                message: "Payment details submitted. Waiting for shop verification.",
                order: {
                    id: updatedOrder._id.toString(),
                    status: updatedOrder.status,
                    paymentStatus: updatedOrder.payment_status,
                    paymentUtr: updatedOrder.payment_utr,
                },
            });
        } catch {
            console.error("Payment claim submission failed.");

            return res.status(500).json({
                success: false,
                message: "Failed to submit payment details",
            });
        }
    }
);


export default router;
