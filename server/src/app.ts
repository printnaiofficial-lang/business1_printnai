
import adminRoutes from "./routes/admin.js";
import path from "node:path";
import express from "express";
import cors from "cors";

import { createServer } from "http";
import { Server } from "socket.io";

import { connectDatabase } from "./database.js";
import {
    createExpressCorsOptions,
    createExpressOriginGuard,
    createSocketOriginOptions,
    parseCorsAllowedOrigins,
} from "./config/corsOrigins.js";
import { resolveAuthenticatedToken } from "./middleware/auth.js";
import { securityHeaders } from "./middleware/securityHeaders.js";
import {
    joinCustomerOrderRoom,
    joinRoomIfNotMember,
} from "./utils/socketAuthorization.js";
import {
    reserveSocketConnection,
    SocketAbuseProtection,
} from "./utils/socketRateLimits.js";

import authRoutes from "./routes/auth.js";
import fileRoutes from "./routes/files.js";
import orderRoutes from "./routes/orders.js";
import shopRoutes from "./routes/shops.js";
import shopOrderRoutes from "./routes/shop.js";
import { Shop } from "./models/Shop.js";
import { startPasswordResetOutboxWorker } from "./services/passwordResetOutbox.js";
import { verifyPasswordResetIndexes } from "./services/passwordResetIndexes.js";
import {
    createSocketAuthorizationHealth,
    socketUserRoom,
    startTokenVersionRevocation,
} from "./services/socketSessionRevocation.js";

const corsAllowedOrigins = parseCorsAllowedOrigins(
    process.env.CORS_ALLOWED_ORIGINS,
    process.env.NODE_ENV
);
const app = express();

// HTTP server
const httpServer = createServer(app);

const PORT = process.env.PORT || 5000;

// Socket.io server
const io = new Server(httpServer, {
    ...createSocketOriginOptions(corsAllowedOrigins),
});
const socketAbuseProtection = new SocketAbuseProtection();
const socketAuthorizationHealth = createSocketAuthorizationHealth();

// Make Socket.io accessible inside Express routes
app.set("io", io);

// JWT authentication for Socket.io
io.use(async (socket, next) => {
    if (!socketAuthorizationHealth.isHealthy()) {
        return next(new Error("Socket authorization is temporarily unavailable."));
    }
    if (!socketAbuseProtection.allowConnection(socket.handshake.address)) {
        return next(new Error("Too many connection attempts. Try again later."));
    }

    const token = socket.handshake.auth?.token;

    if (typeof token !== "string" || !token) {
        return next(new Error("Authentication required"));
    }

    let releaseSocket: (() => void) | null = null;
    try {
        const user = await resolveAuthenticatedToken(token);
        if (!user) {
            return next(new Error("Invalid or expired token"));
        }

        releaseSocket = reserveSocketConnection(
            socketAbuseProtection.activeSockets,
            user.userId,
            socket
        );
        if (!releaseSocket) {
            return next(new Error("Too many active connections"));
        }

        socket.data.userId = user.userId;
        socket.data.role = user.role;

        next();
    } catch (error) {
        releaseSocket?.();
        console.error("Socket authentication user lookup error:", error);
        next(new Error("Unable to verify authentication"));
    }
});

// Express middleware
app.use(securityHeaders);
app.use(createExpressOriginGuard(corsAllowedOrigins));
app.use(cors(createExpressCorsOptions(corsAllowedOrigins)));
app.use(express.json());
app.use(
    "/uploads/shops",
    express.static(
        path.resolve(process.cwd(), "uploads", "shops")
    )
);

// API routes
app.use("/api/auth", authRoutes);
app.use("/api/shops", shopRoutes);
app.use("/api/shop", shopOrderRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/files", fileRoutes);

app.use("/api/admin", adminRoutes);

console.log("Order routes registered");
console.log("Shop routes registered");
console.log("File routes registered");

// Health check
app.get("/health", (_req, res) => {
    res.json({
        success: true,
        message: "PrintNAI server is running",
    });
});

// API test
app.get("/api/test", (_req, res) => {
    res.json({
        success: true,
        message: "API test route works",
    });
});

// Socket.io connection
io.on("connection", (socket) => {
    const authenticatedUserId = typeof socket.data.userId === "string" ? socket.data.userId : "";
    if (authenticatedUserId) {
        void Promise.resolve(socket.join(socketUserRoom(authenticatedUserId))).catch(() => socket.disconnect(true));
    }
    console.log(
        "Authenticated socket connected:",
        socket.data.userId
    );

    socket.on("join:shop", async () => {
        const userId = typeof socket.data.userId === "string" ? socket.data.userId : "";
        if (socket.data.role !== "shop_owner" || !userId || !socketAbuseProtection.allowOrderRoomJoin(socket.id, userId)) {
            socket.emit("shop:error", { message: "Shop access denied" });
            return;
        }
        try {
            const currentUser = await resolveAuthenticatedToken(String(socket.handshake.auth?.token ?? ""));
            if (!currentUser || currentUser.userId !== userId || currentUser.role !== "shop_owner") {
                socket.disconnect(true);
                return;
            }
            const shop = await Shop.findOne({ owner_id: userId }).select("_id").maxTimeMS(5000);
            if (!shop) {
                socket.emit("shop:error", { message: "Shop not found" });
                return;
            }
            await joinRoomIfNotMember(
                `shop:${shop._id.toString()}`,
                (room) => socket.rooms.has(room),
                (room) => socket.join(room)
            );
            socket.emit("shop:joined", { success: true });
        } catch {
            socket.emit("shop:error", { message: "Unable to join shop updates" });
        }
    });

    // Customer requests access to an order room
    socket.on("join:order", async (orderId: string) => {
        try {
            const userId =
                typeof socket.data.userId === "string"
                    ? socket.data.userId
                    : "";
            if (
                !socketAbuseProtection.allowOrderRoomJoin(
                    socket.id,
                    userId
                )
            ) {
                socket.emit("order:error", {
                    message: "Too many requests. Please try again later.",
                });
                return;
            }

            if (
                typeof orderId !== "string" ||
                !/^[a-fA-F0-9]{24}$/.test(orderId)
            ) {
                socket.emit("order:error", {
                    message: "Invalid order ID",
                });
                return;
            }

            const authorization = await joinCustomerOrderRoom(
                socket.handshake.auth?.token,
                orderId,
                (roomName) =>
                    joinRoomIfNotMember(
                        roomName,
                        (candidateRoom) => socket.rooms.has(candidateRoom),
                        (candidateRoom) => socket.join(candidateRoom)
                    )
            );
            if (!authorization.authorized) {
                const roomName = `order:${orderId}`;
                await socket.leave(roomName);
                socket.emit("order:error", {
                    message:
                        authorization.reason === "authentication"
                            ? "Authentication required"
                            : "Order not found or access denied",
                });
                if (authorization.reason === "authentication") {
                    socket.disconnect(true);
                }
                return;
            }

            socket.emit("order:joined", {
                orderId,
                success: true,
            });

            console.log(
                `Customer ${authorization.userId} joined order room: ${orderId}`
            );
        } catch (error) {
            console.error("Order room error:", error);

            socket.emit("order:error", {
                message: "Unable to join order room",
            });
        }
    });

    // Socket disconnection
    socket.on("disconnect", () => {
        console.log(
            "Socket disconnected:",
            socket.data.userId
        );
    });
});

// Start server
async function startServer() {
    try {
        await connectDatabase();
        await verifyPasswordResetIndexes();
        startTokenVersionRevocation(io, socketAuthorizationHealth);
        startPasswordResetOutboxWorker();



        const onListening = () => {
            console.log(`PrintNAI server running on port ${PORT}`);
            console.log("Socket.io is ready");
            console.log("Automatic order expiry timer is disabled");
        };

        if (process.env.SECURITY_TEST_ENABLED === "true") {
            const testPort = Number(PORT);
            if (
                !Number.isInteger(testPort) ||
                testPort < 1 ||
                testPort > 65535
            ) {
                throw new Error(
                    "Security-test API port must be a valid TCP port."
                );
            }
            httpServer.listen(testPort, "127.0.0.1", onListening);
        } else {
            httpServer.listen(PORT, onListening);
        }
    } catch (error: unknown) {
        const sanitizeStartupDiagnostic = (value: string): string =>
            value
                .replace(
                    /(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql):\/\/[^\s"'<>]+/gi,
                    "[REDACTED_CONNECTION_STRING]"
                )
                .replace(
                    /\b(authorization\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
                    "$1[REDACTED]"
                )
                .replace(
                    /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi,
                    "$1 [REDACTED]"
                )
                .replace(
                    /((?:password|passwd|pwd|credential|client[_ -]?secret|jwt[_ -]?secret|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|token|secret|authorization|key[_ -]?secret)\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&]+)/gi,
                    "$1[REDACTED]"
                )
                .replace(
                    /\b(?:re|rzp_live|rzp_test|sk_live|sk_test|pk_live|pk_test|rk_live|rk_test)_[A-Za-z0-9_-]{6,}\b/gi,
                    "[REDACTED_PROVIDER_KEY]"
                )
                .replace(
                    /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
                    "[REDACTED_JWT]"
                )
                .slice(0, 2000);
        const errorName =
            error instanceof Error && error.name.trim()
                ? sanitizeStartupDiagnostic(error.name)
                : "UnknownError";
        const message =
            error instanceof Error
                ? error.message
                : typeof error === "string"
                  ? error
                  : "Unknown startup error.";

        console.error("Failed to start PrintNAI server.", {
            errorName,
            message: sanitizeStartupDiagnostic(message),
        });
        process.exit(1);
    }
}

startServer();
