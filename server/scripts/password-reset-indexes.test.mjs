import assert from "node:assert/strict";
import { test } from "node:test";
import {
    PASSWORD_RESET_INDEX_REQUIREMENTS,
    runPasswordResetIndexMigration,
    validatePasswordResetIndexApplyTarget,
} from "./password-reset-indexes.mjs";

const productionUri = "mongodb+srv://cluster-prod.example.test/printnai";
const productionHosts = "cluster-prod.example.test";
const productionConfirmation = "APPLY_PASSWORD_RESET_INDEXES_TO_PRODUCTION";
const productionEnv = {
    NODE_ENV: "production",
    PASSWORD_RESET_INDEX_PRODUCTION_HOSTS: productionHosts,
    CONFIRM_PASSWORD_RESET_INDEX_MIGRATION: productionConfirmation,
    CONFIRM_PASSWORD_RESET_INDEX_DATABASE: "printnai",
};

function createFakeDb(initialIndexes = {}) {
    const records = new Map(Object.entries(initialIndexes).map(([name, indexes]) => [name, [...indexes]]));
    const creates = [];
    const reads = [];
    const collectionChecks = [];
    return {
        creates,
        reads,
        collectionChecks,
        db: {
            listCollections({ name }) {
                collectionChecks.push(name);
                return { hasNext: async () => (records.get(name)?.length ?? 0) > 0 };
            },
            collection(name) {
                const indexes = records.get(name) ?? [];
                records.set(name, indexes);
                return {
                    listIndexes() {
                        reads.push(name);
                        return { toArray: async () => [...indexes] };
                    },
                    aggregate(pipeline) {
                        assert.ok(pipeline[0].$group._id);
                        return { hasNext: async () => false };
                    },
                    async createIndex(key, options) {
                        creates.push({ collection: name, key, options });
                        indexes.push({ name: options.name, key, ...options });
                        return options.name;
                    },
                };
            },
        },
    };
}

test("later-collection partial unique conflict is found before any index is created", async () => {
    const laterCollection = PASSWORD_RESET_INDEX_REQUIREMENTS[2].collectionName;
    const conflictKey = { key: 1 };
    const fixture = createFakeDb({
        [laterCollection]: [{
            name: "weaker_partial_rate_limit_key",
            key: conflictKey,
            unique: true,
            partialFilterExpression: { key: { $type: "string" } },
        }],
    });

    await assert.rejects(
        runPasswordResetIndexMigration(fixture.db, "--apply", () => {}),
        /Index preflight failed; no indexes were created: .*sharedratelimits\.weaker_partial_rate_limit_key: .*partialFilterExpression expected undefined/,
    );

    assert.deepEqual(fixture.collectionChecks, PASSWORD_RESET_INDEX_REQUIREMENTS.map(({ collectionName }) => collectionName));
    assert.deepEqual(fixture.reads, [laterCollection]);
    assert.deepEqual(fixture.creates, []);
});

test("apply creates seven missing indexes once and remains idempotent", async () => {
    const fixture = createFakeDb();
    const messages = [];

    await runPasswordResetIndexMigration(fixture.db, "--apply", (message) => messages.push(message));
    assert.equal(fixture.creates.length, 7);
    assert.equal(messages.length, 7);

    fixture.creates.length = 0;
    await runPasswordResetIndexMigration(fixture.db, "--apply", () => {});
    assert.deepEqual(fixture.creates, []);
});

test("production URI with NODE_ENV unset is identified and rejected", () => {
    const env = { ...productionEnv };
    delete env.NODE_ENV;
    assert.throws(
        () => validatePasswordResetIndexApplyTarget(productionUri, env),
        /NODE_ENV does not match the allowlisted production/,
    );
});

test("production URI with NODE_ENV set to development is rejected", () => {
    assert.throws(
        () => validatePasswordResetIndexApplyTarget(productionUri, { ...productionEnv, NODE_ENV: "development" }),
        /NODE_ENV does not match the allowlisted production/,
    );
});

test("production URI without explicit confirmation is rejected", () => {
    const env = { ...productionEnv };
    delete env.CONFIRM_PASSWORD_RESET_INDEX_MIGRATION;
    assert.throws(
        () => validatePasswordResetIndexApplyTarget(productionUri, env),
        /requires explicit production confirmation/,
    );
});

test("production URI applies only with allowlisted host and deliberate typed confirmation", () => {
    assert.deepEqual(validatePasswordResetIndexApplyTarget(productionUri, productionEnv), {
        environment: "production",
        database: "printnai",
    });
});

test("the exact local security-test database is allowed only in explicit test mode", () => {
    const uri = "mongodb://127.0.0.1:27018/printnai_security_test";
    assert.deepEqual(validatePasswordResetIndexApplyTarget(uri, {
        NODE_ENV: "test",
        SECURITY_TEST_ENABLED: "true",
    }), { environment: "test", database: "printnai_security_test" });
    assert.throws(
        () => validatePasswordResetIndexApplyTarget(uri, { NODE_ENV: "development" }),
        /requires explicit security-test mode/,
    );
});

test("unclassified or conflicting database configuration is rejected", () => {
    assert.throws(
        () => validatePasswordResetIndexApplyTarget("mongodb://unknown.example.test/printnai", {
            NODE_ENV: "production",
            CONFIRM_PASSWORD_RESET_INDEX_MIGRATION: productionConfirmation,
            CONFIRM_PASSWORD_RESET_INDEX_DATABASE: "printnai",
        }),
        /unclassified or has conflicting environment host configuration/,
    );
    assert.throws(
        () => validatePasswordResetIndexApplyTarget(productionUri, {
            ...productionEnv,
            PASSWORD_RESET_INDEX_STAGING_HOSTS: productionHosts,
        }),
        /unclassified or has conflicting environment host configuration/,
    );
});

test("verification mode reports missing indexes without creating any", async () => {
    const fixture = createFakeDb();
    await assert.rejects(
        runPasswordResetIndexMigration(fixture.db, "--verify", () => {}),
        /Required physical indexes missing/,
    );
    assert.deepEqual(fixture.creates, []);
});
