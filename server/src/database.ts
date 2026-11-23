import mongoose from "mongoose";

const MONGODB_URI =
    process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/printnai";

export async function connectDatabase(): Promise<void> {
    try {
        await mongoose.connect(MONGODB_URI);

        console.log("MongoDB connected successfully");
    } catch (error) {
        console.error("MongoDB connection failed:", error);
        process.exit(1);
    }
}