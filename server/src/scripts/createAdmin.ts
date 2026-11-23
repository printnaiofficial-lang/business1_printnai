
import "dotenv/config";
import mongoose from "mongoose";
import { connectDatabase } from "../database.js";
import { User } from "../models/User.js";
import { hashPassword } from "../auth.js";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

async function createAdmin() {
    const rl = createInterface({ input, output });

    try {
        await connectDatabase();

        console.log("\n=== PrintNAI Admin Account Setup ===\n");

        const name = (await rl.question("Admin name: ")).trim();
        const email = (await rl.question("Admin email: "))
            .trim()
            .toLowerCase();
        const password = await rl.question("Admin password: ");

        if (!name || !email || password.length < 12) {
            throw new Error(
                "Name and email are required. Password must have at least 12 characters."
            );
        }

        const existingUser = await User.findOne({ email });

        if (existingUser) {
            throw new Error(
                "This email is already registered. Choose another email."
            );
        }

        const passwordHash = await hashPassword(password);

        const admin = await User.create({
            name,
            email,
            passwordHash,
            role: "admin",
            isActive: true,
        });

        console.log("\nAdmin account created successfully!");
        console.log("Admin ID:", admin._id.toString());
        console.log("Admin email:", admin.email);
        console.log("Role:", admin.role);

    } catch (error) {
        console.error("\nAdmin setup failed:", error);
        process.exitCode = 1;
    } finally {
        rl.close();
        await mongoose.disconnect();
    }
}

createAdmin();
