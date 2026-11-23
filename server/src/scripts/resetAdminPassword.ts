
import dotenv from "dotenv";
import mongoose from "mongoose";

dotenv.config({ path: "server/.env" });

import { User } from "../models/User.js";

async function resetAdminPassword() {
    try {
        console.log("Starting admin password reset...");

        const email = process.env.ADMIN_EMAIL;
        const password = process.env.NEW_ADMIN_PASSWORD;

        if (!email || !password) {
            throw new Error("Admin email or password is missing.");
        }

        if (password.length < 12) {
            throw new Error("Password must contain at least 12 characters.");
        }

        const { connectDatabase } = await import("../database.js");
        const { hashPassword } = await import("../auth.js");

        await connectDatabase();

        console.log("Hashing new password...");

        const passwordHash = await hashPassword(password);

        const admin = await User.findOneAndUpdate(
            {
                email: email.trim().toLowerCase(),
                role: "admin",
            },
            {
                $set: {
                    passwordHash,
                    isActive: true,
                },
            },
            { new: true }
        );

        if (!admin) {
            throw new Error("Admin account not found.");
        }

        console.log("Admin password updated successfully!");
        console.log("Admin email:", admin.email);

    } catch (error) {
        console.error("Password reset failed:", error);
        process.exitCode = 1;
    } finally {
        if (mongoose.connection.readyState !== 0) {
            await mongoose.disconnect();
        }
    }
}

resetAdminPassword();
