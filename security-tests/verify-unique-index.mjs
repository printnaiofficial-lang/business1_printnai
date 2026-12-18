import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MongoClient } from "mongodb";

const EXPECTED_DATABASE = "printnai_security_test";
const EXPECTED_HOST = "127.0.0.1";
const EXPECTED_PORT = "27018";
const CONFIG_PATH = fileURLToPath(
    new URL("./test-config.env", import.meta.url),
);

function readApprovedConfig() {
    const allowedKeys = new Set(["SECURITY_TEST_ENABLED", "MONGODB_URI"]);
    const config = {};

    for (const line of readFileSync(CONFIG_PATH, "utf8").split(/\r?\n/)) {
        const entry = line.trim();
        if (!entry || entry.startsWith("#")) continue;

        const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(entry);
        assert.ok(match, "Test config contains an invalid entry.");

        const [, key, value] = match;
        assert.ok(allowedKeys.has(key), `Test config contains a disallowed key: ${key}`);
        assert.ok(!(key in config), `Test config contains a duplicate key: ${key}`);
        config[key] = value.trim();
    }

    assert.deepEqual(
        Object.keys(config).sort(),
        [...allowedKeys].sort(),
        "Test config must contain exactly the approved keys.",
    );
    assert.equal(config.SECURITY_TEST_ENABLED, "true");

    const uri = new URL(config.MONGODB_URI);
    assert.equal(uri.protocol, "mongodb:");
    assert.equal(uri.hostname, EXPECTED_HOST);
    assert.equal(uri.port, EXPECTED_PORT);
    assert.equal(uri.pathname, `/${EXPECTED_DATABASE}`);
    assert.equal(uri.username, "");
    assert.equal(uri.password, "");
    assert.equal(uri.search, "");
    assert.equal(uri.hash, "");

    for (const name of [
        "MONGODB_URI",
        "DATABASE_URL",
        "MONGO_URL",
        "DOTENV_CONFIG_PATH",
    ]) {
        assert.ok(
            !process.env[name],
            `Refusing to run while inherited ${name} is set.`,
        );
    }

    assert.ok(
        !process.env.NODE_ENV || process.env.NODE_ENV === "test",
        "NODE_ENV must be unset or set to test.",
    );

    return config;
}

function pass(message) {
    console.log(`PASS ${message}`);
}

let client;
let db;
let collectionName;
let collectionCreationAttempted = false;
let collectionCreated = false;

try {
    const config = readApprovedConfig();

    client = new MongoClient(config.MONGODB_URI, {
        serverSelectionTimeoutMS: 5000,
    });
    await client.connect();

    db = client.db(EXPECTED_DATABASE);
    assert.equal(db.databaseName, EXPECTED_DATABASE);
    pass("connected to the approved isolated test database");

    collectionName = `unique_index_probe_${randomUUID().replaceAll("-", "")}`;
    collectionCreationAttempted = true;
    await db.createCollection(collectionName);
    // Only a confirmed create acknowledgement authorizes cleanup. If the
    // response is uncertain, leave the random namespace untouched rather
    // than risk dropping a collection this run cannot prove it created.
    collectionCreated = true;
    pass(`created temporary probe collection ${collectionName}`);

    const collection = db.collection(collectionName);
    const indexName = await collection.createIndex(
        { order_number: 1 },
        { unique: true, name: "order_number_1" },
    );

    const indexes = await collection.listIndexes().toArray();
    const physicalIndexExists = indexes.some(
        (index) =>
            index.name === indexName &&
            index.unique === true &&
            index.key?.order_number === 1 &&
            Object.keys(index.key).length === 1,
    );

    assert.ok(physicalIndexExists, "Physical unique index was not found.");
    pass("physical unique index on { order_number: 1 } exists");

    const duplicateOrderNumber = `probe-duplicate-${randomUUID()}`;
    const attempts = await Promise.allSettled([
        collection.insertOne({
            _id: `${collectionName}-a`,
            order_number: duplicateOrderNumber,
        }),
        collection.insertOne({
            _id: `${collectionName}-b`,
            order_number: duplicateOrderNumber,
        }),
    ]);

    const succeeded = attempts.filter((attempt) => attempt.status === "fulfilled");
    const failed = attempts.filter((attempt) => attempt.status === "rejected");

    assert.equal(succeeded.length, 1, "Expected exactly one concurrent insert to succeed.");
    assert.equal(failed.length, 1, "Expected exactly one concurrent insert to fail.");
    assert.equal(
        failed[0].reason?.code,
        11000,
        "The losing concurrent insert did not fail with MongoDB E11000.",
    );
    pass("concurrent duplicate insert produced one success and one E11000");

    const duplicateCount = await collection.countDocuments({
        order_number: duplicateOrderNumber,
    });
    assert.equal(duplicateCount, 1);
    pass("exactly one document exists for the duplicated order number");

    const distinctResult = await collection.insertOne({
        _id: `${collectionName}-distinct`,
        order_number: `probe-distinct-${randomUUID()}`,
    });
    assert.equal(distinctResult.acknowledged, true);
    pass("a different order number inserted successfully");
} catch (error) {
    console.error(`FAIL ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
} finally {
    if (db && collectionName && collectionCreated) {
        try {
            const dropped = await db.collection(collectionName).drop();
            assert.equal(dropped, true);
            pass("temporary probe collection dropped");
        } catch (error) {
            console.error(
                `FAIL probe cleanup: ${error instanceof Error ? error.message : String(error)}`,
            );
            process.exitCode = 1;
        }
    } else if (db && collectionName && collectionCreationAttempted) {
        console.warn(
            `CLEANUP SKIPPED: collection creation was not confirmed; leaving ${collectionName} untouched.`,
        );
        process.exitCode = 1;
    }

    if (client) {
        try {
            await client.close();
            pass("MongoDB connection closed");
        } catch (error) {
            console.error(
                `FAIL closing MongoDB connection: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            );
            process.exitCode = 1;
        }
    }
}
