import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import express from "express";
import mongoose from "mongoose";
import { after, test } from "node:test";
import { Server as SocketServer } from "socket.io";
import { io as connectSocket, type Socket } from "socket.io-client";

const TEST_URI = "mongodb://127.0.0.1:27018/printnai_security_test";
const enabled = process.env.SECURITY_TEST_ENABLED === "true" &&
    process.env.NODE_ENV === "test" && process.env.MONGODB_URI === TEST_URI;

let router: typeof import("../routes/auth.js").default | undefined;
let User: typeof import("../models/User.js").User | undefined;
let PasswordReset: typeof import("../models/PasswordReset.js").PasswordReset | undefined;
let PasswordResetOutbox: typeof import("../models/PasswordResetOutbox.js").PasswordResetOutbox | undefined;
let completeReset: typeof import("./completePasswordReset.js").completePasswordResetTransaction | undefined;
let hashPassword: typeof import("../auth.js").hashPassword | undefined;
let comparePassword: typeof import("../auth.js").comparePassword | undefined;
let createToken: typeof import("../auth.js").createToken | undefined;
let resolveToken: typeof import("../middleware/auth.js").resolveAuthenticatedToken | undefined;
let startSocketRevocation: typeof import("./socketSessionRevocation.js").startTokenVersionRevocation | undefined;
let socketUserRoom: typeof import("./socketSessionRevocation.js").socketUserRoom | undefined;
let joinCustomerOrderRoom: typeof import("../utils/socketAuthorization.js").joinCustomerOrderRoom | undefined;
let emailCounter = 0;
let ipCounter = 0;
const fixtureUserIds: mongoose.Types.ObjectId[] = [];
let httpServer: ReturnType<typeof app.listen> | undefined;
const app = express();

if (enabled) {
    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    process.env.PASSWORD_RESET_CODE_PEPPER = randomBytes(32).toString("base64url");
    process.env.PASSWORD_RESET_FROM_EMAIL = "PrintNAI <no-reply@example.test>";
    process.env.RESEND_API_KEY = "isolated-transaction-test-key";
    await mongoose.connect(TEST_URI, { autoIndex: false, serverSelectionTimeoutMS: 5000 });
    const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
    assert.equal(mongoose.connection.db!.databaseName, "printnai_security_test");
    assert.equal(hello.setName, "rs0");
    [
        { default: router },
        { User },
        { PasswordReset },
        { PasswordResetOutbox },
        { completePasswordResetTransaction: completeReset },
        { hashPassword, comparePassword, createToken },
        { resolveAuthenticatedToken: resolveToken },
        { startTokenVersionRevocation: startSocketRevocation, socketUserRoom },
        { joinCustomerOrderRoom },
    ] = await Promise.all([
        import("../routes/auth.js"),
        import("../models/User.js"),
        import("../models/PasswordReset.js"),
        import("../models/PasswordResetOutbox.js"),
        import("./completePasswordReset.js"),
        import("../auth.js"),
        import("../middleware/auth.js"),
        import("./socketSessionRevocation.js"),
        import("../utils/socketAuthorization.js"),
    ]);
    app.set("trust proxy", true);
    app.use(express.json());
    app.use("/api/auth", router!);
    httpServer = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
        httpServer!.once("listening", resolve);
        httpServer!.once("error", reject);
    });
}

function replaceMethod(target: object, name: string, value: unknown): () => void {
    const original = Object.getOwnPropertyDescriptor(target, name);
    Object.defineProperty(target, name, { configurable: true, writable: true, value });
    return () => original ? Object.defineProperty(target, name, original) : Reflect.deleteProperty(target, name);
}

async function post(path: string, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
    const address = httpServer?.address();
    assert.ok(address && typeof address !== "string");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/auth${path}`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": `198.51.100.${(ipCounter++ % 200) + 1}`,
        },
        body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
}

async function createCustomer(label: string, initialPassword = "initial-password-123"): Promise<{ user: InstanceType<NonNullable<typeof User>>; email: string }> {
    assert.ok(User && hashPassword);
    const email = `reset-${label}-${randomUUID()}@example.test`;
    const user = await User.create({
        name: "Reset Integration Customer",
        email,
        passwordHash: await hashPassword(initialPassword),
        role: "customer",
        isActive: true,
        tokenVersion: 0,
    });
    fixtureUserIds.push(user._id);
    return { user, email };
}

async function createVerifiedAuthorization(userId: mongoose.Types.ObjectId): Promise<string> {
    assert.ok(PasswordReset);
    const rawToken = randomBytes(32).toString("base64url");
    const tokenHash = (await import("./passwordReset.js")).hashPasswordResetToken(rawToken);
    await PasswordReset.create({
        userId,
        generation: 1,
        attempts: 0,
        expiresAt: new Date(Date.now() + 5 * 60_000),
        verifiedAt: new Date(),
        resetTokenHash: tokenHash,
    });
    return rawToken;
}

test("real MongoDB replica-set transaction scenarios", { skip: !enabled }, async (t) => {
    assert.ok(User && PasswordReset && PasswordResetOutbox && completeReset && hashPassword && comparePassword && createToken && resolveToken);

    await t.test("reset issuance commits the reset record and outbox job atomically", async () => {
        const { user, email } = await createCustomer("issuance");
        const response = await post("/forgot-password", { email });
        assert.equal(response.status, 202);
        const reset = await PasswordReset!.findOne({ userId: user._id }).select("+codeHash +codeSalt");
        const job = await PasswordResetOutbox!.findOne({ userId: user._id }).select("+encryptedCode");
        assert.ok(reset?.codeHash);
        assert.ok(job?.encryptedCode.startsWith("v1."));
        assert.equal(job.status, "pending");
        assert.equal(job.generation, reset.generation);
    });

    await t.test("failed outbox insertion rolls back reset issuance", async () => {
        const { user, email } = await createCustomer("issuance-rollback");
        let injectedFailureObserved = false;
        const restore = replaceMethod(PasswordResetOutbox!, "create", async () => {
            injectedFailureObserved = true;
            throw new Error("inject outbox insert failure");
        });
        try {
            const response = await post("/forgot-password", { email });
            assert.equal(response.status, 503);
            assert.equal(injectedFailureObserved, true);
            assert.equal(await PasswordReset!.countDocuments({ userId: user._id }), 0);
            assert.equal(await PasswordResetOutbox!.countDocuments({ userId: user._id }), 0);
        } finally { restore(); }
    });

    await t.test("successful completion atomically changes the password and increments tokenVersion", async () => {
        const { user } = await createCustomer("success");
        const rawToken = await createVerifiedAuthorization(user._id);
        const oldJwt = createToken!(user._id.toString(), "customer", 0);
        const response = await post("/reset-password", { resetToken: rawToken, password: "replacement-password-456" });
        assert.equal(response.status, 200);
        const updated = await User!.findById(user._id).select("passwordHash tokenVersion");
        assert.equal(updated?.tokenVersion, 1);
        assert.equal(await comparePassword!("replacement-password-456", updated!.passwordHash), true);
        assert.equal(await resolveToken!(oldJwt), null);
        assert.equal(await PasswordReset!.countDocuments({ userId: user._id, consumedAt: { $ne: null } }), 1);
    });

    await t.test("failed customer update rolls back authorization consumption and leaves no partial password state", async () => {
        const { user } = await createCustomer("completion-rollback");
        const originalHash = user.passwordHash;
        const rawToken = await createVerifiedAuthorization(user._id);
        const injectedFailure = new Error("inject customer update failure");
        let injectedFailureObserved = false;
        const restore = replaceMethod(User!, "updateOne", () => ({
            maxTimeMS: async () => {
                injectedFailureObserved = true;
                throw injectedFailure;
            },
        }));
        try {
            const response = await post("/reset-password", { resetToken: rawToken, password: "must-not-commit-789" });
            assert.equal(response.status, 503);
            assert.equal(injectedFailureObserved, true);
            const currentUser = await User!.findById(user._id).select("passwordHash tokenVersion");
            const authorization = await PasswordReset!.findOne({ userId: user._id }).select("+resetTokenHash");
            assert.equal(currentUser?.passwordHash, originalHash);
            assert.equal(currentUser?.tokenVersion, 0);
            assert.equal(authorization?.consumedAt, undefined);
            assert.ok(authorization?.resetTokenHash);
        } finally { restore(); }
    });

    await t.test("authorization consumption failure leaves password and tokenVersion unchanged", async () => {
        const { user } = await createCustomer("consume-failure");
        const originalHash = user.passwordHash;
        const rawToken = await createVerifiedAuthorization(user._id);
        const restore = replaceMethod(PasswordReset!, "findOneAndUpdate", () => ({ maxTimeMS: async () => null }));
        try {
            const response = await post("/reset-password", { resetToken: rawToken, password: "must-not-write-321" });
            assert.equal(response.status, 400);
            const currentUser = await User!.findById(user._id).select("passwordHash tokenVersion");
            assert.equal(currentUser?.passwordHash, originalHash);
            assert.equal(currentUser?.tokenVersion, 0);
            assert.equal(await PasswordReset!.countDocuments({ userId: user._id, consumedAt: { $ne: null } }), 0);
        } finally { restore(); }
    });

    await t.test("concurrent completion transactions allow exactly one use", async () => {
        const { user } = await createCustomer("concurrent");
        const rawToken = await createVerifiedAuthorization(user._id);
        const tokenHash = (await import("./passwordReset.js")).hashPasswordResetToken(rawToken);
        const reset = await PasswordReset!.findOne({ userId: user._id });
        assert.ok(reset);
        const candidates = await Promise.all([hashPassword!("concurrent-password-alpha"), hashPassword!("concurrent-password-bravo")]);
        const outcomes = await Promise.all(candidates.map((hash) => completeReset!(
            reset._id,
            tokenHash,
            hash
        )));
        assert.deepEqual(outcomes.sort(), [false, true]);
        const currentUser = await User!.findById(user._id).select("passwordHash tokenVersion");
        assert.equal(currentUser?.tokenVersion, 1);
        assert.equal(candidates.filter((hash) => hash === currentUser?.passwordHash).length, 1);
        assert.equal(await PasswordReset!.countDocuments({ userId: user._id, consumedAt: { $ne: null } }), 1);
    });

    await t.test("committed reset revokes sockets on two backend instances; rollback does not", { timeout: 30_000 }, async () => {
        assert.ok(User);
        const { user } = await createCustomer("socket-revocation");
        const rawToken = await createVerifiedAuthorization(user._id);
        const jwt = createToken!(user._id.toString(), "customer", 0);
        assert.deepEqual(await resolveToken!(jwt), { userId: user._id.toString(), role: "customer" });

        const instances: Array<{
            io: SocketServer;
            client: Socket;
            url: string;
            stopWatching: () => Promise<void>;
        }> = [];
        const closeInstances = async () => {
            for (const instance of instances) {
                instance.client.disconnect();
                await instance.stopWatching();
                await new Promise<void>((resolve) => instance.io.close(() => resolve()));
            }
        };
        try {
            for (let index = 0; index < 2; index += 1) {
                const server = createServer();
                const io = new SocketServer(server);
                io.use(async (socket, next) => {
                    const token = socket.handshake.auth?.token;
                    const identity = typeof token === "string" ? await resolveToken!(token) : null;
                    if (!identity) return next(new Error("Invalid or expired token"));
                    socket.data.userId = identity.userId;
                    socket.data.role = identity.role;
                    next();
                });
                io.on("connection", (socket) => {
                    const userId = String(socket.data.userId);
                    void socket.join(socketUserRoom!(userId));
                });
                const stopWatching = startSocketRevocation!(io);
                instances.push({ io, client: undefined as unknown as Socket, url: "", stopWatching });
                await new Promise<void>((resolve, reject) => {
                    server.once("error", reject);
                    server.listen(0, "127.0.0.1", resolve);
                });
                const address = server.address();
                assert.ok(address && typeof address !== "string");
                const url = `http://127.0.0.1:${address.port}`;
                instances[instances.length - 1]!.url = url;
                const client = connectSocket(url, {
                    auth: { token: jwt },
                    transports: ["websocket"],
                    reconnection: false,
                });
                instances[instances.length - 1]!.client = client;
                await new Promise<void>((resolve, reject) => {
                    client.once("connect", resolve);
                    client.once("connect_error", reject);
                });
            }

            const disconnected = instances.map((instance) => new Promise<string>((resolve) => {
                instance.client.once("disconnect", (reason) => resolve(reason));
            }));
            const injectedFailure = new Error("inject socket-session rollback");
            const restore = replaceMethod(User!, "updateOne", () => ({ maxTimeMS: async () => { throw injectedFailure; } }));
            try {
                const failed = await post("/reset-password", { resetToken: rawToken, password: "must-not-revoke-555" });
                assert.equal(failed.status, 503);
            } finally {
                restore();
            }
            await new Promise((resolve) => setTimeout(resolve, 250));
            assert.ok(instances.every((instance) => instance.client.connected), "rolled-back reset disconnected an existing socket");
            assert.deepEqual(await resolveToken!(jwt), { userId: user._id.toString(), role: "customer" });

            const success = await post("/reset-password", { resetToken: rawToken, password: "successful-revoke-555" });
            assert.equal(success.status, 200);
            const disconnectReasons = await Promise.all(disconnected);
            assert.equal(disconnectReasons.length, 2);
            assert.ok(disconnectReasons.every((reason) => reason === "io server disconnect"));
            assert.equal(await resolveToken!(jwt), null, "old JWT was accepted after tokenVersion changed");

            const staleConnection = connectSocket(instances[0]!.url, {
                auth: { token: jwt },
                transports: ["websocket"],
                reconnection: false,
            });
            const staleConnectionError = await new Promise<Error>((resolve) => {
                staleConnection.once("connect_error", resolve);
            });
            assert.match(staleConnectionError.message, /Invalid or expired token/);
            staleConnection.disconnect();

            const staleJoin = await joinCustomerOrderRoom!(jwt, new mongoose.Types.ObjectId().toString(), async () => undefined, resolveToken!);
            assert.deepEqual(staleJoin, { authorized: false, reason: "authentication" });
        } finally {
            await closeInstances();
        }
    });
});

after(async () => {
    if (enabled && fixtureUserIds.length && User && PasswordReset && PasswordResetOutbox) {
        await PasswordResetOutbox.deleteMany({ userId: { $in: fixtureUserIds } });
        await PasswordReset.deleteMany({ userId: { $in: fixtureUserIds } });
        await User.deleteMany({ _id: { $in: fixtureUserIds } });
    }
    if (httpServer) await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
});
