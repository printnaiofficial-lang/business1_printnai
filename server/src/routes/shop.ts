import { Router } from "express";
import { authenticate, type AuthRequest } from "../middleware/auth.js";
import { Order } from "../models/Order.js";
import { Shop } from "../models/Shop.js";
import { UploadedFile } from "../models/UploadedFile.js";
import fs from "fs/promises";
import path from "node:path";

const router = Router();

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
        if (req.user.role !== "shop_owner" && req.user.role !== "shop_staff") {
            return res.status(403).json({ success: false, message: "Shop access required" });
        }

        const shop = await Shop.findOne({ owner_id: req.user.userId });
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
        if (req.user.role !== "shop_owner" && req.user.role !== "shop_staff") {
            return res.status(403).json({ success: false, message: "Shop access required" });
        }

        const shop = await Shop.findOne({ owner_id: req.user.userId });
        if (!shop) {
            return res.status(404).json({ success: false, message: "Shop not assigned" });
        }

        const order = await Order.findOne({ _id: String(req.params.orderId), shop_id: shop._id });
        if (!order) {
            return res.status(404).json({ success: false, message: "Order not found or access denied" });
        }
        if (!order.file_path) {
            return res.status(404).json({ success: false, message: "Document file is no longer available" });
        }

        console.log(`Shop ${shop._id} downloading document for order ${order._id}`);
        return res.download(order.file_path, order.file_name);
    } catch (error) {
        console.error("Download order file error:", error);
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
            const absolutePath = path.isAbsolute(filePath)
                ? path.resolve(filePath)
                : path.resolve(process.cwd(), "uploads", filePath);
            try {
                await fs.unlink(absolutePath);
                console.log(`Document deleted: ${absolutePath}`);
            } catch (error: any) {
                if (error?.code === "ENOENT") {
                    console.log(`Document already missing: ${absolutePath}`);
                } else {
                    console.error("Physical document deletion error:", error);
                    return false;
                }
            }
        } else if (filePath && fileIsShared) {
            console.log(`Physical file retained because another order references it: ${filePath}`);
        }

        if (fileId && otherOrdersUsingFileId === 0 && !fileIsShared) {
            await UploadedFile.deleteOne({ _id: fileId });
            console.log(`UploadedFile record deleted: ${fileId}`);
        } else if (fileId) {
            console.log(`UploadedFile record retained because it is still referenced: ${fileId}`);
        }

        const updateResult = await Order.updateOne(
            { _id: orderId },
            { $unset: { file_path: "", file_id: "" } },
        );
        if (updateResult.matchedCount === 0) {
            console.error(`Could not find order ${orderId} while clearing document references`);
            return false;
        }
        console.log(`Document references cleared for order ${orderId}`);
        return true;
    } catch (error) {
        console.error("Delete order document error:", error);
        return false;
    }
}


router.patch("/orders/:orderId/quote", authenticate, async (req: AuthRequest, res) => {
    try {
        if (!req.user) {
            return res.status(401).json({
                success: false,
                message: "Authentication required",
            });
        }

        if (
            req.user.role !== "shop_owner" &&
            req.user.role !== "shop_staff"
        ) {
            return res.status(403).json({
                success: false,
                message: "Shop access required",
            });
        }

        const { price, estimatedTimeMinutes, note = "" } = req.body;

        const parsedPrice = Number(price);
        const parsedTime = Number(estimatedTimeMinutes);

        // Validate quotation price.
        if (
            price === undefined ||
            price === null ||
            price === "" ||
            !Number.isFinite(parsedPrice) ||
            parsedPrice < 0
        ) {
            return res.status(400).json({
                success: false,
                message: "Enter a valid quotation price",
            });
        }

        // Validate estimated completion time.
        if (
            estimatedTimeMinutes === undefined ||
            estimatedTimeMinutes === null ||
            estimatedTimeMinutes === "" ||
            !Number.isInteger(parsedTime) ||
            parsedTime < 1 ||
            parsedTime > 1440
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

        const order = await Order.findOne({
            _id: String(req.params.orderId),
            shop_id: shop._id,
        });

        if (!order) {
            return res.status(404).json({
                success: false,
                message: "Order not found",
            });
        }

        // A quotation can only be sent once while awaiting a quote.
        if (
            order.status !== "placed" ||
            order.estimate_status === "sent"
        ) {
            return res.status(409).json({
                success: false,
                message:
                    "A quotation can only be sent for an order awaiting a quote",
            });
        }

        // Save the quotation without accepting the order.
        order.final_price = parsedPrice;
        order.estimated_time_minutes = parsedTime;
        order.estimate_note = note.trim();
        order.estimate_status = "sent";

        // Keep status as "placed" until the customer responds.
        await order.save();

        // Notify clients subscribed to this order.
        const io = req.app.get("io");

        io?.to(`order:${order._id.toString()}`).emit(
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
        );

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



router.patch("/orders/:orderId/status", authenticate, async (req: AuthRequest, res) => {
    try {
        if (!req.user) {
            return res.status(401).json({ success: false, message: "Authentication required" });
        }
        if (req.user.role !== "shop_owner" && req.user.role !== "shop_staff") {
            return res.status(403).json({ success: false, message: "Shop access required" });
        }

        const orderId = String(req.params.orderId);
        const { status } = req.body;
        const allowedStatuses = ["accepted", "printing", "ready", "collected", "rejected", "failed"];
        if (!allowedStatuses.includes(status)) {
            return res.status(400).json({ success: false, message: "Invalid status" });
        }

        const shop = await Shop.findOne({ owner_id: req.user.userId });
        if (!shop) {
            return res.status(404).json({ success: false, message: "Shop not assigned" });
        }

        const order = await Order.findOne({ _id: orderId, shop_id: shop._id });
        if (!order) {
            return res.status(404).json({ success: false, message: "Order not found" });
        }

        const validTransitions: Record<string, string[]> = {
            placed: ["rejected"],
            pending: ["rejected"],
            confirmed: ["accepted", "rejected"],
            accepted: ["printing", "failed"],
            printing: ["ready", "failed"],
            ready: ["collected"],
        };
        const nextStatuses = validTransitions[order.status] || [];
        if (!nextStatuses.includes(status)) {
            return res.status(400).json({
                success: false,
                message: `Cannot change status from ${order.status} to ${status}`,
            });
        }

        if (status === "accepted") {
            order.accepted_at = new Date();
        }
        if (status === "ready") {
            order.completed_at = new Date();
        }

        order.status = status;
        await order.save();

        const io = req.app.get("io");
        if (io) {
            io.to(`order:${order._id.toString()}`).emit("order:status-updated", {
                orderId: order._id.toString(),
                orderNumber: order.order_number,
                status: order.status,
                estimated_time_minutes: order.estimated_time_minutes,
                final_price: order.final_price,
                estimate_status: order.estimate_status,
                estimate_note: order.estimate_note,
                accepted_at: order.accepted_at,
                completed_at: order.completed_at,
            });
        }

        console.log(`Order ${order.order_number} status changed to ${status}`);
        let documentCleanupSucceeded: boolean | undefined;
        if (status === "collected") {
            documentCleanupSucceeded = await deleteOrderDocument(order);
        }

        return res.json({
            success: true,
            message:
                status === "collected" && documentCleanupSucceeded === false
                    ? "Order collected, but document cleanup failed. Please check server logs."
                    : "Order status updated successfully",
            order: {
                id: order._id.toString(),
                orderNumber: order.order_number,
                status: order.status,
                totalPages: order.total_pages,
                copies: order.copies,
                paperSize: order.paper_size,
                sides: order.sides,
                pageSelection: order.pageSelection,
                customPages: order.customPages,
                colorPages: order.colorPages,
                bwPages: order.bwPages,
                pagesPerSide: order.pagesPerSide,

                finalPrice: order.final_price,
                estimateStatus: order.estimate_status,
                estimateNote: order.estimate_note,
                acceptedAt: asIso(order.accepted_at),
                completedAt: asIso(order.completed_at),
                fileName: order.file_name,
            },
        });
    } catch (error) {
        console.error("Update order status error:", error);
        return res.status(500).json({ success: false, message: "Failed to update order status" });
    }
});

export default router;
