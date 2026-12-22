import { User } from "../models/User.js";
import { NextFunction, Request, Response } from "express";
import type { JwtPayload } from "jsonwebtoken";
import {
    verifyJwt,
    verifyOwnerVerificationToken,
} from "../auth.js";

const AUTH_QUERY_MAX_TIME_MS = 5000;

export interface AuthRequest extends Request {
    user?: {
        userId: string;
        role: string;
    };
}

interface AuthenticatedUser {
    _id: { toString(): string };
    role: string;
    isActive: boolean;
    tokenVersion?: number;
}

type UserLookup = (userId: string) => Promise<AuthenticatedUser | null>;

async function findAuthenticatedUser(
    userId: string
): Promise<AuthenticatedUser | null> {
    return User.findById(userId)
        .maxTimeMS(AUTH_QUERY_MAX_TIME_MS)
        .select("role isActive tokenVersion");
}

export async function resolveAuthenticatedToken(
    token: string,
    findUser: UserLookup = findAuthenticatedUser
): Promise<{ userId: string; role: string } | null> {
    let decoded: string | JwtPayload;
    try {
        decoded = verifyJwt(token);
    } catch {
        return null;
    }

    if (
        typeof decoded === "string" ||
        typeof decoded.userId !== "string" ||
        typeof decoded.role !== "string" ||
        (decoded.tokenVersion !== undefined &&
            (!Number.isSafeInteger(decoded.tokenVersion) ||
                decoded.tokenVersion < 0)) ||
        decoded.purpose !== undefined
    ) {
        return null;
    }

    const user = await findUser(decoded.userId);
    if (
        !user ||
        !user.isActive ||
        user.role !== decoded.role ||
        (user.tokenVersion ?? 0) !== (decoded.tokenVersion ?? 0)
    ) {
        return null;
    }

    return {
        userId: user._id.toString(),
        role: user.role,
    };
}

export async function authenticate(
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

    let user: { userId: string; role: string } | null;
    try {
        user = await resolveAuthenticatedToken(authHeader.substring(7));
    } catch (error) {
        console.error("Authentication user lookup error:", error);
        return res.status(500).json({
            success: false,
            message: "Unable to verify authentication",
        });
    }

    if (!user) {
        return res.status(401).json({
            success: false,
            message: "Invalid or expired token",
        });
    }

    req.user = user;
    next();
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
            .maxTimeMS(AUTH_QUERY_MAX_TIME_MS)
            .select("role isActive email");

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

        const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
        const userEmail = user.email?.trim().toLowerCase();

        if (!adminEmail || userEmail !== adminEmail) {
            return res.status(403).json({
                success: false,
                message: "Access denied. Unauthorized admin account.",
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
