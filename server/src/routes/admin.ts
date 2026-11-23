import { User } from "../models/User.js";
import { Order } from "../models/Order.js";
import { Router } from "express";
import { Shop } from "../models/Shop.js";
import {
    authenticate,
    requireAdmin,
} from "../middleware/auth.js";

const router = Router();

// Get all shops waiting for admin approval
router.get(
    "/shops/pending",
    authenticate,
    requireAdmin,
    async (_req, res) => {
        try {
            const shops = await Shop.find({
                approvalStatus: "pending",
            })
                .select(
                    "name address owner_name phone city state pincode shop_photo_url createdAt approvalStatus"
                )
                .populate("owner_id", "name email phone")
                .sort({ createdAt: -1 })
                .lean();

            return res.status(200).json({
                success: true,
                count: shops.length,
                shops,
            });
        } catch (error) {
            console.error(
                "Fetch pending shops error:",
                error
            );

            return res.status(500).json({
                success: false,
                message: "Unable to fetch pending shop applications",
            });
        }
    }
);



// Get dashboard statistics
router.get(
    "/dashboard/stats",
    authenticate,
    requireAdmin,
    async (_req, res) => {
        try {
            const [
                totalCustomers,
                totalShops,
                pendingApprovals,
                totalOrders,
            ] = await Promise.all([
                User.countDocuments({
                    role: "customer",
                }),

                Shop.countDocuments(),

                Shop.countDocuments({
                    approvalStatus: "pending",
                }),

                Order.countDocuments(),
            ]);

            return res.status(200).json({
                success: true,
                stats: {
                    totalCustomers,
                    totalShops,
                    pendingApprovals,
                    totalOrders,
                },
            });
        } catch (error) {
            console.error(
                "Dashboard statistics error:",
                error
            );

            return res.status(500).json({
                success: false,
                message: "Unable to fetch dashboard statistics",
            });
        }
    }
);

export default router;
