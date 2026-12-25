import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
    PASSWORD_RESET_INDEX_REQUIREMENTS,
    main,
    runPasswordResetIndexMigration,
    runPasswordResetIndexCommand,
    safePasswordResetIndexError,
    validatePasswordResetIndexApplyTarget,
    validatePasswordResetIndexVerifyTarget,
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

function createFakeDb(initialIndexes = {}, duplicateCollections = []) {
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
                        return { hasNext: async () => duplicateCollections.includes(name) };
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

function indexesMissing(...missingNames) {
    const missing = new Set(missingNames);
    return Object.fromEntries(PASSWORD_RESET_INDEX_REQUIREMENTS.map(({ collectionName, indexes }) => [
        collectionName,
        indexes
            .filter(({ name }) => !missing.has(name))
            .map((index) => ({ ...index })),
    ]));
}

function parseMissingIndexNames(output) {
    const match = /Required physical indexes missing:\s*(?<indexes>[A-Za-z0-9_.]+(?:,\s*[A-Za-z0-9_.]+)*)/.exec(String(output));
    return match?.groups?.indexes.split(/\s*,\s*/).filter(Boolean) ?? null;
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

const targetedExpiryIndexMode = "--apply-one=passwordresets.password_reset_expires_ttl";

test("targeted apply creates exactly the selected expiry TTL index", async () => {
    const fixture = createFakeDb(indexesMissing("password_reset_expires_ttl"));
    const messages = [];

    await runPasswordResetIndexMigration(fixture.db, targetedExpiryIndexMode, (message) => messages.push(message));

    assert.equal(fixture.creates.length, 1);
    assert.deepEqual(fixture.creates[0], {
        collection: "passwordresets",
        key: { expiresAt: 1 },
        options: { expireAfterSeconds: 0, name: "password_reset_expires_ttl" },
    });
    assert.equal(messages.length, PASSWORD_RESET_INDEX_REQUIREMENTS.reduce((count, { indexes }) => count + indexes.length, 0));
});

test("CLI main accepts the targeted mode and creates only its selected index", async () => {
    const fixture = createFakeDb(indexesMissing("password_reset_expires_ttl"));
    const env = { ...productionVerifyEnv, ...productionEnv };
    const client = {
        connection: { db: { ...fixture.db, databaseName: "printnai" } },
        async connect() {},
        async disconnect() {},
    };

    const exitCode = await main({
        argv: ["node", "password-reset-indexes.mjs", targetedExpiryIndexMode],
        env,
        client,
        log: () => {},
        logError: () => {},
    });

    assert.equal(exitCode, 0);
    assert.equal(fixture.creates.length, 1);
    assert.equal(fixture.creates[0].collection, "passwordresets");
    assert.equal(fixture.creates[0].options.name, "password_reset_expires_ttl");
});

test("targeted apply refuses any other missing required index without writes", async () => {
    const fixture = createFakeDb(indexesMissing(
        "password_reset_expires_ttl",
        "password_reset_outbox_due",
    ));

    await assert.rejects(
        runPasswordResetIndexMigration(fixture.db, targetedExpiryIndexMode, () => {}),
        /unrelated required indexes are missing: passwordresetoutboxes\.password_reset_outbox_due/,
    );
    assert.deepEqual(fixture.creates, []);
});

test("targeted apply refuses a mismatched unrelated definition without writes", async () => {
    const initialIndexes = indexesMissing("password_reset_expires_ttl");
    initialIndexes.passwordresetoutboxes = initialIndexes.passwordresetoutboxes.map((index) =>
        index.name === "password_reset_outbox_due" ? { ...index, key: { nextAttemptAt: 1, status: 1 } } : index
    );
    const fixture = createFakeDb(initialIndexes);

    await assert.rejects(
        runPasswordResetIndexMigration(fixture.db, targetedExpiryIndexMode, () => {}),
        /Index preflight failed; no indexes were created: passwordresetoutboxes\.password_reset_outbox_due: key\/order expected/,
    );
    assert.deepEqual(fixture.creates, []);
});

test("targeted apply refuses a conflicting target definition without writes", async () => {
    const initialIndexes = indexesMissing();
    initialIndexes.passwordresets.push({
        name: "password_reset_expires_ttl",
        key: { expiresAt: 1 },
    });
    const fixture = createFakeDb(initialIndexes);

    await assert.rejects(
        runPasswordResetIndexMigration(fixture.db, targetedExpiryIndexMode, () => {}),
        /Index preflight failed; no indexes were created: passwordresets\.password_reset_expires_ttl: .*expireAfterSeconds expected 0/,
    );
    assert.deepEqual(fixture.creates, []);
});

test("targeted apply preserves duplicate unique-key checks and performs zero writes", async () => {
    const fixture = createFakeDb(indexesMissing("password_reset_expires_ttl"), ["passwordresets"]);

    await assert.rejects(
        runPasswordResetIndexMigration(fixture.db, targetedExpiryIndexMode, () => {}),
        /Duplicate records prevent required unique indexes: passwordresets\.password_reset_user_unique/,
    );
    assert.deepEqual(fixture.creates, []);
});

test("targeted apply rejects invalid target names before database reads or writes", async () => {
    const fixture = createFakeDb(indexesMissing("password_reset_expires_ttl"));

    await assert.rejects(
        runPasswordResetIndexMigration(fixture.db, "--apply-one=passwordresets.not_an_index", () => {}),
        /Targeted index name must exactly match a required collection\.index definition/,
    );
    assert.deepEqual(fixture.reads, []);
    assert.deepEqual(fixture.creates, []);
});

test("targeted production command retains the existing production target safeguards", async () => {
    const fixture = createFakeDb(indexesMissing("password_reset_expires_ttl"));
    let connectCalls = 0;
    const client = {
        connection: { db: fixture.db },
        async connect() { connectCalls += 1; },
        async disconnect() {},
    };
    const validEnv = { ...productionVerifyEnv, ...productionEnv };
    const invalidEnvironments = [
        { ...validEnv, NODE_ENV: "development" },
        { ...validEnv, PASSWORD_RESET_INDEX_PRODUCTION_HOSTS: "other.example.test" },
        { ...validEnv, CONFIRM_PASSWORD_RESET_INDEX_DATABASE: "other_database" },
        { ...validEnv, CONFIRM_PASSWORD_RESET_INDEX_MIGRATION: "incorrect-confirmation" },
        {
            ...validEnv,
            MONGODB_URI: "mongodb+srv://cluster-stage.example.test/printnai",
            NODE_ENV: "staging",
            PASSWORD_RESET_INDEX_PRODUCTION_HOSTS: "cluster-prod.example.test",
            PASSWORD_RESET_INDEX_STAGING_HOSTS: "cluster-stage.example.test",
            CONFIRM_PASSWORD_RESET_INDEX_MIGRATION: "APPLY_PASSWORD_RESET_INDEXES_TO_STAGING",
        },
        {
            ...validEnv,
            MONGODB_URI: "mongodb://127.0.0.1:27018/printnai_security_test",
            NODE_ENV: "test",
            SECURITY_TEST_ENABLED: "true",
        },
    ];

    for (const env of invalidEnvironments) {
        await assert.rejects(
            runPasswordResetIndexCommand(targetedExpiryIndexMode, { env, client, log: () => {} }),
        );
    }

    assert.equal(connectCalls, 0);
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

test("missing-index preflight recognizes exactly one missing index across native output formats", () => {
    const oneMissing = [
        "Password reset index command failed. { errorName: 'PasswordResetIndexCommandError', message: 'Required physical indexes missing: passwordresets.password_reset_expires_ttl' }",
        "npm error Password reset index command failed.\n  errorName: 'PasswordResetIndexCommandError',\n  message: 'Required physical indexes missing: passwordresets.password_reset_expires_ttl'\nSystem.Management.Automation.RemoteException",
    ];
    for (const output of oneMissing) {
        assert.deepEqual(parseMissingIndexNames(output), ["passwordresets.password_reset_expires_ttl"]);
    }

    const twoMissing = "message: 'Required physical indexes missing: passwordresets.password_reset_expires_ttl, passwordresetoutboxes.password_reset_outbox_due'";
    assert.deepEqual(parseMissingIndexNames(twoMissing), [
        "passwordresets.password_reset_expires_ttl",
        "passwordresetoutboxes.password_reset_outbox_due",
    ]);
    assert.notDeepEqual(parseMissingIndexNames(twoMissing), ["passwordresets.password_reset_expires_ttl"]);

    for (const output of [
        "message: 'Index preflight failed; no indexes were created: passwordresets.other_index: expireAfterSeconds mismatch'",
        "message: 'MongoDB verification operation failed; raw driver details were suppressed.'",
        "npm error No workspaces found",
    ]) {
        assert.equal(parseMissingIndexNames(output), null);
    }
});

test("verifier emits the exact missing list only after checking every definition", async () => {
    const missingName = "password_reset_expires_ttl";
    const completeIndexes = Object.fromEntries(PASSWORD_RESET_INDEX_REQUIREMENTS.map(({ collectionName, indexes }) => [
        collectionName,
        indexes
            .filter(({ name }) => name !== missingName)
            .map((index) => ({ ...index })),
    ]));
    const fixture = createFakeDb(completeIndexes);

    let missingError;
    await assert.rejects(
        runPasswordResetIndexMigration(fixture.db, "--verify", () => {}),
        (error) => {
            missingError = error;
            return /Required physical indexes missing: passwordresets\.password_reset_expires_ttl/.test(error.message);
        },
    );

    assert.equal(
        safePasswordResetIndexError(missingError).message,
        "Required physical indexes missing: passwordresets.password_reset_expires_ttl",
    );
    assert.deepEqual(fixture.creates, []);
});

const productionVerifyEnv = {
    NODE_ENV: "production",
    MONGODB_URI: productionUri,
    PASSWORD_RESET_INDEX_PRODUCTION_HOSTS: productionHosts,
    CONFIRM_PASSWORD_RESET_INDEX_DATABASE: "printnai",
};

test("verification rejects missing production configuration", () => {
    assert.throws(
        () => validatePasswordResetIndexVerifyTarget(productionUri, {}),
        /requires NODE_ENV=production/,
    );
    assert.throws(
        () => validatePasswordResetIndexVerifyTarget(productionUri, {
            NODE_ENV: "production",
            CONFIRM_PASSWORD_RESET_INDEX_DATABASE: "printnai",
        }),
        /host allowlist is required/,
    );
    assert.throws(
        () => validatePasswordResetIndexVerifyTarget(productionUri, {
            ...productionVerifyEnv,
            CONFIRM_PASSWORD_RESET_INDEX_DATABASE: undefined,
        }),
        /confirmed database name does not match/,
    );
});

test("verification rejects unapproved, staging, malformed, and local targets", () => {
    assert.throws(
        () => validatePasswordResetIndexVerifyTarget(productionUri, {
            ...productionVerifyEnv,
            PASSWORD_RESET_INDEX_PRODUCTION_HOSTS: "other.example.test",
        }),
        /not exclusively allowlisted for production/,
    );
    assert.throws(
        () => validatePasswordResetIndexVerifyTarget("mongodb://localhost/printnai", {
            ...productionVerifyEnv,
            MONGODB_URI: "mongodb://localhost/printnai",
            PASSWORD_RESET_INDEX_PRODUCTION_HOSTS: "localhost",
            CONFIRM_PASSWORD_RESET_INDEX_DATABASE: "printnai",
        }),
        /refuses local MongoDB targets/,
    );
    assert.throws(
        () => validatePasswordResetIndexVerifyTarget("not-a-mongodb-uri", productionVerifyEnv),
        /malformed or ambiguous/,
    );
    assert.throws(
        () => validatePasswordResetIndexVerifyTarget(productionUri, {
            ...productionVerifyEnv,
            PASSWORD_RESET_INDEX_STAGING_HOSTS: productionHosts,
        }),
        /not exclusively allowlisted for production/,
    );
});

test("approved hostname accepts the default and approved MongoDB port only", () => {
    assert.deepEqual(
        validatePasswordResetIndexVerifyTarget("mongodb://cluster-prod.example.test/printnai", productionVerifyEnv),
        { environment: "production", database: "printnai" },
    );
    assert.deepEqual(
        validatePasswordResetIndexVerifyTarget("mongodb://cluster-prod.example.test:27017/printnai", productionVerifyEnv),
        { environment: "production", database: "printnai" },
    );
    for (const uri of [
        "mongodb://cluster-prod.example.test:27018/printnai",
        "mongodb://cluster-prod.example.test:27016/printnai",
        "mongodb://cluster-prod.example.test:0/printnai",
        "mongodb://cluster-prod.example.test:65536/printnai",
        "mongodb://cluster-prod.example.test:abc/printnai",
        "mongodb://cluster-prod.example.test:/printnai",
        "mongodb://cluster-prod.example.test:027017/printnai",
        "mongodb://cluster-prod.example.test:27017x/printnai",
    ]) {
        assert.throws(
            () => validatePasswordResetIndexVerifyTarget(uri, productionVerifyEnv),
            /malformed or ambiguous/,
            uri,
        );
    }
});

test("SRV URI without an explicit port remains compatible and with a port is rejected", () => {
    assert.deepEqual(
        validatePasswordResetIndexVerifyTarget(productionUri, productionVerifyEnv),
        { environment: "production", database: "printnai" },
    );
    assert.throws(
        () => validatePasswordResetIndexVerifyTarget("mongodb+srv://cluster-prod.example.test:27017/printnai", productionVerifyEnv),
        /malformed or ambiguous/,
    );
});

test("malformed host and authority representations are rejected", () => {
    for (const uri of [
        "mongodb://user@@cluster-prod.example.test/printnai",
        "mongodb://[cluster-prod.example.test/printnai",
        "mongodb://cluster-prod.example.test]:27017/printnai",
        "mongodb://cluster-prod.example.test:27017:27017/printnai",
        "mongodb://cluster-prod..example.test/printnai",
        "mongodb://cluster-prod.example.test./printnai/extra",
    ]) {
        assert.throws(
            () => validatePasswordResetIndexVerifyTarget(uri, productionVerifyEnv),
            /malformed or ambiguous/,
            uri,
        );
    }
});

test("hostname normalization accepts a trailing dot and case variation", () => {
    const uri = "mongodb://CLUSTER-PROD.EXAMPLE.TEST.:27017/printnai";
    assert.deepEqual(
        validatePasswordResetIndexVerifyTarget(uri, productionVerifyEnv),
        { environment: "production", database: "printnai" },
    );
});

test("canonical local host rejection covers IPv4, IPv6, mapped IPv6, and aliases", () => {
    const localUris = [
        "mongodb://127.0.0.1/printnai",
        "mongodb://127.255.10.9:27017/printnai",
        "mongodb://0.12.34.56/printnai",
        "mongodb://127.1/printnai",
        "mongodb://2130706433/printnai",
        "mongodb://0177.0.0.1/printnai",
        "mongodb://0x7f000001/printnai",
        "mongodb://[::1]/printnai",
        "mongodb://[0:0:0:0:0:0:0:1]:27017/printnai",
        "mongodb://[::ffff:127.0.0.1]/printnai",
        "mongodb://[::ffff:7f00:1]/printnai",
        "mongodb://[::7f00:1]/printnai",
        "mongodb://[::7f00:2]/printnai",
        "mongodb://[::7f01:1]/printnai",
        "mongodb://localhost./printnai",
        "mongodb://DB/printnai",
        "mongodb://service.local/printnai",
        "mongodb://host.docker.internal/printnai",
        "mongodb://mongo/printnai",
    ];
    for (const uri of localUris) {
        assert.throws(
            () => validatePasswordResetIndexVerifyTarget(uri, {
                ...productionVerifyEnv,
                PASSWORD_RESET_INDEX_PRODUCTION_HOSTS: "127.0.0.1,127.255.10.9,localhost,service.local,host.docker.internal,mongo,[::1],[::ffff:127.0.0.1]",
            }),
            /refuses local MongoDB targets/,
            uri,
        );
    }
});

test("IPv4-compatible IPv6 with a non-loopback embedded address remains eligible for allowlisting", () => {
    const uri = "mongodb://[::808:808]/printnai";
    assert.deepEqual(
        validatePasswordResetIndexVerifyTarget(uri, {
            ...productionVerifyEnv,
            PASSWORD_RESET_INDEX_PRODUCTION_HOSTS: "::808:808",
        }),
        { environment: "production", database: "printnai" },
    );
});

test("verification rejects a confirmed database name mismatch", () => {
    assert.throws(
        () => validatePasswordResetIndexVerifyTarget(productionUri, {
            ...productionVerifyEnv,
            CONFIRM_PASSWORD_RESET_INDEX_DATABASE: "another-database",
        }),
        /confirmed database name does not match/,
    );
});

test("connected database identity must match before index reads", async () => {
    let disconnected = false;
    const client = {
        connection: { db: { databaseName: "not-printnai" } },
        async connect() {},
        async disconnect() { disconnected = true; },
    };
    await assert.rejects(
        runPasswordResetIndexCommand("--verify", { env: productionVerifyEnv, client }),
        /Connected database identity did not match/,
    );
    assert.equal(disconnected, true);
});

test("verified definitions pass without calling createIndex", async () => {
    const completeIndexes = Object.fromEntries(PASSWORD_RESET_INDEX_REQUIREMENTS.map(({ collectionName, indexes }) => [
        collectionName,
        indexes.map((index) => ({ ...index })),
    ]));
    const fixture = createFakeDb(completeIndexes);
    const client = {
        connection: { db: { ...fixture.db, databaseName: "printnai" } },
        async connect() {},
        async disconnect() {},
    };
    await runPasswordResetIndexCommand("--verify", { env: productionVerifyEnv, client, log: () => {} });
    assert.deepEqual(fixture.creates, []);
});

test("connection failures return non-zero and suppress raw credential-bearing errors", async () => {
    const rawMessage = [
        "connect failed to mongodb+srv://fixture-user:fixture-password@cluster.example.test/printnai",
        "username=fixture-user password=fixture-password",
        "Authorization: Bearer fixture-bearer-token",
        "JWT eyJfixture.payload.signature",
        "api_key=fixture-api-key re_fixture-resend-key rzp_live_fixture-payment-key",
    ].join("; ");
    const failure = new Error(rawMessage);
    failure.name = "MongoServerSelectionError";
    failure.stack = `${failure.name}: ${rawMessage}`;
    const output = [];
    const client = {
        connection: { db: undefined },
        async connect() { throw failure; },
        async disconnect() {},
    };

    const exitCode = await main({
        argv: ["node", "password-reset-indexes.mjs", "--verify"],
        env: productionVerifyEnv,
        client,
        logError: (...args) => output.push(args),
    });
    const rendered = JSON.stringify(output);

    assert.equal(exitCode, 1);
    assert.match(rendered, /MongoServerSelectionError/);
    assert.match(rendered, /raw driver details were suppressed/);
    for (const sensitive of [
        "fixture-user",
        "fixture-password",
        "cluster.example.test",
        "fixture-bearer-token",
        "eyJfixture.payload.signature",
        "fixture-api-key",
        "fixture-resend-key",
        "fixture-payment-key",
        "mongodb+srv://",
    ]) {
        assert.equal(rendered.includes(sensitive), false, `${sensitive} was disclosed`);
    }
});

test("error names use a strict allowlist and sensitive unknown names fall back to Error", () => {
    const unknown = new Error("a secret message that must not be included");
    unknown.name = "fixture-password-with-secret";
    assert.deepEqual(safePasswordResetIndexError(unknown), {
        errorName: "Error",
        message: "MongoDB verification operation failed; raw driver details were suppressed.",
    });

    const known = new Error("raw detail");
    known.name = "MongoParseError";
    assert.deepEqual(safePasswordResetIndexError(known), {
        errorName: "MongoParseError",
        message: "MongoDB verification operation failed; raw driver details were suppressed.",
    });
});

test("executable missing-URI failure exits non-zero without a stack trace", () => {
    const result = spawnSync(process.execPath, [
        fileURLToPath(new URL("./password-reset-indexes.mjs", import.meta.url)),
        "--verify",
    ], {
        encoding: "utf8",
        env: {
            PATH: process.env.PATH ?? "",
            ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /MONGODB_URI is required/);
    assert.equal(result.stderr.includes("at main"), false);
    assert.equal(result.stderr.includes("at async"), false);
});
