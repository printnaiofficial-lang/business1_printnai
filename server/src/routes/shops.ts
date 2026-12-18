import mongoose from "mongoose";
import { Router } from "express";
import {
    authenticate,
    requireOwnerVerification,
} from "../middleware/auth.js";
import type { AuthRequest } from "../middleware/auth.js";
import { Shop } from "../models/Shop.js";
import { Order } from "../models/Order.js";
import { emitToAuthorizedOrderRoom } from "../utils/socketAuthorization.js";
import {
    authenticatedUserKey,
    createRateLimitMiddleware,
} from "../utils/rateLimit.js";
import multer from "multer";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

const router = Router();
const shopImageUploadRateLimit = createRateLimitMiddleware([
    { limit: 5, windowMs: 60 * 60_000, key: authenticatedUserKey },
]);
const shopPaymentVerificationRateLimit = createRateLimitMiddleware([
    { limit: 10, windowMs: 15 * 60_000, key: authenticatedUserKey },
]);

const uploadDirectory = path.resolve(
    process.cwd(),
    "uploads",
    "shops"
);

const allowedImageTypes = new Set([
    "image/jpeg",
    "image/png",
    "image/webp",
]);

const storage = multer.diskStorage({
    destination: (_req, _file, callback) => {
        fs.mkdir(uploadDirectory, { recursive: true })
            .then(() => callback(null, uploadDirectory))
            .catch((error) => callback(error, uploadDirectory));
    },
    filename: (_req, file, callback) => {
        const extensionByMime: Record<string, string> = {
            "image/jpeg": ".jpg",
            "image/png": ".png",
            "image/webp": ".webp",
        };

        callback(
            null,
            `${randomUUID()}${extensionByMime[file.mimetype] ?? ".img"}`
        );
    },
});

const imageUpload = multer({
    storage,
    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 1,
    },
    fileFilter: (_req, file, callback) => {
        if (!allowedImageTypes.has(file.mimetype)) {
            callback(
                new Error("Only JPG, PNG and WebP images are allowed.")
            );
            return;
        }

        callback(null, true);
    },
});

function getSafeUploadErrorMessage(error: unknown): string {
    if (
        error instanceof Error &&
        error.message === "Only JPG, PNG and WebP images are allowed."
    ) {
        return error.message;
    }

    return "Image upload failed";
}

function getOwnerId(req: AuthRequest): string | null {
    if (!req.user || req.user.role !== "shop_owner") {
        return null;
    }
    return req.user.userId;
}
function ownerShopProfile(shop: any) {
    const rawShop =
        typeof shop.toObject === "function"
            ? shop.toObject()
            : shop;

    return {
        id: rawShop._id.toString(),
        name: rawShop.name,
        address: rawShop.address,
        ownerName: rawShop.owner_name,
        phone: rawShop.phone,
        city: rawShop.city,
        state: rawShop.state,
        pincode: rawShop.pincode,
        shopPhotoUrl: rawShop.shop_photo_url,
        prices: rawShop.prices,
        distanceKm: rawShop.distance_km,
        latitude: rawShop.latitude,
        longitude: rawShop.longitude,
        waitMinutes: rawShop.wait_minutes,
        isOpen: rawShop.is_open,
        upiId: rawShop.upi_id || "",
        paymentQrUrl: rawShop.payment_qr_url || "",
    };
}

function publicShop(shop: any) {
    const rawShop =
        typeof shop.toObject === "function"
            ? shop.toObject()
            : shop;

    return {
        id: rawShop._id.toString(),
        name: rawShop.name,
        address: rawShop.address,
        latitude: rawShop.latitude,
        longitude: rawShop.longitude,
        distanceKm: rawShop.distance_km,
        waitMinutes: rawShop.wait_minutes,
        isOpen: rawShop.is_open,
    };
}
// --------------------------------------------------
// OWNER PROFILE: GET
// GET /api/shops/profile
// --------------------------------------------------
router.get("/profile", authenticate, async (req: AuthRequest, res) => {
    try {
        const ownerId = getOwnerId(req);

        if (!ownerId) {
            return res.status(403).json({
                success: false,
                message: "Shop owner access required",
            });
        }

        const shop = await Shop.findOne({ owner_id: ownerId })
            .maxTimeMS(5000);

        if (!shop) {
            return res.status(404).json({
                success: false,
                message: "Shop profile not created yet",
            });
        }

        const responseShop = ownerShopProfile(shop);

        return res.json({
            success: true,
            shop: responseShop,
        });
    } catch (error) {
        console.error("Get shop profile error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to load shop profile",
        });
    }
});
router.patch(
    "/profile/location",
    authenticate,
    requireOwnerVerification,
    async (req: AuthRequest, res) => {
        try {
            const ownerId = getOwnerId(req);

            const { latitude, longitude } = req.body ?? {};

            if (
                typeof latitude !== "number" ||
                typeof longitude !== "number" ||
                !Number.isFinite(latitude) ||
                !Number.isFinite(longitude) ||
                latitude < -90 ||
                latitude > 90 ||
                longitude < -180 ||
                longitude > 180
            ) {
                return res.status(400).json({
                    message: "Valid latitude and longitude are required.",
                });
            }

            const shop = await Shop.findOneAndUpdate(
                { owner_id: ownerId },
                {
                    $set: {
                        latitude,
                        longitude,
                    },
                },
                {
                    new: true,
                    runValidators: true,
                }
            ).maxTimeMS(5000);

            if (!shop) {
                return res.status(404).json({
                    message: "Shop profile not found. Complete shop registration first.",
                });
            }

            return res.json({
                message: "Shop location saved successfully.",
                shop: ownerShopProfile(shop),
            });
        } catch (error) {
            console.error("Save shop location error:", error);

            return res.status(500).json({
                message: "Unable to save shop location.",
            });
        }
    }
);
// --------------------------------------------------
// OWNER PROFILE: CREATE OR UPDATE
// PUT /api/shops/profile
// --------------------------------------------------
router.put(
    "/profile",
    authenticate,
    requireOwnerVerification,
    async (req: AuthRequest, res) => {
        try {
            const ownerId = getOwnerId(req);

            if (!ownerId) {
                return res.status(403).json({
                    success: false,
                    message: "Shop owner access required",
                });
            }

            const {
                name,
                address,
                ownerName,
                phone,
                city,
                state,
                pincode,
                prices,
                upiId,
            } = req.body ?? {};

            if (
                typeof name !== "string" ||
                !name.trim() ||
                typeof address !== "string" ||
                !address.trim()
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Shop name and address are required",
                });
            }

            if (
                pincode !== undefined &&
                pincode !== "" &&
                !/^\d{6}$/.test(String(pincode))
            ) {
                return res.status(400).json({
                    success: false,
                    message: "PIN code must contain exactly 6 digits",
                });
            }

            const allowedPriceKeys = [
                "bw_single",
                "bw_double",
                "color_single",
                "color_double",
            ] as const;



            if (prices !== undefined) {
                if (
                    !prices ||
                    typeof prices !== "object" ||
                    Array.isArray(prices)
                ) {
                    return res.status(400).json({
                        success: false,
                        message: "Invalid prices object",
                    });
                }

                for (const key of allowedPriceKeys) {
                    if (
                        prices[key] !== undefined &&
                        (
                            typeof prices[key] !== "number" ||
                            !Number.isFinite(prices[key]) ||
                            prices[key] < 0 ||
                            prices[key] > 100000
                        )
                    ) {
                        return res.status(400).json({
                            success: false,
                            message: `Invalid price: ${key}`,
                        });
                    }
                }

                const unknownKeys = Object.keys(prices).filter(
                    (key) => !allowedPriceKeys.includes(
                        key as (typeof allowedPriceKeys)[number]
                    )
                );

                if (unknownKeys.length > 0) {
                    return res.status(400).json({
                        success: false,
                        message: "Unknown price field supplied",
                    });
                }
            }



            const existingShop = await Shop.findOne({ owner_id: ownerId })
                .maxTimeMS(5000);


            const update: Record<string, any> = {
                name: name.trim(),
                address: address.trim(),
                owner_id: ownerId,
            };
            if (typeof upiId === "string") {
                update.upi_id = upiId.trim();
            }
            const optionalFields: Record<string, unknown> = {
                owner_name: ownerName,
                phone,
                city,
                state,
                pincode: pincode === "" ? undefined : pincode,
            };

            for (const [key, value] of Object.entries(optionalFields)) {
                if (value !== undefined) {
                    update[key] =
                        typeof value === "string" ? value.trim() : value;
                }
            }

            if (prices !== undefined) {
                const existingPrices =
                    existingShop?.prices && typeof (existingShop.prices as any).toObject === "function"
                        ? (existingShop.prices as any).toObject()
                        : existingShop?.prices ?? {};

                update.prices = {
                    ...existingPrices,
                    ...prices,
                };
            }

            const shop = await Shop.findOneAndUpdate(
                { owner_id: ownerId },
                { $set: update },
                {
                    new: true,
                    upsert: true,
                    runValidators: true,
                    setDefaultsOnInsert: true,
                }
            ).maxTimeMS(5000);

            return res.json({
                success: true,
                message: existingShop
                    ? "Shop profile updated"
                    : "Shop profile created",
                shop: ownerShopProfile(shop),
            });
        } catch (error) {
            console.error("Save shop profile error:", error);

            return res.status(500).json({
                success: false,
                message: "Failed to save shop profile",
            });
        }
    });

// --------------------------------------------------
// OWNER IMAGE UPLOADS
// POST /api/shops/profile/photo
// POST /api/shops/profile/payment-qr
// Form field name: image
// --------------------------------------------------
async function uploadShopImage(
    req: AuthRequest,
    res: import("express").Response,
    field: "shop_photo_url" | "payment_qr_url"
) {
    let uploadedPath: string | undefined;
    let updateAttempted = false;

    try {
        const ownerId = getOwnerId(req);

        if (!ownerId) {
            return res.status(403).json({
                success: false,
                message: "Shop owner access required",
            });
        }

        const file = req.file;

        if (!file) {
            return res.status(400).json({
                success: false,
                message: "Select a JPG, PNG or WebP image",
            });
        }

        uploadedPath = file.path;

        // Build the persistent URL for the uploaded image.
        const newImageUrl = `/uploads/shops/${file.filename}`;

        updateAttempted = true;
        const shop = await Shop.findOneAndUpdate(
            { owner_id: ownerId },
            { $set: { [field]: newImageUrl } },
            { new: false, runValidators: true }
        ).maxTimeMS(5000);

        if (!shop) {
            await fs.unlink(file.path).catch(() => undefined);

            return res.status(404).json({
                success: false,
                message: "Create your shop profile before uploading images",
            });
        }

        const oldUrlValue = shop.get(field);
        const oldUrl =
            typeof oldUrlValue === "string"
                ? oldUrlValue
                : undefined;

        shop.set(field, newImageUrl);

        if (oldUrl?.startsWith("/uploads/shops/")) {
            const oldName = path.basename(oldUrl);
            const oldPath = path.join(uploadDirectory, oldName);

            if (oldName && oldName !== file.filename) {
                await fs.unlink(oldPath).catch(
                    (error: NodeJS.ErrnoException) => {
                        if (error.code !== "ENOENT") {
                            console.error("Old shop image cleanup failed.");
                        }
                    }
                );
            }
        }
        return res.json({
            success: true,
            message:
                field === "payment_qr_url"
                    ? "Payment QR code updated"
                    : "Shop photo updated",
            url: shop[field],
            shop: ownerShopProfile(shop),
        });
    } catch {
        if (uploadedPath && !updateAttempted) {
            await fs.unlink(uploadedPath).catch(() => undefined);
        }

        console.error("Shop image upload failed.");

        return res.status(500).json({
            success: false,
            message: "Failed to upload shop image",
        });
    }
}

router.post(
    "/profile/photo",
    authenticate,
    requireOwnerVerification,
    shopImageUploadRateLimit,
    (req, res, next) => {
        imageUpload.single("image")(req, res, (error) => {
            if (error) {
                return res.status(400).json({
                    success: false,
                    message: getSafeUploadErrorMessage(error),
                });
            }

            next();
        });
    },
    (req, res) =>
        uploadShopImage(req as AuthRequest, res, "shop_photo_url")
);
router.post(
    "/profile/payment-qr",
    authenticate,
    requireOwnerVerification,
    shopImageUploadRateLimit,
    (req, res, next) => {
        imageUpload.single("image")(req, res, (error) => {
            if (error) {
                return res.status(400).json({
                    success: false,
                    message: getSafeUploadErrorMessage(error),
                });
            }

            next();
        });
    },
    (req, res) =>
        uploadShopImage(req as AuthRequest, res, "payment_qr_url")
);

// --------------------------------------------------
// PUBLIC SHOP LIST — used by customers
// GET /api/shops
// --------------------------------------------------
router.get("/", async (_req, res) => {
    try {
        const shops = await Shop.find({ approvalStatus: "approved" })
            .sort({ distance_km: 1 })
            .maxTimeMS(5000);

        return res.json({
            success: true,
            shops: shops.map(publicShop),
        });
    } catch (error) {
        console.error("Get shops error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to get shops",
        });
    }
});
// PATCH /api/shops/profile/payment-details
router.patch(
    "/profile/payment-details",
    authenticate,
    requireOwnerVerification,
    async (req: AuthRequest, res) => {
        try {
            const ownerId = getOwnerId(req);

            if (!ownerId) {
                return res.status(403).json({
                    success: false,
                    message: "Shop owner access required.",
                });
            }

            const rawUpiId = req.body?.upiId;

            if (typeof rawUpiId !== "string") {
                return res.status(400).json({
                    success: false,
                    message: "UPI ID is required.",
                });
            }

            const upiId = rawUpiId.trim();

            // Basic VPA format check. This is not proof that the VPA exists.
            const upiPattern = /^[a-zA-Z0-9._-]{2,100}@[a-zA-Z0-9.-]{2,50}$/;

            if (upiId && !upiPattern.test(upiId)) {
                return res.status(400).json({
                    success: false,
                    message: "Enter a valid UPI ID, such as merchant@bank.",
                });
            }

            const shop = await Shop.findOneAndUpdate(

                { owner_id: ownerId },
                { $set: { upi_id: upiId } },
                { new: true, runValidators: true }
            ).maxTimeMS(5000);

            if (!shop) {
                return res.status(404).json({
                    success: false,
                    message: "Create your shop profile first.",
                });
            }

            return res.json({
                success: true,
                message: "Payment details saved.",
                shop: {
                    id: shop._id.toString(),
                    upiId: shop.get("upi_id") || "",
                    paymentQrUrl: shop.get("payment_qr_url") || "",
                },
            });
        } catch (error) {
            console.error("Save payment details error:", error);

            return res.status(500).json({
                success: false,
                message: "Unable to save payment details.",
            });
        }
    }
);
// --------------------------------------------------
// PUBLIC SHOP DETAILS — used by customers
// GET /api/shops/:shopId
// --------------------------------------------------
router.get("/:shopId", async (req, res) => {
    try {
        if (!/^[a-fA-F0-9]{24}$/.test(req.params.shopId)) {
            return res.status(400).json({
                success: false,
                message: "Invalid shop ID",
            });
        }

        const shop = await Shop.findOne({
            _id: req.params.shopId,
            approvalStatus: "approved",
        }).maxTimeMS(5000);

        if (!shop) {
            return res.status(404).json({
                success: false,
                message: "Shop not found",
            });
        }

        return res.json({
            success: true,
            shop: publicShop(shop),
        });
    } catch (error) {
        console.error("Get shop error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to get shop",
        });
    }
});

/**
 * SHOP OWNER VERIFIES CUSTOMER PAYMENT
 * PATCH /api/shops/orders/:orderId/verify-payment
 */
router.patch(
    "/orders/:orderId/verify-payment",
    authenticate,
    shopPaymentVerificationRateLimit,
    async (req: AuthRequest, res) => {
        try {
            const ownerId = getOwnerId(req);

            if (!ownerId) {
                return res.status(403).json({
                    success: false,
                    message: "Shop owner access required",
                });
            }

            const orderId = String(req.params.orderId);

            if (!mongoose.Types.ObjectId.isValid(orderId)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid order ID",
                });
            }

            // Find the shop belonging to this owner.
            const shop = await Shop.findOne({
                owner_id: ownerId,
            }).maxTimeMS(5000);

            if (!shop) {
                return res.status(404).json({
                    success: false,
                    message: "Shop not found",
                });
            }

            const verifiedAt = new Date();
            const { verificationMethod } = req.body ?? {};
            const evidenceReference =
                typeof req.body?.evidenceReference === "string"
                    ? req.body.evidenceReference.trim()
                    : "";

            let expectedState: Record<string, unknown>;
            let normalizedMethod: "customer_utr" | "manual_off_platform";
            if (verificationMethod === "customer_utr") {
                if (!/^[A-Za-z0-9]{8,30}$/.test(evidenceReference)) {
                    return res.status(400).json({
                        success: false,
                        message: "A valid customer UTR is required",
                    });
                }
                expectedState = {
                    status: { $in: ["payment_submitted", "awaiting_payment"] },
                    payment_status: "pending_verification",
                    payment_utr: evidenceReference,
                    $or: [
                        {
                            payment_method: "upi_direct",
                            payment_claims: {
                                $elemMatch: {
                                    utr: evidenceReference.toUpperCase(),
                                    status: "pending_verification",
                                },
                            },
                        },
                        { payment_method: { $exists: false }, status: "payment_submitted" },
                    ],
                };
                normalizedMethod = "customer_utr";
            } else if (verificationMethod === "reject_customer_utr") {
                expectedState = {
                    status: "awaiting_payment",
                    payment_method: "upi_direct",
                    payment_status: "pending_verification",
                    payment_utr: evidenceReference.trim().toUpperCase(),
                };
                normalizedMethod = "customer_utr";
            } else if (verificationMethod === "manual_off_platform") {
                if (
                    evidenceReference.length < 4 ||
                    evidenceReference.length > 120 ||
                    /[\u0000-\u001f\u007f]/.test(evidenceReference)
                ) {
                    return res.status(400).json({
                        success: false,
                        message: "Enter the verified merchant transaction reference",
                    });
                }
                expectedState = {
                    status: "awaiting_payment",
                    payment_status: "not_submitted",
                    payment_method: { $exists: false },
                    razorpay_order_id: { $in: [null, ""] },
                    razorpay_payment_id: { $in: [null, ""] },
                };
                normalizedMethod = "manual_off_platform";
            } else {
                return res.status(400).json({
                    success: false,
                    message: "Select a supported manual payment verification method",
                });
            }

            if (verificationMethod === "reject_customer_utr") {
                const rejectionReason = typeof req.body?.rejectionReason === "string"
                    ? req.body.rejectionReason.trim()
                    : "";
                if (rejectionReason.length < 5 || rejectionReason.length > 500 || /[\u0000-\u001f\u007f]/.test(rejectionReason)) {
                    return res.status(400).json({ success: false, message: "Provide a rejection reason (5–500 characters)" });
                }
                const utr = evidenceReference.trim().toUpperCase();
                if (!/^[A-Z0-9]{8,30}$/.test(utr)) {
                    return res.status(400).json({ success: false, message: "A valid customer UTR is required" });
                }
                const rejectedAt = new Date();
                const rejected = await Order.findOneAndUpdate(
                    {
                        _id: orderId,
                        shop_id: shop._id,
                        status: "awaiting_payment",
                        payment_method: "upi_direct",
                        payment_status: "pending_verification",
                        payment_utr: utr,
                        payment_claims: {
                            $elemMatch: { utr, status: "pending_verification" },
                        },
                    },
                    {
                        $set: {
                            payment_status: "rejected",
                            payment_rejection_reason: rejectionReason,
                            "payment_claims.$.status": "rejected",
                            "payment_claims.$.rejection_reason": rejectionReason,
                            "payment_claims.$.decided_by": ownerId,
                            "payment_claims.$.decided_at": rejectedAt,
                        },
                    },
                    { returnDocument: "after", runValidators: true }
                ).maxTimeMS(5000);
                if (!rejected) {
                    const exists = await Order.exists({ _id: orderId, shop_id: shop._id });
                    return res.status(exists ? 409 : 404).json({ success: false, message: exists ? "This UPI claim is no longer pending" : "Order not found" });
                }
                const io = req.app.get("io");
                if (io) {
                    void emitToAuthorizedOrderRoom(io, rejected._id.toString(), "order:status-updated", {
                        orderId: rejected._id.toString(), orderNumber: rejected.order_number,
                        status: rejected.status, paymentStatus: rejected.payment_status,
                        paymentRejectionReason: rejected.payment_rejection_reason,
                    }).catch(() => console.error("Order room event delivery failed."));
                }
                return res.json({ success: true, message: "UPI claim rejected. The customer may submit a new claim.", order: { id: rejected._id.toString(), paymentStatus: rejected.payment_status } });
            }

            const order = await Order.findOneAndUpdate(
                {
                    _id: orderId,
                    shop_id: shop._id,
                    ...expectedState,
                },
                {
                    $set: {
                        payment_status: "verified",
                        payment_verified_at: verifiedAt,
                        status: "confirmed",
                        payment_rejection_reason: "",
                        ...(normalizedMethod === "customer_utr" ? {
                            "payment_claims.$[claim].status": "verified",
                            "payment_claims.$[claim].decided_by": ownerId,
                            "payment_claims.$[claim].decided_at": verifiedAt,
                        } : {}),
                    },
                    $push: {
                        payment_verification_audit: {
                            shop_owner_id: ownerId,
                            method: normalizedMethod,
                            evidence_reference: evidenceReference,
                            verified_at: verifiedAt,
                        },
                    },
                },
                {
                    returnDocument: "after",
                    runValidators: true,
                    ...(normalizedMethod === "customer_utr" ? { arrayFilters: [{ "claim.utr": evidenceReference.toUpperCase(), "claim.status": "pending_verification" }] } : {}),
                }
            ).maxTimeMS(5000);

            if (!order) {
                const existingOrder = await Order.findOne({
                    _id: orderId,
                    shop_id: shop._id,
                }).maxTimeMS(5000);

                if (!existingOrder) {
                    return res.status(404).json({
                        success: false,
                        message: "Order not found",
                    });
                }

                return res.status(409).json({
                    success: false,
                    message: "This order is not awaiting payment verification.",
                });
            }

            // Notify clients subscribed to this order.
            // Notify clients subscribed to this order.
            const io = req.app.get("io");

            if (io) {
                void emitToAuthorizedOrderRoom(
                    io,
                    order._id.toString(),
                    "order:status-updated",
                    {
                        orderId: order._id.toString(),
                        orderNumber: order.order_number,
                        status: order.status,
                        paymentStatus: order.payment_status,
                        message: "Your order is confirmed!",
                    }
                ).catch((error: unknown) => {
                    console.error("Order room event delivery failed:", error);
                });
            }

            return res.json({
                success: true,
                message: "Payment verified. Order confirmed!",
                order: {
                    id: order._id.toString(),
                    orderNumber: order.order_number,
                    status: order.status,
                    paymentStatus: order.payment_status,
                },
            });
        } catch {
            console.error("Shop payment decision failed.");

            return res.status(500).json({
                success: false,
                message: "Unable to verify payment",
            });
        }
    }
);


export default router;
