import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const EXPECTED_DATABASE = "printnai_security_test";
const EXPECTED_HOST = "127.0.0.1";
const EXPECTED_PORT = "27018";

/** Validate the runner's allowlisted test environment without printing its URI. */
export function assertSecurityTestEnvironment(): void {
    const configLines = readFileSync(
        new URL("../../../security-tests/test-config.env", import.meta.url),
        "utf8",
    ).trim().split(/\r?\n/);
    const entries = new Map<string, string>();
    for (const line of configLines) {
        const match = /^(SECURITY_TEST_ENABLED|MONGODB_URI)=(.*)$/.exec(line);
        assert.ok(match, "The isolated test configuration contains an invalid entry.");
        const [, name, value] = match;
        assert.ok(!entries.has(name!), "The isolated test configuration contains a duplicate entry.");
        entries.set(name!, value!);
    }
    assert.deepEqual([...entries.keys()].sort(), ["MONGODB_URI", "SECURITY_TEST_ENABLED"]);
    assert.ok(entries.get("SECURITY_TEST_ENABLED") === "true", "Security test mode must be explicitly enabled.");

    const configuredUri = entries.get("MONGODB_URI");
    assert.ok(configuredUri, "The isolated test database target is missing.");
    let parsedUri: URL;
    try {
        parsedUri = new URL(configuredUri);
    } catch {
        assert.fail("The isolated test database target is invalid.");
    }
    assert.ok(
        parsedUri.protocol === "mongodb:" &&
        parsedUri.hostname === EXPECTED_HOST &&
        parsedUri.port === EXPECTED_PORT &&
        parsedUri.pathname === `/${EXPECTED_DATABASE}` &&
        !parsedUri.username && !parsedUri.password &&
        !parsedUri.search && !parsedUri.hash,
        "The isolated test database target is outside the approved host, port, or database.",
    );

    assert.ok(process.env.SECURITY_TEST_ENABLED === "true", "SECURITY_TEST_ENABLED must be set in the child process.");
    assert.ok(process.env.NODE_ENV === "test", "NODE_ENV must be test in the child process.");
    assert.ok(process.env.MONGODB_URI === configuredUri, "The child database target must match the approved test configuration.");
    assert.ok(process.env.HOST === EXPECTED_HOST, "The test API host must be loopback.");
    assert.ok(process.env.PORT === "4101", "The test API port is not the approved port.");

    for (const name of [
        "DATABASE_URL", "DB_URI", "DB_URL", "MONGO_URL", "MONGO_URI",
        "MONGODB_URL", "MONGO_CONNECTION_STRING", "DOTENV_CONFIG_PATH",
        "NODE_OPTIONS", "NODE_PATH", "RAZORPAY_KEY_ID",
        "RAZORPAY_KEY_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET",
    ]) {
        assert.ok(process.env[name] === undefined, `${name} must not be inherited by the child process.`);
    }
}
