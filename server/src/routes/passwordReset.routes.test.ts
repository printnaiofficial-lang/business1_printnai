import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { request as httpRequest, type Server } from "node:http";
import { after, test } from "node:test";
import express from "express";
import mongoose from "mongoose";

const originalEnvironment = {
    JWT_SECRET: process.env.JWT_SECRET,
    NODE_ENV: process.env.NODE_ENV,
    PASSWORD_RESET_CODE_PEPPER: process.env.PASSWORD_RESET_CODE_PEPPER,
    PASSWORD_RESET_FROM_EMAIL: process.env.PASSWORD_RESET_FROM_EMAIL,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    SECURITY_TEST_ENABLED: process.env.SECURITY_TEST_ENABLED,
};

process.env.JWT_SECRET = randomBytes(32).toString("base64url");
process.env.NODE_ENV = "development";
process.env.PASSWORD_RESET_CODE_PEPPER = randomBytes(32).toString("base64url");
process.env.PASSWORD_RESET_FROM_EMAIL = "PrintNAI <no-reply@example.test>";
process.env.RESEND_API_KEY = "test-resend-key";
delete process.env.SECURITY_TEST_ENABLED;

const [
    { default: router },
    { User },
    { PasswordReset },
    { PasswordResetOutbox },
    { SharedRateLimit },
    { comparePassword },
    { processPasswordResetOutboxBatch },
] = await Promise.all([
    import("./auth.js"),
    import("../models/User.js"),
    import("../models/PasswordReset.js"),
    import("../models/PasswordResetOutbox.js"),
    import("../models/SharedRateLimit.js"),
    import("../auth.js"),
    import("../services/passwordResetOutbox.js"),
]);

type TestUser = {
    _id: string;
    name: string;
    email: string;
    passwordHash: string;
    googleId?: string;
    tokenVersion: number;
    role: string;
    isActive: boolean;
};

type TestReset = {
    _id: string;
    userId: string;
    codeHash?: string;
    codeSalt?: string;
    attempts: number;
    expiresAt: Date;
    verifiedAt?: Date;
    resetTokenHash?: string;
    consumedAt?: Date;
    generation?: number;
    lastRequestedAt?: Date;
    deliveryLeaseUntil?: Date;
};

type Query<T> = Promise<T> & {
    maxTimeMS(milliseconds: number): Query<T>;
    select(fields: string): Query<T>;
    session(value: unknown): Query<T>;
};

type HttpResult = {
    status: number;
    body: Record<string, unknown>;
};

let activeUser: TestUser | null = null;
let resetRecord: TestReset | null = null;
let requestSequence = 0;
let failUserPasswordUpdate = false;
let failResetAuthorizationConsume = false;
let transactionQueue = Promise.resolve();
const outboxJobs = new Map<string, Record<string, unknown>>();
const rateBuckets = new Map<string, { count: number }>();
const app = express();
app.set("trust proxy", true);
app.use(express.json());
app.use("/api/auth", router);
const server = app.listen(0, "127.0.0.1");

await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
});

function queryResult<T>(value: T): Query<T> {
    const query = Promise.resolve(value) as Query<T>;
    query.maxTimeMS = () => query;
    query.select = () => query;
    query.session = () => query;
    return query;
}

function replaceMethod(
    target: object,
    key: string,
    value: unknown
): () => void {
    const original = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, {
        configurable: true,
        writable: true,
        value,
    });

    return () => {
        if (original) {
            Object.defineProperty(target, key, original);
        } else {
            Reflect.deleteProperty(target, key);
        }
    };
}

function cloneReset(value: TestReset | null): TestReset | null {
    if (!value) return null;
    return {
        ...value,
        expiresAt: new Date(value.expiresAt),
        ...(value.verifiedAt
            ? { verifiedAt: new Date(value.verifiedAt) }
            : {}),
        ...(value.consumedAt
            ? { consumedAt: new Date(value.consumedAt) }
            : {}),
    };
}

function getResetRecord(): TestReset | null {
    return resetRecord;
}

function matchesReset(
    record: TestReset | null,
    filter: Record<string, unknown>
): record is TestReset {
    if (!record) return false;
    for (const [key, expected] of Object.entries(filter)) {
        if (key === "$or" && Array.isArray(expected)) {
            if (!expected.some((alternative) => matchesReset(record, alternative as Record<string, unknown>))) return false;
        } else if (key === "deliveryLeaseUntil" && typeof expected === "object" && expected !== null && "$lte" in expected) {
            if (record.deliveryLeaseUntil && record.deliveryLeaseUntil > (expected as { $lte: Date }).$lte) return false;
        } else if (key === "deliveryLeaseUntil" && expected === null) {
            if (record.deliveryLeaseUntil) return false;
        } else if (key === "generation") {
            if (record.generation !== expected) return false;
        } else if (key === "_id" || key === "userId") {
            if (String(record[key]) !== String(expected)) return false;
        } else if (key === "expiresAt" && typeof expected === "object" && expected) {
            const lowerBound = (expected as { $gt?: Date }).$gt;
            if (lowerBound && record.expiresAt.getTime() <= lowerBound.getTime()) {
                return false;
            }
        } else if (
            (key === "verifiedAt" || key === "consumedAt") &&
            typeof expected === "object" &&
            expected !== null &&
            "$ne" in expected
        ) {
            const actual = record[key];
            const forbiddenValue = (expected as { $ne: unknown }).$ne;
            if (
                forbiddenValue === null
                    ? actual === undefined
                    : actual === forbiddenValue
            ) {
                return false;
            }
        } else if (
            key === "attempts" &&
            typeof expected === "object" &&
            expected !== null &&
            "$lt" in expected
        ) {
            if (
                record.attempts >=
                Number((expected as { $lt: unknown }).$lt)
            ) {
                return false;
            }
        } else if (key === "verifiedAt" || key === "consumedAt") {
            if (expected === null ? Boolean(record[key]) : record[key] !== expected) {
                return false;
            }
        } else if (record[key as keyof TestReset] !== expected) {
            return false;
        }
    }
    return true;
}

function applyResetUpdate(
    record: TestReset,
    update: Record<string, Record<string, unknown>>
): void {
    Object.assign(record, update.$set ?? {});
    for (const key of Object.keys(update.$unset ?? {})) {
        delete record[key as keyof TestReset];
    }
    if (update.$inc?.attempts !== undefined) {
        record.attempts += Number(update.$inc.attempts);
    }
}

async function runMockTransaction(operation: () => Promise<unknown>): Promise<unknown> {
    const prior = transactionQueue;
    let release!: () => void;
    transactionQueue = new Promise<void>((resolve) => { release = resolve; });
    await prior;
    const userBefore = activeUser ? { ...activeUser } : null;
    const resetBefore = cloneReset(resetRecord);
    const jobsBefore = new Map([...outboxJobs].map(([key, value]) => [key, { ...value }]));
    try {
        return await operation();
    } catch (error) {
        if (activeUser && userBefore) Object.assign(activeUser, userBefore);
        resetRecord = resetBefore;
        outboxJobs.clear();
        for (const [key, value] of jobsBefore) outboxJobs.set(key, value);
        throw error;
    } finally {
        release();
    }
}

function installMocks(
    user: TestUser | null,
    fetcher: typeof fetch = async () => new Response(null, { status: 200 })
): () => void {
    activeUser = user;
    resetRecord = null;
    failUserPasswordUpdate = false;
    failResetAuthorizationConsume = false;
    transactionQueue = Promise.resolve();
    outboxJobs.clear();
    rateBuckets.clear();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetcher;

    const restores = [
        replaceMethod(User, "startSession", () => ({
            withTransaction: async (operation: () => Promise<unknown>) => runMockTransaction(operation),
            endSession: async () => undefined,
        })),
        replaceMethod(mongoose, "startSession", () => ({
            withTransaction: async (operation: () => Promise<unknown>) => runMockTransaction(operation),
            endSession: async () => undefined,
        })),
        replaceMethod(SharedRateLimit, "findOneAndUpdate", (filter: { key: string }, update: { $inc: { count: number } }) => {
            const bucket = rateBuckets.get(filter.key) ?? { count: 0 };
            bucket.count += update.$inc.count;
            rateBuckets.set(filter.key, bucket);
            return queryResult(bucket);
        }),
        replaceMethod(PasswordResetOutbox, "create", (documents: Array<Record<string, unknown>>) => {
            for (const document of documents) outboxJobs.set(String(document.generation), { ...document, _id: `outbox-${document.generation}` });
            return Promise.resolve(documents);
        }),
        replaceMethod(PasswordResetOutbox, "findOneAndUpdate", (filter: { $or: Array<Record<string, unknown>> }, update: { $set: Record<string, unknown>; $inc: Record<string, number> }) => {
            const job = [...outboxJobs.values()].find((candidate) => candidate.status === "pending" || candidate.status === "processing");
            if (!job) return queryResult(null);
            const due = (filter.$or[0] as { "nextAttemptAt": { $lte: Date } }).nextAttemptAt.$lte;
            if (job.status === "pending" && new Date(String(job.nextAttemptAt)).getTime() > due.getTime()) return queryResult(null);
            Object.assign(job, update.$set);
            job.attempts = Number(job.attempts ?? 0) + Number(update.$inc.attempts ?? 0);
            return queryResult(job);
        }),
        replaceMethod(PasswordResetOutbox, "updateOne", (filter: { _id: string }, update: { $set?: Record<string, unknown>; $unset?: Record<string, unknown> }) => {
            const job = [...outboxJobs.values()].find((candidate) => candidate._id === filter._id);
            if (job) {
                Object.assign(job, update.$set ?? {});
                for (const key of Object.keys(update.$unset ?? {})) delete job[key];
            }
            return queryResult({ modifiedCount: job ? 1 : 0 });
        }),
        replaceMethod(PasswordReset, "exists", (filter: Record<string, unknown>) => queryResult(resetRecord && String(resetRecord.userId) === String(filter.userId) && resetRecord.generation === filter.generation && resetRecord.expiresAt > (filter.expiresAt as { $gt: Date }).$gt ? { _id: "reset-record-1" } : null)),
        replaceMethod(User, "findOne", (filter: Record<string, unknown>) => {
            const matching =
                activeUser &&
                (filter.email === undefined || activeUser.email === filter.email) &&
                (filter._id === undefined || String(activeUser._id) === String(filter._id)) &&
                (filter.role === undefined || activeUser.role === filter.role) &&
                (filter.isActive === undefined ||
                    activeUser.isActive === filter.isActive)
                    ? activeUser
                    : null;
            return queryResult(matching);
        }),
        replaceMethod(
            User,
            "updateOne",
            (
                filter: Record<string, unknown>,
                update: {
                    $set?: Record<string, unknown>;
                    $inc?: Record<string, number>;
                }
            ) => {
                if (failUserPasswordUpdate && update.$set?.passwordHash) throw new Error("injected user update failure");
                const matches =
                    activeUser &&
                    String(activeUser._id) === String(filter._id) &&
                    activeUser.role === filter.role &&
                    activeUser.isActive === filter.isActive;
                if (matches && activeUser && update.$set) {
                    Object.assign(activeUser, update.$set);
                }
                if (matches && activeUser && update.$inc?.tokenVersion) {
                    activeUser.tokenVersion += update.$inc.tokenVersion;
                }
                return queryResult({
                    matchedCount: matches ? 1 : 0,
                    modifiedCount: matches ? 1 : 0,
                });
            }
        ),
        replaceMethod(
            PasswordReset,
            "findOneAndUpdate",
            (
                filter: Record<string, unknown>,
                update: Record<string, Record<string, unknown>>,
                options?: { upsert?: boolean }
            ) => {
                if (failResetAuthorizationConsume && "resetTokenHash" in filter) return queryResult(null);
                if (
                    "userId" in filter &&
                    (!resetRecord || String(resetRecord.userId) !== String(filter.userId)) &&
                    options?.upsert
                ) {
                    resetRecord = {
                        _id: "reset-record-1",
                        userId: String(filter.userId),
                        attempts: 0,
                        expiresAt: new Date(0),
                    };
                }
                if (!matchesReset(resetRecord, filter)) {
                    return queryResult(null);
                }
                applyResetUpdate(resetRecord, update);
                return queryResult(cloneReset(resetRecord));
            }
        ),
        replaceMethod(
            PasswordReset,
            "findOne",
            (filter: Record<string, unknown>) => {
                const matches =
                    resetRecord &&
                    (filter.userId === undefined ||
                        String(resetRecord.userId) === String(filter.userId)) &&
                    (filter.resetTokenHash === undefined ||
                        resetRecord.resetTokenHash === filter.resetTokenHash) &&
                    (filter.generation === undefined || resetRecord.generation === filter.generation) &&
                    (filter.verifiedAt === undefined ||
                        matchesReset(resetRecord, {
                            verifiedAt: filter.verifiedAt,
                        })) &&
                    (filter.consumedAt === undefined ||
                        matchesReset(resetRecord, {
                            consumedAt: filter.consumedAt,
                        }));
                return queryResult(matches ? cloneReset(resetRecord) : null);
            }
        ),
        replaceMethod(
            PasswordReset,
            "updateOne",
            (
                filter: Record<string, unknown>,
                update: Record<string, Record<string, unknown>>
            ) => {
                if (!matchesReset(resetRecord, filter)) {
                    return queryResult({
                        matchedCount: 0,
                        modifiedCount: 0,
                    });
                }
                applyResetUpdate(resetRecord, update);
                return queryResult({
                    matchedCount: 1,
                    modifiedCount: 1,
                });
            }
        ),
        replaceMethod(
            PasswordReset,
            "deleteOne",
            (filter: Record<string, unknown>) => {
                const matches =
                    resetRecord &&
                    String(resetRecord.userId) === String(filter.userId) &&
                    resetRecord.codeHash === filter.codeHash;
                if (matches) resetRecord = null;
                return queryResult({ deletedCount: matches ? 1 : 0 });
            }
        ),
    ];

    return () => {
        for (const restore of restores.reverse()) restore();
        globalThis.fetch = originalFetch;
        activeUser = null;
        resetRecord = null;
    };
}

async function post(path: string, body: unknown): Promise<HttpResult> {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const serialized = JSON.stringify(body);
    const forwardedFor = `198.51.100.${(requestSequence++ % 200) + 1}`;
    return new Promise((resolve, reject) => {
        const request = httpRequest(
            {
                host: "127.0.0.1",
                port: address.port,
                path: `/api/auth${path}`,
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Content-Length": Buffer.byteLength(serialized),
                    "X-Forwarded-For": forwardedFor,
                },
            },
            (response) => {
                const chunks: Buffer[] = [];
                response.on("data", (chunk: Buffer) => chunks.push(chunk));
                response.on("end", () => {
                    resolve({
                        status: response.statusCode ?? 0,
                        body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
                    });
                });
            }
        );
        request.on("error", reject);
        request.end(serialized);
    });
}

async function waitFor(assertion: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 50 && !assertion(); attempt += 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, 2));
    }
    assert.equal(assertion(), true, "Expected background reset work to finish.");
}

function createCustomer(
    email = "customer@example.test",
    extras: Partial<TestUser> = {}
): TestUser {
    return {
        _id: "customer-1",
        name: "Test Customer",
        email,
        passwordHash: "old-password-hash",
        tokenVersion: 0,
        role: "customer",
        isActive: true,
        ...extras,
    };
}

async function requestAndExtractCode(email: string): Promise<string> {
    let deliveredBody = "";
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (_input, init) => {
        const payload = JSON.parse(String(init?.body)) as { text: string };
        deliveredBody = payload.text;
        return new Response(null, { status: 200 });
    };
    try {
        const response = await post("/forgot-password", { email });
        assert.equal(response.status, 202);
        await processPasswordResetOutboxBatch();
        await waitFor(() => deliveredBody.length > 0);
        const code = /\b(\d{6})\b/.exec(deliveredBody)?.[1];
        assert.ok(code);
        return code;
    } finally {
        globalThis.fetch = originalFetch;
    }
}

test("forgot-password sends a generic response and emails a six-digit code only to the registered address", async () => {
    let deliveredBody = "";
    let deliveredRecipient = "";
    const email = "customer@example.test";
    const restore = installMocks(
        createCustomer(email),
        async (_input, init) => {
            const payload = JSON.parse(String(init?.body)) as {
                to: string[];
                text: string;
            };
            deliveredRecipient = payload.to[0] ?? "";
            deliveredBody = payload.text;
            return new Response(null, { status: 200 });
        }
    );

    try {
        const known = await post("/forgot-password", {
            email: "  CUSTOMER@example.test ",
        });
        assert.equal(known.status, 202);
        await processPasswordResetOutboxBatch();
        await waitFor(() => Boolean(deliveredRecipient && deliveredBody));
        assert.equal(deliveredRecipient, email);
        const code = /\b(\d{6})\b/.exec(deliveredBody)?.[1];
        assert.ok(code);
        assert.doesNotMatch(JSON.stringify(known.body), new RegExp(code));
        assert.match(String(known.body.message), /cannot confirm delivery/i);

        activeUser = null;
        const unknown = await post("/forgot-password", {
            email: "unknown@example.test",
        });
        assert.equal(unknown.status, known.status);
        assert.deepEqual(unknown.body, known.body);

        activeUser = createCustomer("inactive@example.test", {
            isActive: false,
        });
        const inactive = await post("/forgot-password", {
            email: "inactive@example.test",
        });
        assert.deepEqual(inactive.body, known.body);
    } finally {
        restore();
    }
});

test("known and unknown email requests share generic responses and bounded minimum timing", async () => {
    const restore = installMocks(createCustomer("known-timing@example.test"));
    try {
        const startedKnown = Date.now();
        const known = await post("/forgot-password", { email: "known-timing@example.test" });
        const knownElapsed = Date.now() - startedKnown;
        activeUser = null;
        const startedUnknown = Date.now();
        const unknown = await post("/forgot-password", { email: "unknown-timing@example.test" });
        const unknownElapsed = Date.now() - startedUnknown;
        assert.equal(known.status, 202);
        assert.deepEqual(unknown.body, known.body);
        assert.ok(knownElapsed >= 140);
        assert.ok(unknownElapsed >= 140);
    } finally { restore(); }
});

test("reset-code verification failure cases share generic responses and minimum timing", async () => {
    const email = "verification-timing@example.test";
    const restore = installMocks(createCustomer(email));
    try {
        const code = await requestAndExtractCode(email);
        assert.ok(resetRecord?.codeHash);

        const cases: Array<{ label: string; setup: () => void; email: string; code: string }> = [
            { label: "unknown email", setup: () => { activeUser = null; resetRecord = null; }, email: "timing-unknown@example.test", code: "123456" },
            { label: "missing reset record", setup: () => { activeUser = createCustomer("timing-missing@example.test"); resetRecord = null; }, email: "timing-missing@example.test", code: "123456" },
            { label: "incorrect code", setup: () => { activeUser = createCustomer(email); resetRecord = getResetRecord(); }, email, code: code === "000000" ? "000001" : "000000" },
            { label: "expired code", setup: () => { activeUser = createCustomer("timing-expired@example.test"); resetRecord = { ...getResetRecord()!, userId: String(activeUser._id), expiresAt: new Date(0) }; }, email: "timing-expired@example.test", code: "123456" },
            { label: "exhausted attempts", setup: () => { activeUser = createCustomer("timing-exhausted@example.test"); resetRecord = { ...getResetRecord()!, userId: String(activeUser._id), expiresAt: new Date(Date.now() + 60_000), attempts: 5 }; }, email: "timing-exhausted@example.test", code: "123456" },
        ];
        for (const candidate of cases) {
            candidate.setup();
            const startedAt = Date.now();
            const response = await post("/verify-reset-code", { email: candidate.email, code: candidate.code });
            const elapsed = Date.now() - startedAt;
            assert.equal(response.status, 400, candidate.label);
            assert.deepEqual(response.body, { success: false, message: "The reset code is invalid or expired." }, candidate.label);
            assert.ok(elapsed >= 140, `${candidate.label} took ${elapsed}ms; expected the 150ms minimum within timer tolerance`);
        }
    } finally {
        restore();
    }
});

test("email delivery failure leaves an encrypted durable job for bounded retry", async () => {
    const restore = installMocks(
        createCustomer("delivery-failure@example.test"),
        async () => new Response(null, { status: 503 })
    );
    const errorLogs: unknown[][] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => errorLogs.push(args);

    try {
        const response = await post("/forgot-password", {
            email: "delivery-failure@example.test",
        });
        assert.equal(response.status, 202);
        await processPasswordResetOutboxBatch();
        assert.match(String(response.body.message), /cannot confirm delivery/i);
        assert.ok(resetRecord);
        assert.equal([...outboxJobs.values()][0]?.status, "pending");
        assert.equal([...outboxJobs.values()][0]?.attempts, 1);
    } finally {
        console.error = originalError;
        restore();
    }
});

test("forgot-password persists a job and responds without waiting for email delivery", async () => {
    const email = "slow-provider@example.test";
    let providerStarted = false;
    let startProvider: (() => void) | undefined;
    let releaseProvider: ((response: Response) => void) | undefined;
    const providerStartedPromise = new Promise<void>((resolve) => {
        startProvider = resolve;
    });
    const restore = installMocks(
        createCustomer(email),
        async () => {
            providerStarted = true;
            startProvider?.();
            return new Promise<Response>((resolve) => {
                releaseProvider = resolve;
            });
        }
    );

    try {
        const response = await post("/forgot-password", { email });
        assert.equal(response.status, 202);
        assert.equal(providerStarted, false);
        const delivery = processPasswordResetOutboxBatch();
        await providerStartedPromise;
        assert.equal(providerStarted, true);
        releaseProvider?.(new Response(null, { status: 200 }));
        await delivery;
    } finally {
        releaseProvider?.(new Response(null, { status: 200 }));
        restore();
    }
});

test("incorrect reset codes are limited and expired codes cannot be verified", async () => {
    const email = "attempts@example.test";
    const restore = installMocks(createCustomer(email));
    try {
        const validCode = await requestAndExtractCode(email);
        const wrongCode = validCode === "000000" ? "000001" : "000000";
        for (let attempt = 0; attempt < 5; attempt += 1) {
            const response = await post("/verify-reset-code", {
                email,
                code: wrongCode,
            });
            assert.equal(response.status, 400);
        }
        assert.equal(resetRecord?.attempts, 5);
        assert.equal(
            (await post("/verify-reset-code", { email, code: wrongCode })).status,
            429
        );

        const expiredEmail = "expired@example.test";
        activeUser = createCustomer(expiredEmail);
        resetRecord = null;
        await post("/forgot-password", { email: expiredEmail });
        const expiredRecord = getResetRecord();
        assert.ok(expiredRecord);
        expiredRecord.expiresAt = new Date(0);
        const expired = await post("/verify-reset-code", {
            email: expiredEmail,
            code: "123456",
        });
        assert.equal(expired.status, 400);
    } finally {
        restore();
    }
});

test("concurrent code verification and reset requests can each succeed only once", async () => {
    const email = "concurrent-reset@example.test";
    const customer = createCustomer(email);
    const restore = installMocks(customer);
    try {
        const code = await requestAndExtractCode(email);
        const verifications = await Promise.all([
            post("/verify-reset-code", { email, code }),
            post("/verify-reset-code", { email, code }),
        ]);
        assert.deepEqual(
            verifications.map((response) => response.status).sort(),
            [200, 400]
        );
        const verified = verifications.find((response) => response.status === 200);
        assert.ok(verified);

        const passwords = [
            "first-concurrent-password",
            "second-concurrent-password",
        ];
        const resets = await Promise.all(
            passwords.map((password) =>
                post("/reset-password", {
                    resetToken: verified.body.resetToken,
                    password,
                })
            )
        );
        assert.deepEqual(
            resets.map((response) => response.status).sort(),
            [200, 400]
        );
        const successfulIndex = resets.findIndex(
            (response) => response.status === 200
        );
        assert.equal(
            await comparePassword(
                passwords[successfulIndex],
                customer.passwordHash
            ),
            true
        );
        assert.equal(
            await comparePassword(
                passwords[1 - successfulIndex],
                customer.passwordHash
            ),
            false
        );
    } finally {
        restore();
    }
});

test("concurrent resend requests keep one active generation and one outbox job", async () => {
    const email = "concurrent-resend@example.test";
    const restore = installMocks(createCustomer(email));
    try {
        const responses = await Promise.all([
            post("/forgot-password", { email }),
            post("/forgot-password", { email }),
        ]);
        assert.deepEqual(responses.map(({ status }) => status), [202, 202]);
        assert.equal(resetRecord?.generation, 1);
        assert.equal(outboxJobs.size, 1);
    } finally { restore(); }
});

test("password update failure rolls back reset authorization consumption", async () => {
    const email = "transaction-rollback@example.test";
    const customer = createCustomer(email);
    const restore = installMocks(customer);
    try {
        const code = await requestAndExtractCode(email);
        const verified = await post("/verify-reset-code", { email, code });
        assert.equal(verified.status, 200);
        const tokenHash = resetRecord?.resetTokenHash;
        failUserPasswordUpdate = true;
        const result = await post("/reset-password", { resetToken: verified.body.resetToken, password: "rollback-password" });
        assert.equal(result.status, 503);
        assert.equal(resetRecord?.consumedAt, undefined);
        assert.equal(resetRecord?.resetTokenHash, tokenHash);
        assert.equal(customer.tokenVersion, 0);
    } finally { restore(); }
});

test("authorization consumption failure leaves the customer's password unchanged", async () => {
    const email = "consume-failure@example.test";
    const customer = createCustomer(email);
    const oldHash = customer.passwordHash;
    const restore = installMocks(customer);
    try {
        const code = await requestAndExtractCode(email);
        const verified = await post("/verify-reset-code", { email, code });
        assert.equal(verified.status, 200);
        failResetAuthorizationConsume = true;
        const result = await post("/reset-password", { resetToken: verified.body.resetToken, password: "unchanged-password" });
        assert.equal(result.status, 400);
        assert.equal(customer.passwordHash, oldHash);
        assert.equal(customer.tokenVersion, 0);
    } finally { restore(); }
});

test("verified authorization is single-use and password reset preserves Google account data", async () => {
    const email = "google-only@example.test";
    const googleOnlyCustomer = createCustomer(email, {
        googleId: "google-subject-private",
    });
    const restore = installMocks(googleOnlyCustomer);
    try {
        const code = await requestAndExtractCode(email);
        const verified = await post("/verify-reset-code", {
            email,
            code,
        });
        assert.equal(verified.status, 200);
        const resetToken = verified.body.resetToken;
        assert.equal(typeof resetToken, "string");

        const invalidatedCode = await post("/verify-reset-code", {
            email,
            code,
        });
        assert.equal(invalidatedCode.status, 400);

        const oldPasswordHash = googleOnlyCustomer.passwordHash;
        const reset = await post("/reset-password", {
            resetToken,
            password: "new-customer-password",
        });
        assert.equal(reset.status, 200);
        assert.notEqual(googleOnlyCustomer.passwordHash, oldPasswordHash);
        assert.equal(
            await comparePassword(
                "new-customer-password",
                googleOnlyCustomer.passwordHash
            ),
            true
        );
        assert.equal(googleOnlyCustomer.googleId, "google-subject-private");
        assert.equal(googleOnlyCustomer.tokenVersion, 1);
        assert.equal(googleOnlyCustomer.email, email);
        assert.equal(googleOnlyCustomer.name, "Test Customer");
        assert.equal(googleOnlyCustomer.role, "customer");

        const reused = await post("/reset-password", {
            resetToken,
            password: "another-customer-password",
        });
        assert.equal(reused.status, 400);

        const login = await post("/login", {
            email,
            password: "new-customer-password",
        });
        assert.equal(login.status, 200);
        assert.equal(login.body.success, true);
    } finally {
        restore();
    }
});

test("expired reset authorizations are rejected", async () => {
    const email = "reset-expiry@example.test";
    const restore = installMocks(createCustomer(email));
    try {
        const code = await requestAndExtractCode(email);
        const verified = await post("/verify-reset-code", {
            email,
            code,
        });
        assert.equal(verified.status, 200);
        assert.ok(resetRecord);
        resetRecord.expiresAt = new Date(0);

        const response = await post("/reset-password", {
            resetToken: verified.body.resetToken,
            password: "new-customer-password",
        });
        assert.equal(response.status, 400);
    } finally {
        restore();
    }
});

test("forgot-password requests are rate limited by normalized email", async () => {
    const email = "limited@example.test";
    const restore = installMocks(createCustomer(email));
    try {
        const first = await post("/forgot-password", { email });
        const second = await post("/forgot-password", { email });
        const third = await post("/forgot-password", { email });
        const fourth = await post("/forgot-password", { email });
        assert.equal(first.status, 202);
        assert.equal(second.status, 202);
        assert.equal(third.status, 202);
        assert.equal(fourth.status, 429);
    } finally {
        restore();
    }
});

test("reset endpoints reject unexpected payload fields", async () => {
    const restore = installMocks(createCustomer());
    try {
        assert.equal(
            (await post("/forgot-password", {
                email: "customer@example.test",
                code: "123456",
            })).status,
            400
        );
        assert.equal(
            (await post("/verify-reset-code", {
                email: "customer@example.test",
                code: "123456",
                userId: "another-customer",
            })).status,
            400
        );
        assert.equal(
            (await post("/reset-password", {
                resetToken: "a".repeat(43),
                password: "new-customer-password",
                email: "another@example.test",
            })).status,
            400
        );
    } finally {
        restore();
    }
});

after(async () => {
    await new Promise<void>((resolve, reject) => {
        (server as Server).close((error) => {
            if (error) reject(error);
            else resolve();
        });
    });

    for (const [name, value] of Object.entries(originalEnvironment)) {
        if (value === undefined) {
            delete process.env[name];
        } else {
            process.env[name] = value;
        }
    }
});
