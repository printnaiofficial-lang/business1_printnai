
import dotenv from "dotenv";
import adminRoutes from "./routes/admin.js";
import jwt from "jsonwebtoken";
import path from "node:path";
import express from "express";
import cors from "cors";

dotenv.config();

import { createServer } from "http";
import { Server } from "socket.io";

import { connectDatabase } from "./database.js";

import authRoutes from "./routes/auth.js";
import fileRoutes from "./routes/files.js";
import orderRoutes from "./routes/orders.js";
import shopRoutes from "./routes/shops.js";
import shopOrderRoutes from "./routes/shop.js";
import { Order } from "./models/Order.js";

dotenv.config();

// Express application
const app = express();

// HTTP server
const httpServer = createServer(app);

const PORT = process.env.PORT || 5000;

// Socket.io server
const io = new Server(httpServer, {
    cors: {
        origin: [
            "http://localhost:5173",
            "http://localhost:5174",
        ],
        methods: ["GET", "POST"],
    },
});

// Make Socket.io accessible inside Express routes
app.set("io", io);

// JWT authentication for Socket.io
io.use((socket, next) => {
    const token = socket.handshake.auth?.token;

    if (!token) {
        return next(new Error("Authentication required"));
    }

    try {
        const JWT_SECRET = process.env.JWT_SECRET;

        if (!JWT_SECRET || JWT_SECRET.length < 32) {
            throw new Error(
                "JWT_SECRET must be configured with at least 32 characters"
            );
        }

        const decoded = jwt.verify(token, JWT_SECRET) as {
            userId: string;
            role: string;
        };

        socket.data.userId = decoded.userId;
        socket.data.role = decoded.role;

        next();
    } catch {
        next(new Error("Invalid or expired token"));
    }
});

// Express middleware
app.use(cors());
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
    console.log(
        "Authenticated socket connected:",
        socket.data.userId
    );

    // Customer requests access to an order room
    socket.on("join:order", async (orderId: string) => {
        try {
            if (
                typeof orderId !== "string" ||
                !/^[a-fA-F0-9]{24}$/.test(orderId)
            ) {
                socket.emit("order:error", {
                    message: "Invalid order ID",
                });
                return;
            }

            const order = await Order.findById(orderId);

            if (!order) {
                socket.emit("order:error", {
                    message: "Order not found",
                });
                return;
            }

            // Verify order ownership
            const isCustomer =
                order.customer_id.toString() === socket.data.userId;

            if (
                socket.data.role !== "customer" ||
                !isCustomer
            ) {
                socket.emit("order:error", {
                    message: "You are not authorized to view this order",
                });
                return;
            }

            // Join authorized order room
            const roomName = `order:${orderId}`;

            await socket.join(roomName);

            socket.emit("order:joined", {
                orderId,
                success: true,
            });

            console.log(
                `Customer ${socket.data.userId} joined order room: ${orderId}`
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



        httpServer.listen(PORT, () => {
            console.log(`PrintNAI server running on port ${PORT}`);
            console.log("Socket.io is ready");
            console.log("Automatic order expiry timer is disabled");
        });
    } catch (error) {
        console.error("Failed to start PrintNAI server:", error);
        process.exit(1);
    }
}

startServer();
