import { User } from "../models/User.js";
import "dotenv/config";
import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { verifyOwnerVerificationToken } from "../auth.js";

const JWT_SECRET: string = (() => {
    const secret = process.env.JWT_SECRET;

    if (!secret || secret.length < 32) {
        throw new Error(
            "JWT_SECRET must be configured with at least 32 characters"
        );
    }

    return secret;
})();

export interface AuthRequest extends Request {
    user?: {
        userId: string;
        role: string;
    };
}

export function authenticate(
    req: AuthRequest,
    res: Response,
    next: NextFunction
) {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith("Bearer ")) {
        return res.status(401).json({
            success: false,
            message: "Authentication required",
        });
    }

    const token = authHeader.substring(7);

    try {
        const decoded = jwt.verify(token, JWT_SECRET);

        if (
            typeof decoded === "string" ||
            typeof decoded.userId !== "string" ||
            typeof decoded.role !== "string"
        ) {
            return res.status(401).json({
                success: false,
                message: "Invalid token payload",
            });
        }

        req.user = {
            userId: decoded.userId,
            role: decoded.role,
        };

        next();
    } catch {
        return res.status(401).json({
            success: false,
            message: "Invalid or expired token",
        });
    }
}

export function requireOwnerVerification(
    req: AuthRequest,
    res: Response,
    next: NextFunction
) {
    if (!req.user || req.user.role !== "shop_owner") {
        return res.status(403).json({
            success: false,
            message: "Shop owner access required",
        });
    }

    const verificationToken =
        req.headers["x-owner-verification"];

    if (
        typeof verificationToken !== "string" ||
        !verifyOwnerVerificationToken(
            verificationToken,
            req.user.userId
        )
    ) {
        return res.status(403).json({
            success: false,
            message: "Owner verification required or expired",
        });
    }

    next();

}
export async function requireAdmin(
    req: AuthRequest,
    res: Response,
    next: NextFunction
) {
    try {
        if (!req.user) {
            return res.status(401).json({
                success: false,
                message: "Authentication required",
            });
        }

        const user = await User.findById(req.user.userId)
            .select("role isActive");

        if (!user || !user.isActive) {
            return res.status(403).json({
                success: false,
                message: "Your account is inactive or unavailable",
            });
        }

        if (user.role !== "admin") {
            return res.status(403).json({
                success: false,
                message: "Admin access required",
            });
        }

        next();
    } catch (error) {
        console.error("Admin authorization error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to verify admin access",
        });
    }
}