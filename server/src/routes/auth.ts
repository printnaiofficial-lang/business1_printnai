import { Router } from "express";
import { OAuth2Client } from "google-auth-library";

import { authenticate } from "../middleware/auth.js";
import type { AuthRequest } from "../middleware/auth.js";
import { User } from "../models/User.js";
import { Shop } from "../models/Shop.js";
import {
    comparePassword,
    createToken,
    createOwnerVerificationToken,
    hashPassword,
} from "../auth.js";


const router = Router();
const googleClient = new OAuth2Client();

// ============================================================
// CUSTOMER REGISTRATION
// ============================================================


/**
 * SHOP OWNER REGISTRATION
 * POST /api/auth/register-shop
 */
router.post("/register-shop", async (req, res) => {
    let createdUserId: string | null = null;

    try {
        const { ownerName, email, phone, password, shopName, address } =
            req.body ?? {};

        if (
            typeof ownerName !== "string" ||
            typeof email !== "string" ||
            typeof phone !== "string" ||
            typeof password !== "string" ||
            typeof shopName !== "string" ||
            typeof address !== "string" ||
            !ownerName.trim() ||
            !email.trim() ||
            !phone.trim() ||
            !shopName.trim() ||
            !address.trim() ||
            password.length < 8
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Owner name, email, phone, password (at least 8 characters), shop name and address are required.",
            });
        }

        const normalizedEmail = email.trim().toLowerCase();

        const existingUser = await User.findOne({
            email: normalizedEmail,
        });

        if (existingUser) {
            return res.status(409).json({
                success: false,
                message: "Email already registered.",
            });
        }

        const passwordHash = await hashPassword(password);

        const user = await User.create({
            name: ownerName.trim(),
            email: normalizedEmail,
            phone: phone.trim(),
            passwordHash,
            role: "shop_owner",
            isActive: true,
        });

        createdUserId = user._id.toString();

        const shop = await Shop.create({
            name: shopName.trim(),
            address: address.trim(),
            owner_id: user._id,
            owner_name: ownerName.trim(),
            phone: phone.trim(),
            is_open: false,

            // Admin approval workflow
            approvalStatus: "pending",
            rejectionReason: "",
        });

        return res.status(201).json({
            success: true,
            message: "Registration successful. Your shop is waiting for admin approval.",

            user: {
                id: user._id,
                name: user.name,
                email: user.email,
                phone: user.phone,
                role: user.role,
            },

            shop: {
                id: shop._id,
                name: shop.name,
                address: shop.address,
                approvalStatus: shop.approvalStatus,
            },
        });
    } catch (error) {
        console.error("Shop registration error:", error);

        // Avoid leaving an owner account behind if shop creation fails.
        if (createdUserId) {
            try {
                await User.findByIdAndDelete(createdUserId);
            } catch (cleanupError) {
                console.error(
                    "Could not clean up incomplete shop registration:",
                    cleanupError
                );
            }
        }

        return res.status(500).json({
            success: false,
            message: "Shop registration failed. Please try again.",
        });
    }
});



// ============================================================
// LOGIN
// ============================================================

router.post("/login", async (req, res) => {
    try {
        const { email, password } = req.body;

        if (
            typeof email !== "string" ||
            typeof password !== "string" ||
            !email.trim() ||
            !password
        ) {
            return res.status(400).json({
                success: false,
                message: "Email and password are required",
            });
        }

        const normalizedEmail = email.trim().toLowerCase();

        const user = await User.findOne({
            email: normalizedEmail,
        });

        if (!user || !user.isActive) {
            return res.status(401).json({
                success: false,
                message: "Invalid email or password",
            });
        }

        const passwordValid = await comparePassword(
            password,
            user.passwordHash
        );

        if (!passwordValid) {
            return res.status(401).json({
                success: false,
                message: "Invalid email or password",
            });
        }

        // Shop Web login is restricted to shop owners.
        // Customer login should use a separate customer flow.
        if (
            user.role !== "customer" &&
            user.role !== "shop_owner" &&
            user.role !== "admin"
        ) {
            return res.status(403).json({
                success: false,
                message: "This account cannot sign in to this application.",
            });
        }
        // Check shop approval before allowing shop-owner login.
        if (user.role === "shop_owner") {
            const shop = await Shop.findOne({
                owner_id: user._id,
            }).select("approvalStatus");

            if (!shop) {
                return res.status(403).json({
                    success: false,
                    message: "No shop is associated with this account.",
                });
            }

            if (shop.approvalStatus === "pending") {
                return res.status(403).json({
                    success: false,
                    message: "Your shop registration is waiting for admin approval.",
                });
            }

            if (shop.approvalStatus === "rejected") {
                return res.status(403).json({
                    success: false,
                    message: "Your shop registration was rejected. Please contact PrintNAI support.",
                });
            }

            if (shop.approvalStatus !== "approved") {
                return res.status(403).json({
                    success: false,
                    message: "Your shop is not approved for login.",
                });
            }
        }
        const token = createToken(
            user._id.toString(),
            user.role
        );

        return res.status(200).json({
            success: true,
            token,
            user: {
                id: user._id,
                name: user.name,
                email: user.email,
                phone: user.phone,
                role: user.role,
            },
        });
    } catch (error) {
        console.error("Login error:", error);

        return res.status(500).json({
            success: false,
            message: "Login failed",
        });
    }
});
router.post(
    "/verify-owner",
    authenticate,
    async (req: AuthRequest, res) => {
        try {
            const { password } = req.body;

            if (typeof password !== "string" || !password) {
                return res.status(400).json({
                    success: false,
                    message: "Password is required",
                });
            }

            if (req.user?.role !== "shop_owner") {
                return res.status(403).json({
                    success: false,
                    message: "Only shop owners can access these settings",
                });
            }

            const user = await User.findById(req.user.userId);

            if (!user || !user.isActive || user.role !== "shop_owner") {
                return res.status(403).json({
                    success: false,
                    message: "Owner account is not available",
                });
            }

            const passwordValid = await comparePassword(
                password,
                user.passwordHash
            );

            if (!passwordValid) {
                return res.status(401).json({
                    success: false,
                    message: "Incorrect password",
                });
            }

            const verificationToken =
                createOwnerVerificationToken(user._id.toString());

            return res.status(200).json({
                success: true,
                message: "Owner verified",
                verificationToken,
                expiresIn: 300,
            });
        } catch (error) {
            console.error("Owner verification error:", error);

            return res.status(500).json({
                success: false,
                message: "Owner verification failed",
            });
        }
    }
);
// ============================================================
// GET CURRENT AUTHENTICATED USER
// ============================================================

router.get("/me", authenticate, async (req: AuthRequest, res) => {
    try {
        if (!req.user) {
            return res.status(401).json({
                success: false,
                message: "Authentication required",
            });
        }

        const user = await User.findById(
            req.user.userId
        ).select("-passwordHash");

        if (!user || !user.isActive) {
            return res.status(404).json({
                success: false,
                message: "User not found",
            });
        }

        return res.status(200).json({
            success: true,
            user: {
                id: user._id,
                name: user.name,
                email: user.email,
                phone: user.phone,
                role: user.role,
            },
        });
    } catch (error) {
        console.error("Get current user error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to get user",
        });
    }
});

export default router;
