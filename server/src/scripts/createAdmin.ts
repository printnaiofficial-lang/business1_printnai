
import "dotenv/config";
import mongoose from "mongoose";
import { connectDatabase } from "../database.js";
import { User } from "../models/User.js";
import { hashPassword } from "../auth.js";
import { emitKeypressEvents } from "node:readline";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

class PasswordInputInterruptedError extends Error {
    constructor() {
        super("Password input interrupted.");
        this.name = "PasswordInputInterruptedError";
    }
}

function readHiddenPassword(prompt: string): Promise<string> {
    if (!input.isTTY || typeof input.setRawMode !== "function") {
        return Promise.reject(
            new Error("Password input requires an interactive terminal.")
        );
    }

    return new Promise((resolve, reject) => {
        let password = "";
        const wasRaw = input.isRaw;

        const cleanup = () => {
            input.removeListener("keypress", onKeypress);
            input.removeListener("close", onClose);
            input.setRawMode(wasRaw);
        };

        const onClose = () => {
            cleanup();
            output.write("\n");
            reject(new PasswordInputInterruptedError());
        };

        const onKeypress = (
            character: string,
            key: { name?: string; ctrl?: boolean; meta?: boolean }
        ) => {
            if (
                key.ctrl &&
                (key.name === "c" || key.name === "d")
            ) {
                cleanup();
                output.write("\n");
                reject(new PasswordInputInterruptedError());
            } else if (key.name === "return" || key.name === "enter") {
                cleanup();
                output.write("\n");
                resolve(password);
            } else if (key.name === "backspace") {
                password = Array.from(password).slice(0, -1).join("");
            } else if (!key.ctrl && !key.meta && character) {
                password += character;
            }
        };

        try {
            emitKeypressEvents(input);
            input.setRawMode(true);
            input.on("keypress", onKeypress);
            input.on("close", onClose);
            output.write(prompt);
            input.resume();
        } catch (error) {
            cleanup();
            reject(error);
        }
    });
}

async function createAdmin() {
    const rl = createInterface({ input, output });

    try {
        await connectDatabase();

        console.log("\n=== PrintNAI Admin Account Setup ===\n");

        const name = (await rl.question("Admin name: ")).trim();
        const email = (await rl.question("Admin email: "))
            .trim()
            .toLowerCase();
        rl.close();
        const password = await readHiddenPassword("Admin password: ");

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
        if (error instanceof PasswordInputInterruptedError) {
            console.error("\nAdmin setup interrupted.");
            process.exitCode = 130;
        } else {
            console.error("\nAdmin setup failed:", error);
            process.exitCode = 1;
        }
    } finally {
        rl.close();
        await mongoose.disconnect();
    }
}

createAdmin();
