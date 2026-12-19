import assert from "node:assert/strict";
import test from "node:test";
import { connectDatabase } from "./database.js";

test("redacts MongoDB URIs from connection diagnostics and rethrows the original error", async () => {
    const uri =
        "mongodb+srv://test-user:synthetic-secret@cluster.example/printnai";
    const cause = new Error(`querySrv ENOTFOUND ${uri}`);
    const driverError = new Error(
        `Authentication failed while connecting to ${uri}`,
        { cause }
    );
    const logged: unknown[][] = [];
    const originalConsoleError = console.error;
    console.error = (...args: unknown[]) => {
        logged.push(args);
    };

    try {
        await assert.rejects(
            connectDatabase({
                env: { NODE_ENV: "production", MONGODB_URI: uri },
                connect: async () => {
                    throw driverError;
                },
            }),
            (error: unknown) => error === driverError
        );
    } finally {
        console.error = originalConsoleError;
    }

    assert.deepEqual(logged, [
        [
            "MongoDB connection failed:",
            {
                name: "Error",
                message:
                    "Authentication failed while connecting to [REDACTED_MONGODB_URI]",
                cause: {
                    name: "Error",
                    message: "querySrv ENOTFOUND [REDACTED_MONGODB_URI]",
                },
            },
        ],
    ]);
});
