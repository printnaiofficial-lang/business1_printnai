import { Router } from "express";
import mongoose from "mongoose";
import { randomBytes } from "node:crypto";
import { OAuth2Client } from "google-auth-library";

import { authenticate } from "../middleware/auth.js";
import type { AuthRequest } from "../middleware/auth.js";
import { User } from "../models/User.js";
import type { IUser } from "../models/User.js";
import { PasswordReset } from "../models/PasswordReset.js";
import { PasswordResetOutbox } from "../models/PasswordResetOutbox.js";
import { Shop } from "../models/Shop.js";
import { recordAdminActivity } from "../services/adminActivityLog.js";
import {
    comparePassword,
    createToken,
    createOwnerVerificationToken,
    hashPassword,
} from "../auth.js";
import {
    authenticatedUserAndIpKey,
    createFailureOnlyRateLimit,
    createRateLimitMiddleware,
    requestIpKey,
} from "../utils/rateLimit.js";
import { createSharedPasswordResetRateLimit } from "../utils/sharedPasswordResetRateLimit.js";
import { runPasswordResetTransaction } from "../services/passwordResetTransaction.js";
import { completePasswordResetTransaction } from "../services/completePasswordReset.js";
import {
    generatePasswordResetCode,
    generatePasswordResetSalt,
    generatePasswordResetToken,
    hashPasswordResetCode,
    hashPasswordResetToken,
    isPasswordResetConfigured,
    isPasswordResetPepperConfigured,
    normalizeResetEmail,
    passwordResetCodeMatches,
    passwordResetEmailRateLimitKey,
    PASSWORD_RESET_AUTH_TTL_MS,
    PASSWORD_RESET_CODE_TTL_MS,
    PASSWORD_RESET_MAX_ATTEMPTS,
    encryptPasswordResetCode,
    enforceMinimumPasswordResetResponseDuration,
} from "../services/passwordReset.js";


const router = Router();
const AUTH_QUERY_MAX_TIME_MS = 5000;
const registerShopRateLimit = createRateLimitMiddleware([
    { limit: 5, windowMs: 60 * 60_000, key: requestIpKey },
]);
const registerCustomerRateLimit = createRateLimitMiddleware([
    { limit: 5, windowMs: 60 * 60_000, key: requestIpKey },
]);
const loginFailureLimit = createFailureOnlyRateLimit({
    limit: 10,
    windowMs: 15 * 60_000,
    key: requestIpKey,
});
const ownerVerificationFailureLimit = createFailureOnlyRateLimit({
    limit: 5,
    windowMs: 15 * 60_000,
    key: authenticatedUserAndIpKey,
});
const googleLoginRateLimit = createRateLimitMiddleware([
    { limit: 10, windowMs: 15 * 60_000, key: requestIpKey },
]);
const googleCustomerLinkRateLimit = createRateLimitMiddleware([
    { limit: 5, windowMs: 15 * 60_000, key: authenticatedUserAndIpKey },
    { limit: 10, windowMs: 15 * 60_000, key: requestIpKey },
]);
const passwordResetRequestRateLimit = createSharedPasswordResetRateLimit([
    { limit: 3, windowMs: 15 * 60_000, key: passwordResetEmailRateLimitKey },
    { limit: 10, windowMs: 15 * 60_000, key: requestIpKey },
]);
const passwordResetVerificationRateLimit = createSharedPasswordResetRateLimit([
    {
        limit: 5,
        windowMs: 15 * 60_000,
        key: (req) => `password-reset-verify:${passwordResetEmailRateLimitKey(req)}`,
    },
    { limit: 20, windowMs: 15 * 60_000, key: requestIpKey },
]);
const passwordResetCompletionRateLimit = createSharedPasswordResetRateLimit([
    {
        limit: 5,
        windowMs: 15 * 60_000,
        key: (req) =>
            `password-reset-completion:${String((req.body as Record<string, unknown> | undefined)?.resetToken ?? "")}`,
    },
    { limit: 10, windowMs: 15 * 60_000, key: requestIpKey },
]);
const PASSWORD_RESET_REQUEST_MESSAGE =
    "If this address matches an eligible account, a code may be delivered. We cannot confirm delivery; if you do not receive one, try again later.";
const securityTestModeRequested =
    process.env.SECURITY_TEST_ENABLED !== undefined ||
    process.env.NODE_ENV === "test";
const securityTestMode =
    process.env.SECURITY_TEST_ENABLED === "true" &&
    process.env.NODE_ENV === "test";

if (securityTestModeRequested && !securityTestMode) {
    throw new Error(
        "Google authentication requires explicit security-test mode."
    );
}

const googleClient = securityTestMode
    ? undefined
    : new OAuth2Client();

class GoogleCustomerAccountConflict extends Error {}

function isDuplicateKeyError(error: unknown): boolean {
    return (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === 11000
    );
}

function requireGoogleCustomer(
    user: IUser,
    googleId: string
): IUser {
    if (
        !user.isActive ||
        user.role !== "customer" ||
        (user.googleId && user.googleId !== googleId)
    ) {
        throw new GoogleCustomerAccountConflict();
    }

    return user;
}

async function findGoogleCustomer(googleId: string): Promise<IUser | null> {
    return User.findOne({ googleId }).maxTimeMS(AUTH_QUERY_MAX_TIME_MS);
}

async function resolveGoogleCustomer(
    googleId: string,
    email: string,
    name: string
): Promise<IUser> {
    let user = await findGoogleCustomer(googleId);
    if (user) {
        return requireGoogleCustomer(user, googleId);
    }

    user = await User.findOne({ email }).maxTimeMS(AUTH_QUERY_MAX_TIME_MS);
    if (user) {
        throw new GoogleCustomerAccountConflict();
    }

    const passwordHash = await hashPassword(
        randomBytes(32).toString("base64url")
    );

    try {
        return await User.create({
            name,
            email,
            passwordHash,
            googleId,
            role: "customer",
            isActive: true,
        });
    } catch (error) {
        if (!isDuplicateKeyError(error)) {
            throw error;
        }

        const concurrentlyCreatedGoogleUser =
            await findGoogleCustomer(googleId);
        if (concurrentlyCreatedGoogleUser) {
            return requireGoogleCustomer(
                concurrentlyCreatedGoogleUser,
                googleId
            );
        }

        const concurrentlyCreatedEmailUser = await User.findOne({ email })
            .maxTimeMS(AUTH_QUERY_MAX_TIME_MS);
        if (concurrentlyCreatedEmailUser) {
            throw new GoogleCustomerAccountConflict();
        }

        throw new GoogleCustomerAccountConflict();
    }
}

async function issuePasswordResetCode(
    user?: Pick<IUser, "_id" | "email">
): Promise<void> {
    if (!user) {
        const session = await User.startSession();
        await runPasswordResetTransaction(session, async () => {
            await PasswordReset.findOne({ userId: new mongoose.Types.ObjectId() }).session(session);
        });
        return;
    }
    const userId = user._id.toString();
    const code = generatePasswordResetCode();
    const codeSalt = generatePasswordResetSalt();
    const codeHash = hashPasswordResetCode(userId, codeSalt, code);
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_CODE_TTL_MS);
    const session = await User.startSession();
    await runPasswordResetTransaction(session, async () => {
            const previous = await PasswordReset.findOne({
                userId: user._id,
            }).session(session);
            if (
                (previous?.lastRequestedAt &&
                    Date.now() - previous.lastRequestedAt.getTime() < 60_000) ||
                (previous?.deliveryLeaseUntil &&
                    previous.deliveryLeaseUntil.getTime() > Date.now())
            ) {
                return;
            }
            const generation = (previous?.generation ?? 0) + 1;
            await PasswordReset.findOneAndUpdate(
                { userId: user._id, ...(previous ? { generation: previous.generation } : {}) },
                {
                    $set: {
                        userId: user._id,
                        codeHash,
                        codeSalt,
                        attempts: 0,
                        expiresAt,
                        generation,
                        lastRequestedAt: new Date(),
                    },
                    $unset: { verifiedAt: "", resetTokenHash: "", consumedAt: "" },
                },
                {
                    upsert: !previous,
                    returnDocument: "after",
                    runValidators: true,
                    setDefaultsOnInsert: true,
                    session,
                }
            );
            await PasswordResetOutbox.create(
                [
                    {
                        userId: user._id,
                        generation,
                        encryptedCode: encryptPasswordResetCode(code),
                        status: "pending",
                        attempts: 0,
                        nextAttemptAt: new Date(),
                    },
                ],
                { session }
            );
    });
}

// ============================================================
// CUSTOMER REGISTRATION
// ============================================================

router.post(
    "/register-customer",
    registerCustomerRateLimit,
    async (req, res) => {
        try {
            const body = req.body;
            if (
                typeof body !== "object" ||
                body === null ||
                Array.isArray(body) ||
                Object.keys(body).some((key) =>
                    !["name", "email", "password"].includes(key)
                )
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Only name, email, and password are allowed.",
                });
            }

            const { name, email, password } = body as Record<string, unknown>;
            const normalizedName =
                typeof name === "string" ? name.trim() : "";
            const normalizedEmail =
                typeof email === "string" ? email.trim().toLowerCase() : "";

            if (!normalizedName || !normalizedEmail || typeof password !== "string") {
                return res.status(400).json({
                    success: false,
                    message: "Name, email, and password are required.",
                });
            }

            if (
                normalizedName.length > 100 ||
                normalizedEmail.length > 254 ||
                !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Name or email is invalid.",
                });
            }

            if (
                password.length < 8 ||
                Buffer.byteLength(password, "utf8") > 72
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Password must be at least 8 characters and no more than 72 UTF-8 bytes.",
                });
            }

            const existingUser = await User.findOne({
                email: normalizedEmail,
            }).maxTimeMS(AUTH_QUERY_MAX_TIME_MS);

            if (existingUser) {
                return res.status(409).json({
                    success: false,
                    message: "Email already registered.",
                });
            }

            const passwordHash = await hashPassword(password);
            const user = await User.create({
                name: normalizedName,
                email: normalizedEmail,
                passwordHash,
                role: "customer",
                isActive: true,
            });

            return res.status(201).json({
                success: true,
                user: {
                    id: user._id,
                    name: user.name,
                    email: user.email,
                    role: user.role,
                },
            });
        } catch (error) {
            if (
                typeof error === "object" &&
                error !== null &&
                "code" in error &&
                error.code === 11000 &&
                "keyPattern" in error &&
                typeof error.keyPattern === "object" &&
                error.keyPattern !== null &&
                "email" in error.keyPattern
            ) {
                return res.status(409).json({
                    success: false,
                    message: "Email already registered.",
                });
            }

            console.error("Customer registration error");
            return res.status(500).json({
                success: false,
                message: "Customer registration failed. Please try again.",
            });
        }
    }
);


/**
 * SHOP OWNER REGISTRATION
 * POST /api/auth/register-shop
 */
router.post("/register-shop", registerShopRateLimit, async (req, res) => {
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
        }).maxTimeMS(AUTH_QUERY_MAX_TIME_MS);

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
                await User.findByIdAndDelete(createdUserId)
                    .maxTimeMS(AUTH_QUERY_MAX_TIME_MS);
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

router.post("/login", loginFailureLimit.middleware, async (req, res) => {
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
        }).maxTimeMS(AUTH_QUERY_MAX_TIME_MS);

        if (!user || !user.isActive) {
            loginFailureLimit.recordFailure(req);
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
            loginFailureLimit.recordFailure(req);
            return res.status(401).json({
                success: false,
                message: "Invalid email or password",
            });
        }

        if (user.role === "admin") {
            return res.status(403).json({
                success: false,
                message: "Password login is not available for this account.",
            });
        }

        // Shop Web login is restricted to shop owners.
        // Customer login should use a separate customer flow.
        if (
            user.role !== "customer" &&
            user.role !== "shop_owner"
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
            })
                .maxTimeMS(AUTH_QUERY_MAX_TIME_MS)
                .select("approvalStatus");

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
            user.role,
            user.tokenVersion ?? 0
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
    ownerVerificationFailureLimit.middleware,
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

            const user = await User.findById(req.user.userId)
                .maxTimeMS(AUTH_QUERY_MAX_TIME_MS);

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
                ownerVerificationFailureLimit.recordFailure(req);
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
        )
            .maxTimeMS(AUTH_QUERY_MAX_TIME_MS)
            .select("-passwordHash");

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
                ...(user.role === "customer"
                    ? { googleLinked: Boolean(user.googleId) }
                    : {}),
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
router.post("/google", googleLoginRateLimit, async (req, res) => {
    try {
        if (securityTestMode || !googleClient) {
            return res.status(503).json({
                success: false,
                message: "Google authentication is disabled in security-test mode",
            });
        }

        const { credential } = req.body;

        if (!credential || typeof credential !== "string") {
            return res.status(400).json({
                success: false,
                message: "Google credential is required",
            });
        }

        const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
        const ADMIN_EMAIL = process.env.ADMIN_EMAIL?.toLowerCase().trim();

        if (!GOOGLE_CLIENT_ID || !ADMIN_EMAIL) {
            return res.status(500).json({
                success: false,
                message: "Google authentication configuration is missing",
            });
        }

        const ticket = await googleClient.verifyIdToken({
            idToken: credential,
            audience: GOOGLE_CLIENT_ID,
        });

        const payload = ticket.getPayload();

        if (!payload || !payload.email || payload.email_verified !== true) {
            return res.status(401).json({
                success: false,
                message: "Invalid or unverified Google account",
            });
        }

        const email = payload.email.toLowerCase().trim();

        // Only the configured administrator is allowed
        if (email !== ADMIN_EMAIL) {
            return res.status(403).json({
                success: false,
                message: "Access denied. Administrator account required.",
            });
        }

        // Find the existing admin account
        const user = await User.findOne({ email })
            .maxTimeMS(AUTH_QUERY_MAX_TIME_MS);

        if (!user || !user.isActive || user.role !== "admin") {
            return res.status(403).json({
                success: false,
                message: "Administrator account is not authorized",
            });
        }

        // Generate PrintNAI JWT
        const token = createToken(
            user._id.toString(),
            user.role,
            user.tokenVersion ?? 0
        );

        try {
            await recordAdminActivity({
                adminId: user._id.toString(),
                action: "admin_login",
                description: "Administrator signed in with Google",
                targetType: "authentication",
            });
        } catch (activityError) {
            console.error("Admin login activity log failed:", activityError);
        }

        return res.status(200).json({
            success: true,
            message: "Admin login successful",
            token,
            user: {
                id: user._id,
                name: user.name,
                email: user.email,
                role: user.role,
            },
        });

    } catch (error) {
        console.error("Google admin login error:", error);

        return res.status(401).json({
            success: false,
            message: "Google authentication failed",
        });
    }
});

router.post(
    "/google/customer",
    googleLoginRateLimit,
    async (req, res) => {
        if (securityTestMode || !googleClient) {
            return res.status(503).json({
                success: false,
                message: "Google authentication is unavailable.",
            });
        }

        const body = req.body;
        if (
            typeof body !== "object" ||
            body === null ||
            Array.isArray(body) ||
            Object.keys(body).some((key) => key !== "credential")
        ) {
            return res.status(400).json({
                success: false,
                message: "Only a Google credential is allowed.",
            });
        }

        const credential = (body as Record<string, unknown>).credential;
        if (
            typeof credential !== "string" ||
            credential.length === 0 ||
            credential.length > 16_384
        ) {
            return res.status(400).json({
                success: false,
                message: "A valid Google credential is required.",
            });
        }

        const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim();
        if (!googleClientId) {
            return res.status(503).json({
                success: false,
                message: "Google sign-in is not configured.",
            });
        }

        let payload;
        try {
            const ticket = await googleClient.verifyIdToken({
                idToken: credential,
                audience: googleClientId,
            });
            payload = ticket.getPayload();
        } catch {
            return res.status(401).json({
                success: false,
                message: "Google sign-in could not verify your account.",
            });
        }

        const email =
            typeof payload?.email === "string"
                ? payload.email.trim().toLowerCase()
                : "";
        const googleId =
            typeof payload?.sub === "string" ? payload.sub.trim() : "";

        if (
            !payload ||
            payload.email_verified !== true ||
            !googleId ||
            googleId.length > 255 ||
            email.length > 254 ||
            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
        ) {
            return res.status(401).json({
                success: false,
                message: "A verified Google account is required.",
            });
        }

        const claimedName =
            typeof payload.name === "string" ? payload.name.trim() : "";
        const name = (
            claimedName || email.slice(0, email.indexOf("@"))
        ).slice(0, 100);

        try {
            const user = await resolveGoogleCustomer(
                googleId,
                email,
                name
            );
            const token = createToken(
                user._id.toString(),
                user.role,
                user.tokenVersion ?? 0
            );

            return res.status(200).json({
                success: true,
                message: "Google sign-in successful.",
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
            if (
                error instanceof GoogleCustomerAccountConflict ||
                isDuplicateKeyError(error)
            ) {
                return res.status(409).json({
                    success: false,
                    message:
                        "This Google account cannot be linked to the PrintNAI account. Sign in with email and password or contact support.",
                });
            }

            console.error("Customer Google sign-in account processing failed.");
            return res.status(500).json({
                success: false,
                message: "Google sign-in failed. Please try again.",
            });
        }
    }
);

router.post(
    "/google/customer/link",
    authenticate,
    googleCustomerLinkRateLimit,
    async (req: AuthRequest, res) => {
        if (!req.user) {
            return res.status(401).json({
                success: false,
                message: "Authentication required.",
            });
        }

        if (req.user.role !== "customer") {
            return res.status(403).json({
                success: false,
                message: "Customer access required.",
            });
        }

        const body = req.body;
        if (
            typeof body !== "object" ||
            body === null ||
            Array.isArray(body) ||
            Object.keys(body).some((key) => key !== "credential")
        ) {
            return res.status(400).json({
                success: false,
                message: "Only a Google credential is allowed.",
            });
        }

        const credential = (body as Record<string, unknown>).credential;
        if (
            typeof credential !== "string" ||
            credential.length === 0 ||
            credential.length > 16_384
        ) {
            return res.status(400).json({
                success: false,
                message: "A valid Google credential is required.",
            });
        }

        const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim();
        if (!googleClientId || !googleClient) {
            return res.status(503).json({
                success: false,
                message: "Google account linking is unavailable.",
            });
        }

        let payload;
        try {
            const ticket = await googleClient.verifyIdToken({
                idToken: credential,
                audience: googleClientId,
            });
            payload = ticket.getPayload();
        } catch {
            return res.status(401).json({
                success: false,
                message: "Google account verification failed.",
            });
        }

        const email =
            typeof payload?.email === "string"
                ? payload.email.trim().toLowerCase()
                : "";
        const googleId =
            typeof payload?.sub === "string" ? payload.sub.trim() : "";

        if (
            !payload ||
            payload.email_verified !== true ||
            !googleId ||
            googleId.length > 255 ||
            email.length > 254 ||
            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
        ) {
            return res.status(401).json({
                success: false,
                message: "A verified Google account is required.",
            });
        }

        try {
            const user = await User.findById(req.user.userId)
                .maxTimeMS(AUTH_QUERY_MAX_TIME_MS)
                .select("email role isActive googleId");

            if (!user || !user.isActive || user.role !== "customer") {
                return res.status(401).json({
                    success: false,
                    message: "Customer account is unavailable.",
                });
            }

            const accountEmail = user.email.trim().toLowerCase();
            if (
                email !== accountEmail ||
                (user.googleId && user.googleId !== googleId)
            ) {
                return res.status(409).json({
                    success: false,
                    message:
                        "This Google account cannot be linked to this PrintNAI account.",
                });
            }

            const linkedUser = await User.findOneAndUpdate(
                {
                    _id: user._id,
                    role: "customer",
                    isActive: true,
                    email: accountEmail,
                    $or: [
                        { googleId: { $exists: false } },
                        { googleId },
                    ],
                },
                { $set: { googleId } },
                { new: true, runValidators: true }
            ).maxTimeMS(AUTH_QUERY_MAX_TIME_MS);

            if (!linkedUser) {
                return res.status(409).json({
                    success: false,
                    message:
                        "This Google account cannot be linked to this PrintNAI account.",
                });
            }

            return res.status(200).json({
                success: true,
                googleLinked: true,
            });
        } catch (error) {
            if (isDuplicateKeyError(error)) {
                return res.status(409).json({
                    success: false,
                    message:
                        "This Google account cannot be linked to this PrintNAI account.",
                });
            }

            console.error("Customer Google account linking failed.");
            return res.status(500).json({
                success: false,
                message: "Google account linking failed. Please try again.",
            });
        }
    }
);

router.post(
    "/forgot-password",
    passwordResetRequestRateLimit,
    async (req, res) => {
        const body = req.body;
        if (
            typeof body !== "object" ||
            body === null ||
            Array.isArray(body) ||
            Object.keys(body).some((key) => key !== "email")
        ) {
            return res.status(400).json({
                success: false,
                message: "A valid email address is required.",
            });
        }

        const rawEmail = (body as Record<string, unknown>).email;
        const email =
            typeof rawEmail === "string" ? normalizeResetEmail(rawEmail) : "";
        if (
            email.length > 254 ||
            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
        ) {
            return res.status(400).json({
                success: false,
                message: "A valid email address is required.",
            });
        }

        if (!isPasswordResetConfigured()) {
            return res.status(503).json({
                success: false,
                message: "Password reset is temporarily unavailable.",
            });
        }

        try {
            const started = Date.now();
            const user = await User.findOne({
                email,
                role: "customer",
                isActive: true,
            })
                .maxTimeMS(AUTH_QUERY_MAX_TIME_MS)
                .select("_id email role isActive");

            await issuePasswordResetCode(user ?? undefined);
            await new Promise((resolve) =>
                setTimeout(resolve, Math.max(0, 150 - (Date.now() - started)))
            );
            return res.status(202).json({
                success: true,
                message: PASSWORD_RESET_REQUEST_MESSAGE,
            });
        } catch {
            console.error("Password reset request processing failed.");
            return res.status(503).json({
                success: false,
                message: "Password reset is temporarily unavailable.",
            });
        }
    }
);

router.post(
    "/verify-reset-code",
    passwordResetVerificationRateLimit,
    async (req, res) => {
        const body = req.body;
        if (
            typeof body !== "object" ||
            body === null ||
            Array.isArray(body) ||
            Object.keys(body).some((key) => !["email", "code"].includes(key))
        ) {
            return res.status(400).json({
                success: false,
                message: "The reset code is invalid or expired.",
            });
        }

        const values = body as Record<string, unknown>;
        const email =
            typeof values.email === "string"
                ? normalizeResetEmail(values.email)
                : "";
        const code = typeof values.code === "string" ? values.code.trim() : "";
        if (
            email.length > 254 ||
            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
            !/^\d{6}$/.test(code)
        ) {
            return res.status(400).json({
                success: false,
                message: "The reset code is invalid or expired.",
            });
        }

        if (!isPasswordResetPepperConfigured()) {
            return res.status(503).json({
                success: false,
                message: "Password reset is temporarily unavailable.",
            });
        }

        const verificationStartedAt = Date.now();
        const invalidCodeResponse = async () => {
            await enforceMinimumPasswordResetResponseDuration(verificationStartedAt);
            return res.status(400).json({
                success: false,
                message: "The reset code is invalid or expired.",
            });
        };

        try {
            const user = await User.findOne({
                email,
                role: "customer",
                isActive: true,
            })
                .maxTimeMS(AUTH_QUERY_MAX_TIME_MS)
                .select("_id");

            if (!user) {
                return await invalidCodeResponse();
            }

            const reset = await PasswordReset.findOne({
                userId: user._id,
            })
                .maxTimeMS(AUTH_QUERY_MAX_TIME_MS)
                .select("+codeHash +codeSalt");
            const now = new Date();
            if (
                !reset ||
                !reset.codeHash ||
                !reset.codeSalt ||
                reset.verifiedAt ||
                reset.consumedAt ||
                reset.expiresAt.getTime() <= now.getTime() ||
                reset.attempts >= PASSWORD_RESET_MAX_ATTEMPTS
            ) {
                return await invalidCodeResponse();
            }

            const userId = user._id.toString();
            const candidateHash = hashPasswordResetCode(
                userId,
                reset.codeSalt,
                code
            );
            if (!passwordResetCodeMatches(reset.codeHash, candidateHash)) {
                await PasswordReset.updateOne(
                    {
                        _id: reset._id,
                        codeHash: reset.codeHash,
                        verifiedAt: null,
                        consumedAt: null,
                        expiresAt: { $gt: now },
                        attempts: { $lt: PASSWORD_RESET_MAX_ATTEMPTS },
                    },
                    { $inc: { attempts: 1 } }
                ).maxTimeMS(AUTH_QUERY_MAX_TIME_MS);
                return await invalidCodeResponse();
            }

            const resetToken = generatePasswordResetToken();
            const resetExpiresAt = new Date(
                Date.now() + PASSWORD_RESET_AUTH_TTL_MS
            );
            const verifiedReset = await PasswordReset.findOneAndUpdate(
                {
                    _id: reset._id,
                    codeHash: reset.codeHash,
                    codeSalt: reset.codeSalt,
                    verifiedAt: null,
                    consumedAt: null,
                    expiresAt: { $gt: now },
                    attempts: { $lt: PASSWORD_RESET_MAX_ATTEMPTS },
                },
                {
                    $set: {
                        verifiedAt: now,
                        resetTokenHash: hashPasswordResetToken(resetToken),
                        expiresAt: resetExpiresAt,
                    },
                    $unset: {
                        codeHash: "",
                        codeSalt: "",
                    },
                },
                { returnDocument: "after", runValidators: true }
            ).maxTimeMS(AUTH_QUERY_MAX_TIME_MS);

            if (!verifiedReset) {
                return await invalidCodeResponse();
            }

            return res.status(200).json({
                success: true,
                resetToken,
            });
        } catch {
            console.error("Password reset code verification failed.");
            return res.status(503).json({
                success: false,
                message: "Password reset is temporarily unavailable.",
            });
        }
    }
);

router.post(
    "/reset-password",
    passwordResetCompletionRateLimit,
    async (req, res) => {
        const body = req.body;
        if (
            typeof body !== "object" ||
            body === null ||
            Array.isArray(body) ||
            Object.keys(body).some((key) =>
                !["resetToken", "password"].includes(key)
            )
        ) {
            return res.status(400).json({
                success: false,
                message: "The reset authorization or password is invalid.",
            });
        }

        const values = body as Record<string, unknown>;
        const resetToken =
            typeof values.resetToken === "string" ? values.resetToken : "";
        const password =
            typeof values.password === "string" ? values.password : "";
        if (
            !/^[A-Za-z0-9_-]{43}$/.test(resetToken) ||
            password.length < 8 ||
            Buffer.byteLength(password, "utf8") > 72
        ) {
            return res.status(400).json({
                success: false,
                message: "The reset authorization or password is invalid.",
            });
        }

        if (!isPasswordResetPepperConfigured()) {
            return res.status(503).json({
                success: false,
                message: "Password reset is temporarily unavailable.",
            });
        }

        try {
            const tokenHash = hashPasswordResetToken(resetToken);
            const reset = await PasswordReset.findOne({
                resetTokenHash: tokenHash,
                verifiedAt: { $ne: null },
                consumedAt: null,
            })
                .maxTimeMS(AUTH_QUERY_MAX_TIME_MS)
                .select("+resetTokenHash");
            const now = new Date();
            if (
                !reset ||
                reset.expiresAt.getTime() <= now.getTime() ||
                !reset.resetTokenHash
            ) {
                return res.status(400).json({
                    success: false,
                    message: "The reset authorization is invalid or expired.",
                });
            }

            const passwordHash = await hashPassword(password);
            const changed = await completePasswordResetTransaction(
                reset._id,
                tokenHash,
                passwordHash
            );
            if (!changed) {
                return res.status(400).json({
                    success: false,
                    message: "The reset authorization is invalid or expired.",
                });
            }

            return res.status(200).json({
                success: true,
                message: "Your password has been reset. You can now sign in.",
            });
        } catch {
            console.error("Customer password reset failed.");
            return res.status(503).json({
                success: false,
                message: "Password reset is temporarily unavailable.",
            });
        }
    }
);

export default router;
