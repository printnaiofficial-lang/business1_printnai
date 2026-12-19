import assert from "node:assert/strict";
import test from "node:test";
import { connectDatabase } from "./database.js";

test("redacts MongoDB connection details and rethrows the original error", async () => {
    const uri =
        "mongodb+srv://test%2Duser:synthetic%2Dsecret@cluster.example/printnai?authSource=admin&token=token-secret";
    const cause = new Error(
        `querySrv ENOTFOUND cluster.example; password=synthetic-secret`
    );
    const driverError = Object.assign(
        new Error(
            `Authentication failed while connecting to ${uri}; user=test-user password=synthetic-secret endpoint=cluster.example token=token-secret accessToken=access-secret`,
            { cause }
        ),
        { code: "ENOTFOUND" }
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
            JSON.stringify({
                name: "Error",
                code: "ENOTFOUND",
                message:
                    "Authentication failed while connecting to [REDACTED_MONGODB_URI]; user=[REDACTED_MONGODB_CREDENTIAL] password=[REDACTED_MONGODB_CREDENTIAL] endpoint=[REDACTED_MONGODB_ENDPOINT] token=[REDACTED_MONGODB_CREDENTIAL] accessToken=[REDACTED_MONGODB_CREDENTIAL]",
                cause: {
                    name: "Error",
                    message:
                        "querySrv ENOTFOUND [REDACTED_MONGODB_ENDPOINT]; password=[REDACTED_MONGODB_CREDENTIAL]",
                },
            }),
        ],
    ]);

    const serializedLog = JSON.stringify(logged);
    for (const sensitiveValue of [
        uri,
        "test-user",
        "test%2Duser",
        "synthetic-secret",
        "synthetic%2Dsecret",
        "cluster.example",
        "token-secret",
        "access-secret",
    ]) {
        assert.equal(serializedLog.includes(sensitiveValue), false);
    }
});
