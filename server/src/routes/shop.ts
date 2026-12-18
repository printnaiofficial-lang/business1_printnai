import { Router } from "express";
import mongoose from "mongoose";
import { authenticate, type AuthRequest } from "../middleware/auth.js";
import { Order, type IOrder } from "../models/Order.js";
import { Shop, type IShop } from "../models/Shop.js";
import { UploadedFile } from "../models/UploadedFile.js";
import fs from "fs/promises";
import path from "node:path";
import { resolveSafeDocumentDeletionPath } from "../utils/safeDocumentPath.js";
import {
    findOrderInOwnedShop,
    findShopOwnedByUser,
    isShopOwner,
} from "../utils/fileAuthorization.js";
import { emitToAuthorizedOrderRoom } from "../utils/socketAuthorization.js";
import {
    isShopFulfillmentTarget,
    isShopFulfillmentTransition,
    requiresVerifiedPaymentForFulfillment,
} from "../services/orderTransitions.js";
import {
    authenticatedUserKey,
    createRateLimitMiddleware,
} from "../utils/rateLimit.js";

const router = Router();
const shopOrderMutationRateLimit = createRateLimitMiddleware([
    { limit: 30, windowMs: 60_000, key: authenticatedUserKey },
]);

function asIso(value: Date | string | null | undefined): string | null {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

router.get("/orders", authenticate, async (req: AuthRequest, res) => {
    try {
        if (!req.user) {
            return res.status(401).json({ success: false, message: "Authentication required" });
        }
        if (!isShopOwner(req.user.role)) {
            return res.status(403).json({ success: false, message: "Shop access required" });
        }

        const shop = await findShopOwnedByUser<IShop>(
            req.user.userId,
            async (filter) => await Shop.findOne(filter),
        );
        if (!shop) {
            return res.status(404).json({ success: false, message: "Shop not assigned" });
        }

        const orders = await Order.find({ shop_id: shop._id }).sort({ _id: -1 });
        return res.json({
            success: true,
            shop: { id: shop._id.toString(), name: shop.name },
            orders: orders.map((order: any) => ({
                id: order._id.toString(),
                orderNumber: order.order_number,
                customerId: order.customer_id?.toString(),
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
                paymentStatus: order.payment_status,
                paymentUtr: order.payment_utr,
                paymentMethod: order.payment_method ?? (order.razorpay_order_id ? "razorpay" : undefined),
                paymentSubmittedAt: asIso(order.payment_submitted_at),
                paymentRejectionReason: order.payment_rejection_reason,
                finalPrice: order.final_price,
                estimateStatus: order.estimate_status,
                estimateNote: order.estimate_note,
                acceptedAt: asIso(order.accepted_at),
                completedAt: asIso(order.completed_at),
            })),
        });
    } catch (error) {
        console.error("Get shop orders error:", error);
        return res.status(500).json({ success: false, message: "Failed to get shop orders" });
    }
});

router.get("/orders/:orderId/file", authenticate, async (req: AuthRequest, res) => {
    try {
        if (!req.user) {
            return res.status(401).json({ success: false, message: "Authentication required" });
        }
        if (!isShopOwner(req.user.role)) {
            return res.status(403).json({ success: false, message: "Shop access required" });
        }

        const authorized = await findOrderInOwnedShop<IShop, IOrder>(
            req.user.userId,
            String(req.params.orderId),
            async (filter) => await Shop.findOne(filter),
            async (filter) => await Order.findOne(filter),
        );
        if ("reason" in authorized) {
            if (authorized.reason === "shop_not_found") {
                return res.status(404).json({ success: false, message: "Shop not assigned" });
            }
            return res.status(404).json({ success: false, message: "Order not found or access denied" });
        }
        const { order } = authorized;
        if (!order.file_path) {
            return res.status(404).json({ success: false, message: "Document file is no longer available" });
        }

        return res.download(order.file_path, order.file_name);
    } catch (error) {
        console.error("Download order file error");
        return res.status(500).json({ success: false, message: "Failed to download document" });
    }
});

function normalizeDocumentPath(filePath: string): string {
    const resolvedPath = path.isAbsolute(filePath)
        ? path.resolve(filePath)
        : path.resolve(process.cwd(), "uploads", filePath);
    return process.platform === "win32" ? resolvedPath.toLowerCase() : resolvedPath;
}

/** Delete a collected order's document only when it is not referenced by another order. */
async function deleteOrderDocument(order: any): Promise<boolean> {
    try {
        const orderId = order._id;
        const fileId = order.file_id;
        const uploadedFileRecord = fileId
            ? await UploadedFile.findById(fileId).select({ file_path: 1 }).lean()
            : null;
        const filePath =
            typeof order.file_path === "string" && order.file_path.trim()
                ? order.file_path
                : typeof uploadedFileRecord?.file_path === "string" && uploadedFileRecord.file_path.trim()
                    ? uploadedFileRecord.file_path
                    : undefined;

        let fileIsShared = false;
        if (filePath) {
            const targetPath = normalizeDocumentPath(filePath);
            const otherOrdersWithPaths = await Order.find({
                _id: { $ne: orderId },
                file_path: { $exists: true, $nin: [null, ""] },
            }).select({ file_path: 1 }).lean();
            fileIsShared = otherOrdersWithPaths.some(
                (other: any) => typeof other.file_path === "string" && normalizeDocumentPath(other.file_path) === targetPath,
            );
        }

        const otherOrdersUsingFileId = fileId
            ? await Order.countDocuments({ _id: { $ne: orderId }, file_id: fileId })
            : 0;
        if (otherOrdersUsingFileId > 0) fileIsShared = true;

        if (filePath && !fileIsShared) {
            const safeDeletionPath =
                await resolveSafeDocumentDeletionPath(
                    filePath,
                    path.resolve(process.cwd(), "uploads"),
                );
            if (safeDeletionPath) {
                try {
                    await fs.unlink(safeDeletionPath);
                } catch (error: any) {
                    if (error?.code !== "ENOENT") {
                        console.error("Physical document deletion error");
                        return false;
                    }
                }
            }
        }

        if (fileId && otherOrdersUsingFileId === 0 && !fileIsShared) {
            await UploadedFile.deleteOne({ _id: fileId });
        }

        const updateResult = await Order.updateOne(
            { _id: orderId },
            { $unset: { file_path: "", file_id: "" } },
        );
        if (updateResult.matchedCount === 0) {
            console.error("Could not find order while clearing document references");
            return false;
        }
        return true;
    } catch (error) {
        console.error("Delete order document error");
        return false;
    }
}


router.patch(
    "/orders/:orderId/quote",
    authenticate,
    shopOrderMutationRateLimit,
    async (req: AuthRequest, res) => {
    try {
        if (!req.user) {
            return res.status(401).json({
                success: false,
                message: "Authentication required",
            });
        }

        if (req.user.role !== "shop_owner") {
            return res.status(403).json({
                success: false,
                message: "Shop access required",
            });
        }

        const orderId = String(req.params.orderId);
        if (!mongoose.Types.ObjectId.isValid(orderId)) {
            return res.status(400).json({ success: false, message: "Invalid order ID" });
        }

        const { price, estimatedTimeMinutes, note = "" } = req.body ?? {};

        // Validate quotation price.
        if (
            typeof price !== "number" ||
            !Number.isFinite(price) ||
            price < 1
        ) {
            return res.status(400).json({
                success: false,
                message: "Enter a valid quotation price of at least ₹1",
            });
        }

        // Validate estimated completion time.
        if (
            typeof estimatedTimeMinutes !== "number" ||
            !Number.isFinite(estimatedTimeMinutes) ||
            !Number.isInteger(estimatedTimeMinutes) ||
            estimatedTimeMinutes < 1 ||
            estimatedTimeMinutes > 1440
        ) {
            return res.status(400).json({
                success: false,
                message: "Estimated time must be between 1 and 1440 minutes",
            });
        }

        // Validate optional note.
        if (typeof note !== "string" || note.length > 300) {
            return res.status(400).json({
                success: false,
                message: "Quotation note must be 300 characters or fewer",
            });
        }

        const shop = await Shop.findOne({
            owner_id: req.user.userId,
        });

        if (!shop) {
            return res.status(404).json({
                success: false,
                message: "Shop not assigned",
            });
        }

        const normalizedNote = note.trim();
        const updatedOrder = await Order.findOneAndUpdate(
            {
                _id: orderId,
                shop_id: shop._id,
                status: "placed",
                estimate_status: "pending",
            },
            {
                $set: {
                    final_price: price,
                    estimated_time_minutes: estimatedTimeMinutes,
                    estimate_note: normalizedNote,
                    estimate_status: "sent",
                },
            },
            { returnDocument: "after", runValidators: true },
        );

        let order = updatedOrder;
        if (!order) {
            const currentOrder = await Order.findOne({
                _id: orderId,
                shop_id: shop._id,
            });

            if (!currentOrder) {
                return res.status(404).json({ success: false, message: "Order not found" });
            }

            if (
                currentOrder.estimate_status === "sent" &&
                currentOrder.final_price === price &&
                currentOrder.estimated_time_minutes === estimatedTimeMinutes &&
                (currentOrder.estimate_note ?? "").trim() === normalizedNote
            ) {
                order = currentOrder;
            } else {
                return res.status(409).json({
                    success: false,
                    message: "A quotation can only be sent once while awaiting a quote",
                });
            }
        } else {
            // Notify only for the request that won the atomic update.
            const io = req.app.get("io");

            if (io) {
                void emitToAuthorizedOrderRoom(
                    io,
                    order._id.toString(),
                    "order:quote-updated",
                    {
                        orderId: order._id.toString(),
                        orderNumber: order.order_number,
                        finalPrice: order.final_price,
                        estimatedTimeMinutes: order.estimated_time_minutes,
                        estimateStatus: order.estimate_status,
                        estimateNote: order.estimate_note,
                        status: order.status,
                    }
                ).catch((error: unknown) => {
                    console.error("Order room event delivery failed:", error);
                });
            }
        }

        return res.json({
            success: true,
            message: "Quotation sent to customer",
            order: {
                id: order._id.toString(),
                orderNumber: order.order_number,
                status: order.status,

                finalPrice: order.final_price,
                estimatedTimeMinutes: order.estimated_time_minutes,
                estimateStatus: order.estimate_status,
                estimateNote: order.estimate_note,
            },
        });
    } catch (error) {
        console.error("Send order quotation error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to send quotation",
        });
    }
});



router.patch(
    "/orders/:orderId/status",
    authenticate,
    shopOrderMutationRateLimit,
    async (req: AuthRequest, res) => {
    try {
        if (!req.user) {
            return res.status(401).json({ success: false, message: "Authentication required" });
        }
        if (!isShopOwner(req.user.role)) {
            return res.status(403).json({ success: false, message: "Shop access required" });
        }

        const orderId = String(req.params.orderId);
        const { status } = req.body;
        if (!isShopFulfillmentTarget(status)) {
            return res.status(400).json({ success: false, message: "Invalid status" });
        }

        const authorized = await findOrderInOwnedShop<IShop, IOrder>(
            req.user.userId,
            orderId,
            async (filter) => await Shop.findOne(filter),
            async (filter) => await Order.findOne(filter),
        );
        if ("reason" in authorized) {
            if (authorized.reason === "shop_not_found") {
                return res.status(404).json({ success: false, message: "Shop not assigned" });
            }
            return res.status(404).json({ success: false, message: "Order not found" });
        }
        const { order, shop } = authorized;
        const targetStatus = status;
        const requiresVerifiedPayment = requiresVerifiedPaymentForFulfillment(targetStatus);
        const responseFor = (persistedOrder: IOrder, cleanupSucceeded?: boolean) => ({
            success: true,
            message:
                targetStatus === "collected" && cleanupSucceeded === false
                    ? "Order collected, but document cleanup failed. Please check server logs."
                    : "Order status updated successfully",
            order: {
                id: persistedOrder._id.toString(),
                orderNumber: persistedOrder.order_number,
                status: persistedOrder.status,
                totalPages: persistedOrder.total_pages,
                copies: persistedOrder.copies,
                paperSize: persistedOrder.paper_size,
                sides: persistedOrder.sides,
                pageSelection: persistedOrder.pageSelection,
                customPages: persistedOrder.customPages,
                colorPages: persistedOrder.colorPages,
                bwPages: persistedOrder.bwPages,
                pagesPerSide: persistedOrder.pagesPerSide,
                finalPrice: persistedOrder.final_price,
                estimateStatus: persistedOrder.estimate_status,
                estimateNote: persistedOrder.estimate_note,
                acceptedAt: asIso(persistedOrder.accepted_at),
                completedAt: asIso(persistedOrder.completed_at),
                fileName: persistedOrder.file_name,
            },
        });

        if (order.status === targetStatus) {
            if (requiresVerifiedPayment && order.payment_status !== "verified") {
                return res.status(409).json({ success: false, message: "Verified payment is required for fulfillment" });
            }
            if (targetStatus === "rejected" && order.payment_status === "verified") {
                return res.status(409).json({ success: false, message: "A verified paid order cannot be rejected through this endpoint" });
            }
            return res.json(responseFor(order));
        }

        if (!isShopFulfillmentTransition(order.status, targetStatus)) {
            return res.status(400).json({
                success: false,
                message: `Cannot change status from ${order.status} to ${status}`,
            });
        }
        if (requiresVerifiedPayment && order.payment_status !== "verified") {
            return res.status(409).json({ success: false, message: "Verified payment is required for fulfillment" });
        }
        if (targetStatus === "rejected" && order.payment_status === "verified") {
            return res.status(409).json({ success: false, message: "A verified paid order cannot be rejected through this endpoint" });
        }

        const transitionAt = new Date();
        const updatedOrder = await Order.findOneAndUpdate(
            {
                _id: orderId,
                shop_id: shop._id,
                status: order.status,
                ...(requiresVerifiedPayment ? { payment_status: "verified" } : {}),
            },
            {
                $set: {
                    status: targetStatus,
                    ...(targetStatus === "accepted" ? { accepted_at: transitionAt } : {}),
                    ...(targetStatus === "ready" ? { completed_at: transitionAt } : {}),
                },
            },
            { returnDocument: "after", runValidators: true },
        );

        if (!updatedOrder) {
            const latestOrder = await Order.findOne({ _id: orderId, shop_id: shop._id });
            if (
                latestOrder &&
                latestOrder.status === targetStatus &&
                (!requiresVerifiedPayment || latestOrder.payment_status === "verified") &&
                (targetStatus !== "rejected" || latestOrder.payment_status !== "verified")
            ) {
                return res.json(responseFor(latestOrder));
            }
            return res.status(409).json({
                success: false,
                message: "The order status changed. Refresh and try again.",
            });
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
                    estimated_time_minutes: updatedOrder.estimated_time_minutes,
                    final_price: updatedOrder.final_price,
                    estimate_status: updatedOrder.estimate_status,
                    estimate_note: updatedOrder.estimate_note,
                    accepted_at: updatedOrder.accepted_at,
                    completed_at: updatedOrder.completed_at,
                }
            ).catch((error: unknown) => {
                console.error("Order room event delivery failed:", error);
            });
        }

        console.log(`Order ${updatedOrder.order_number} status changed to ${status}`);
        let documentCleanupSucceeded: boolean | undefined;
        if (status === "collected") {
            documentCleanupSucceeded = await deleteOrderDocument(updatedOrder);
        }

        return res.json(responseFor(updatedOrder, documentCleanupSucceeded));
    } catch (error) {
        console.error("Update order status error:", error);
        return res.status(500).json({ success: false, message: "Failed to update order status" });
    }
});

export default router;
