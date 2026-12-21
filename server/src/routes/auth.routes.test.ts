import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import type { NextFunction, RequestHandler, Response } from "express";
import mongoose from "mongoose";

const originalEnvironment = {
    ADMIN_EMAIL: process.env.ADMIN_EMAIL,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    JWT_SECRET: process.env.JWT_SECRET,
    NODE_ENV: process.env.NODE_ENV,
    SECURITY_TEST_ENABLED: process.env.SECURITY_TEST_ENABLED,
};

process.env.JWT_SECRET = randomBytes(32).toString("base64url");
process.env.NODE_ENV = "development";
delete process.env.SECURITY_TEST_ENABLED;

const [
    { default: router },
    { Shop },
    { User },
    { AdminActivityLog },
    { OAuth2Client },
    { hashPassword },
    { comparePassword },
    { verifyJwt },
] = await Promise.all([
    import("./auth.js"),
    import("../models/Shop.js"),
    import("../models/User.js"),
    import("../models/AdminActivityLog.js"),
    import("google-auth-library"),
    import("../auth.js"),
    import("../auth.js"),
    import("../auth.js"),
]);

after(() => {
    for (const [name, value] of Object.entries(originalEnvironment)) {
        if (value === undefined) {
            delete process.env[name];
        } else {
            process.env[name] = value;
        }
    }
});

type RegisteredRoute = {
    path: string;
    stack: Array<{ handle: RequestHandler }>;
};

type RouterStack = {
    stack: Array<{ route?: RegisteredRoute }>;
};

function getHandler(path: string): RequestHandler {
    const stack = (router as unknown as RouterStack).stack;
    const route = stack.find((layer) => layer.route?.path === path)?.route;
    assert.ok(route, `Expected route ${path} to be registered`);

    const handler = route.stack.at(-1)?.handle;
    assert.ok(handler, `Expected route ${path} to have a handler`);
    return handler;
}

class MockResponse {
    statusCode = 200;
    body: unknown;
    headers: Record<string, string> = {};

    status(statusCode: number): this {
        this.statusCode = statusCode;
        return this;
    }

    set(name: string, value: string): this {
        this.headers[name] = value;
        return this;
    }

    json(body: unknown): this {
        this.body = body;
        return this;
    }
}

function getRouteHandlerAt(path: string, index: number): RequestHandler {
    const stack = (router as unknown as RouterStack).stack;
    const route = stack.find((layer) => layer.route?.path === path)?.route;
    assert.ok(route, `Expected route ${path} to be registered`);
    const handler = route.stack[index]?.handle;
    assert.ok(handler, `Expected handler ${index} for ${path}`);
    return handler;
}

async function callRouteHandler(
    path: string,
    request: Record<string, unknown>
): Promise<MockResponse> {
    const response = new MockResponse();
    await Promise.resolve(
        getHandler(path)(
            request as never,
            response as unknown as Response,
            (() => undefined) as NextFunction
        )
    );
    return response;
}

type MockQuery = Promise<unknown> & {
    maxTimeMS(milliseconds: number): MockQuery;
    select(fields: string): MockQuery;
};

function queryResult(result: unknown, deadlines: number[]): MockQuery {
    const query = Promise.resolve(result) as MockQuery;
    query.maxTimeMS = (milliseconds) => {
        deadlines.push(milliseconds);
        return query;
    };
    query.select = () => query;
    return query;
}

function queryFailure(error: unknown, deadlines: number[]): MockQuery {
    const query = Promise.reject(error) as MockQuery;
    query.maxTimeMS = (milliseconds) => {
        deadlines.push(milliseconds);
        return query;
    };
    query.select = () => query;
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

test("registration and login lookups use a 5000 ms query deadline", async () => {
    const deadlines: number[] = [];
    let lookupCount = 0;
    const restoreFindOne = replaceMethod(User, "findOne", () => {
        const existingUser = lookupCount++ === 0 ? { _id: "existing-user" } : null;
        return queryResult(existingUser, deadlines);
    });

    try {
        const registration = await callRouteHandler("/register-shop", {
            body: {
                ownerName: "Owner",
                email: "owner@example.com",
                phone: "1234567890",
                password: "password-123",
                shopName: "Shop",
                address: "Address",
            },
        });
        const login = await callRouteHandler("/login", {
            body: { email: "owner@example.com", password: "password-123" },
        });

        assert.equal(registration.statusCode, 409);
        assert.equal(login.statusCode, 401);
        assert.deepEqual(deadlines, [5000, 5000]);
    } finally {
        restoreFindOne();
    }
});

test("shop registration success keeps its existing response", async () => {
    const user = {
        _id: { toString: () => "owner-1" },
        name: "Owner",
        email: "owner@example.com",
        phone: "1234567890",
        role: "shop_owner",
    };
    const shop = {
        _id: "shop-1",
        name: "Shop",
        address: "Address",
        approvalStatus: "pending",
    };
    const restoreFindOne = replaceMethod(User, "findOne", () =>
        queryResult(null, [])
    );
    const restoreUserCreate = replaceMethod(
        User,
        "create",
        async () => user
    );
    const restoreShopCreate = replaceMethod(
        Shop,
        "create",
        async () => shop
    );

    try {
        const response = await callRouteHandler("/register-shop", {
            body: {
                ownerName: "Owner",
                email: "owner@example.com",
                phone: "1234567890",
                password: "password-123",
                shopName: "Shop",
                address: "Address",
            },
        });

        assert.equal(response.statusCode, 201);
        assert.deepEqual(response.body, {
            success: true,
            message:
                "Registration successful. Your shop is waiting for admin approval.",
            user: {
                id: user._id,
                name: "Owner",
                email: "owner@example.com",
                phone: "1234567890",
                role: "shop_owner",
            },
            shop: {
                id: "shop-1",
                name: "Shop",
                address: "Address",
                approvalStatus: "pending",
            },
        });
    } finally {
        restoreShopCreate();
        restoreUserCreate();
        restoreFindOne();
    }
});

test("registration cleanup uses a 5000 ms deadline and preserves registration failure", async () => {
    const registrationError = new Error("shop creation failed");
    const cleanupTimeout = Object.assign(
        new Error("private MongoDB timeout details"),
        { codeName: "MaxTimeMSExpired" }
    );
    const cleanupDeadlines: number[] = [];
    const errorLogs: unknown[][] = [];
    const user = {
        _id: { toString: () => "owner-1" },
        name: "Owner",
        email: "owner@example.com",
        phone: "1234567890",
        role: "shop_owner",
    };
    const restoreFindOne = replaceMethod(User, "findOne", () =>
        queryResult(null, [])
    );
    const restoreUserCreate = replaceMethod(
        User,
        "create",
        async () => user
    );
    const restoreShopCreate = replaceMethod(
        Shop,
        "create",
        async () => {
            throw registrationError;
        }
    );
    const restoreFindByIdAndDelete = replaceMethod(
        User,
        "findByIdAndDelete",
        () => queryFailure(cleanupTimeout, cleanupDeadlines)
    );
    const restoreConsoleError = replaceMethod(
        console,
        "error",
        (...args: unknown[]) => {
            errorLogs.push(args);
        }
    );

    try {
        const response = await callRouteHandler("/register-shop", {
            body: {
                ownerName: "Owner",
                email: "owner@example.com",
                phone: "1234567890",
                password: "password-123",
                shopName: "Shop",
                address: "Address",
            },
        });

        assert.deepEqual(cleanupDeadlines, [5000]);
        assert.equal(response.statusCode, 500);
        assert.deepEqual(response.body, {
            success: false,
            message: "Shop registration failed. Please try again.",
        });
        assert.deepEqual(errorLogs, [
            ["Shop registration error:", registrationError],
            [
                "Could not clean up incomplete shop registration:",
                cleanupTimeout,
            ],
        ]);
    } finally {
        restoreConsoleError();
        restoreFindByIdAndDelete();
        restoreShopCreate();
        restoreUserCreate();
        restoreFindOne();
    }
});

test("shop-owner login lookup uses a 5000 ms deadline for both database reads", async () => {
    const deadlines: number[] = [];
    const passwordHash = await hashPassword("password-123");
    const restoreUserFindOne = replaceMethod(User, "findOne", () =>
        queryResult(
            {
                _id: { toString: () => "owner-1" },
                role: "shop_owner",
                isActive: true,
                passwordHash,
            },
            deadlines
        )
    );
    const restoreShopFindOne = replaceMethod(Shop, "findOne", () =>
        queryResult({ approvalStatus: "pending" }, deadlines)
    );

    try {
        const response = await callRouteHandler("/login", {
            body: { email: "owner@example.com", password: "password-123" },
        });

        assert.equal(response.statusCode, 403);
        assert.deepEqual(deadlines, [5000, 5000]);
    } finally {
        restoreShopFindOne();
        restoreUserFindOne();
    }
});

test("owner verification and current-user lookups use a 5000 ms query deadline", async () => {
    const deadlines: number[] = [];
    const restoreFindById = replaceMethod(User, "findById", () =>
        queryResult(null, deadlines)
    );

    try {
        const ownerVerification = await callRouteHandler("/verify-owner", {
            body: { password: "password-123" },
            user: { userId: "owner-1", role: "shop_owner" },
        });
        const currentUser = await callRouteHandler("/me", {
            user: { userId: "owner-1", role: "shop_owner" },
        });

        assert.equal(ownerVerification.statusCode, 403);
        assert.equal(currentUser.statusCode, 404);
        assert.deepEqual(deadlines, [5000, 5000]);
    } finally {
        restoreFindById();
    }
});

test("Google admin lookup uses a 5000 ms query deadline", async () => {
    const originalAdminEmail = process.env.ADMIN_EMAIL;
    const originalGoogleClientId = process.env.GOOGLE_CLIENT_ID;
    process.env.ADMIN_EMAIL = "admin@example.com";
    process.env.GOOGLE_CLIENT_ID = "test-client-id";
    const deadlines: number[] = [];
    const adminId = new mongoose.Types.ObjectId();
    const restoreVerifyIdToken = replaceMethod(
        OAuth2Client.prototype,
        "verifyIdToken",
        async () => ({
            getPayload: () => ({
                email: "admin@example.com",
                email_verified: true,
            }),
        })
    );
    const restoreUserFindOne = replaceMethod(User, "findOne", () =>
        queryResult(
            {
                _id: adminId,
                email: "admin@example.com",
                role: "admin",
                isActive: true,
                name: "Admin",
            },
            deadlines
        )
    );
    const restoreActivitySave = replaceMethod(
        AdminActivityLog.prototype,
        "save",
        async () => undefined
    );

    try {
        const response = await callRouteHandler("/google", {
            body: { credential: "test-credential" },
        });

        assert.equal(response.statusCode, 200);
        assert.deepEqual(deadlines, [5000]);
    } finally {
        restoreActivitySave();
        restoreUserFindOne();
        restoreVerifyIdToken();
        if (originalAdminEmail === undefined) {
            delete process.env.ADMIN_EMAIL;
        } else {
            process.env.ADMIN_EMAIL = originalAdminEmail;
        }
        if (originalGoogleClientId === undefined) {
            delete process.env.GOOGLE_CLIENT_ID;
        } else {
            process.env.GOOGLE_CLIENT_ID = originalGoogleClientId;
        }
    }
});

test("customer Google sign-in does not auto-link an existing password account", async () => {
    const originalGoogleClientId = process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_ID = "customer-google-client-id";
    const deadlines: number[] = [];
    const existingUser = {
        _id: new mongoose.Types.ObjectId(),
        name: "Customer",
        email: "customer@example.com",
        passwordHash: "existing-password-hash",
        role: "customer",
        isActive: true,
    };
    const filters: Record<string, unknown>[] = [];
    const restoreVerifyIdToken = replaceMethod(
        OAuth2Client.prototype,
        "verifyIdToken",
        async (options: { audience: string }) => {
            assert.equal(options.audience, "customer-google-client-id");
            return {
                getPayload: () => ({
                    sub: "google-sub-123",
                    email: " CUSTOMER@example.com ",
                    email_verified: true,
                    name: "Google Customer",
                }),
            };
        }
    );
    const restoreFindOne = replaceMethod(
        User,
        "findOne",
        (filter: Record<string, unknown>) => {
            filters.push(filter);
            return queryResult(
                "googleId" in filter ? null : existingUser,
                deadlines
            );
        }
    );
    const restoreCreate = replaceMethod(User, "create", async () => {
        assert.fail("An existing password account must not be duplicated");
    });

    try {
        const response = await callRouteHandler("/google/customer", {
            body: { credential: "signed-google-id-token" },
        });

        assert.equal(response.statusCode, 409);
        assert.deepEqual(filters, [
            { googleId: "google-sub-123" },
            { email: "customer@example.com" },
        ]);
        assert.deepEqual(deadlines, [5000, 5000]);
    } finally {
        restoreCreate();
        restoreFindOne();
        restoreVerifyIdToken();
        if (originalGoogleClientId === undefined) {
            delete process.env.GOOGLE_CLIENT_ID;
        } else {
            process.env.GOOGLE_CLIENT_ID = originalGoogleClientId;
        }
    }
});

test("customer Google sign-in rejects unverified Google email before account lookup", async () => {
    const originalGoogleClientId = process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_ID = "customer-google-client-id";
    const restoreVerifyIdToken = replaceMethod(
        OAuth2Client.prototype,
        "verifyIdToken",
        async () => ({
            getPayload: () => ({
                sub: "google-sub-123",
                email: "customer@example.com",
                email_verified: false,
            }),
        })
    );
    const restoreFindOne = replaceMethod(User, "findOne", () => {
        assert.fail("Unverified Google email must not be used for account lookup");
    });

    try {
        const response = await callRouteHandler("/google/customer", {
            body: { credential: "signed-google-id-token" },
        });

        assert.equal(response.statusCode, 401);
    } finally {
        restoreFindOne();
        restoreVerifyIdToken();
        if (originalGoogleClientId === undefined) {
            delete process.env.GOOGLE_CLIENT_ID;
        } else {
            process.env.GOOGLE_CLIENT_ID = originalGoogleClientId;
        }
    }
});

test("customer Google sign-in rejects malformed payloads and invalid ID tokens", async () => {
    const originalGoogleClientId = process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_ID = "customer-google-client-id";
    let verifyCount = 0;
    let lookupCount = 0;
    const restoreVerifyIdToken = replaceMethod(
        OAuth2Client.prototype,
        "verifyIdToken",
        async () => {
            verifyCount += 1;
            throw new Error("invalid Google ID token");
        }
    );
    const restoreFindOne = replaceMethod(User, "findOne", () => {
        lookupCount += 1;
        return queryResult(null, []);
    });

    try {
        for (const body of [
            { credential: "signed-google-id-token", email: "attacker@example.com" },
            { credential: "" },
            { credential: "x".repeat(16_385) },
        ]) {
            const response = await callRouteHandler("/google/customer", {
                body,
            });
            assert.equal(response.statusCode, 400);
        }

        const invalidToken = await callRouteHandler("/google/customer", {
            body: { credential: "invalid-google-id-token" },
        });

        assert.equal(invalidToken.statusCode, 401);
        assert.equal(verifyCount, 1);
        assert.equal(lookupCount, 0);
    } finally {
        restoreFindOne();
        restoreVerifyIdToken();
        if (originalGoogleClientId === undefined) {
            delete process.env.GOOGLE_CLIENT_ID;
        } else {
            process.env.GOOGLE_CLIENT_ID = originalGoogleClientId;
        }
    }
});

test("customer Google sign-in creates a new customer with a hashed unusable password and linked Google subject", async () => {
    const originalGoogleClientId = process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_ID = "customer-google-client-id";
    const deadlines: number[] = [];
    const user = {
        _id: new mongoose.Types.ObjectId(),
        name: "New Google Customer",
        email: "new-customer@example.com",
        role: "customer",
        isActive: true,
        googleId: "google-sub-456",
    };
    let createdDocument: Record<string, unknown> | undefined;
    const restoreVerifyIdToken = replaceMethod(
        OAuth2Client.prototype,
        "verifyIdToken",
        async () => ({
            getPayload: () => ({
                sub: "google-sub-456",
                email: "new-customer@example.com",
                email_verified: true,
                name: " New Google Customer ",
            }),
        })
    );
    const restoreFindOne = replaceMethod(User, "findOne", () =>
        queryResult(null, deadlines)
    );
    const restoreCreate = replaceMethod(
        User,
        "create",
        async (document: Record<string, unknown>) => {
            createdDocument = document;
            return user;
        }
    );

    try {
        const response = await callRouteHandler("/google/customer", {
            body: { credential: "signed-google-id-token" },
        });

        assert.equal(response.statusCode, 200);
        assert.equal(createdDocument?.email, "new-customer@example.com");
        assert.equal(createdDocument?.name, "New Google Customer");
        assert.equal(createdDocument?.googleId, "google-sub-456");
        assert.equal(createdDocument?.role, "customer");
        assert.equal(createdDocument?.isActive, true);
        assert.equal(typeof createdDocument?.passwordHash, "string");
        assert.match(String(createdDocument?.passwordHash), /^\$2[aby]\$/);
        assert.equal(
            await comparePassword(
                "password-123",
                String(createdDocument?.passwordHash)
            ),
            false
        );
        assert.equal(
            (verifyJwt((response.body as { token: string }).token) as {
                role: string;
            }).role,
            "customer"
        );
    } finally {
        restoreCreate();
        restoreFindOne();
        restoreVerifyIdToken();
        if (originalGoogleClientId === undefined) {
            delete process.env.GOOGLE_CLIENT_ID;
        } else {
            process.env.GOOGLE_CLIENT_ID = originalGoogleClientId;
        }
    }
});

test("customer Google sign-in accepts an existing Google-linked customer", async () => {
    const originalGoogleClientId = process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_ID = "customer-google-client-id";
    const userId = new mongoose.Types.ObjectId();
    const existingUser = {
        _id: userId,
        name: "Google Customer",
        email: "google-customer@example.com",
        role: "customer",
        isActive: true,
        googleId: "google-sub-existing",
    };
    const deadlines: number[] = [];
    const restoreVerifyIdToken = replaceMethod(
        OAuth2Client.prototype,
        "verifyIdToken",
        async (options: { audience: string }) => {
            assert.equal(options.audience, "customer-google-client-id");
            return {
                getPayload: () => ({
                    sub: "google-sub-existing",
                    email: "google-customer@example.com",
                    email_verified: true,
                }),
            };
        }
    );
    const restoreFindOne = replaceMethod(
        User,
        "findOne",
        (filter: Record<string, unknown>) => {
            assert.deepEqual(filter, { googleId: "google-sub-existing" });
            return queryResult(existingUser, deadlines);
        }
    );
    const restoreCreate = replaceMethod(User, "create", async () => {
        assert.fail("An existing Google-linked customer must not be duplicated");
    });

    try {
        const response = await callRouteHandler("/google/customer", {
            body: { credential: "signed-google-id-token" },
        });

        assert.equal(response.statusCode, 200);
        assert.equal(
            (response.body as { user: { id: unknown; role: string } }).user.id,
            userId
        );
        assert.equal(
            (verifyJwt((response.body as { token: string }).token) as {
                userId: string;
                role: string;
            }).userId,
            userId.toString()
        );
        assert.deepEqual(deadlines, [5000]);
    } finally {
        restoreCreate();
        restoreFindOne();
        restoreVerifyIdToken();
        if (originalGoogleClientId === undefined) {
            delete process.env.GOOGLE_CLIENT_ID;
        } else {
            process.env.GOOGLE_CLIENT_ID = originalGoogleClientId;
        }
    }
});

test("customer Google sign-in rejects an inactive linked customer without issuing a token or modifying the account", async () => {
    const originalGoogleClientId = process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_ID = "customer-google-client-id";
    const existingUser = {
        _id: new mongoose.Types.ObjectId(),
        name: "Inactive Google Customer",
        email: "inactive-google-customer@example.com",
        passwordHash: "unchanged-password-hash",
        role: "customer",
        isActive: false,
        googleId: "google-sub-inactive",
    };
    const accountBeforeSignIn = { ...existingUser };
    const mutationAttempts: string[] = [];
    const restoreVerifyIdToken = replaceMethod(
        OAuth2Client.prototype,
        "verifyIdToken",
        async () => ({
            getPayload: () => ({
                sub: "google-sub-inactive",
                email: "inactive-google-customer@example.com",
                email_verified: true,
            }),
        })
    );
    const restoreFindOne = replaceMethod(
        User,
        "findOne",
        (filter: Record<string, unknown>) => {
            assert.deepEqual(filter, { googleId: "google-sub-inactive" });
            return queryResult(existingUser, []);
        }
    );
    const mutatingMethods = [
        "create",
        "updateOne",
        "updateMany",
        "findOneAndUpdate",
        "findByIdAndUpdate",
    ];
    const restoreMutatingMethods = mutatingMethods.map((method) =>
        replaceMethod(User, method, () => {
            mutationAttempts.push(method);
            throw new Error(`Unexpected account mutation: ${method}`);
        })
    );

    try {
        const response = await callRouteHandler("/google/customer", {
            body: { credential: "signed-google-id-token" },
        });

        assert.equal(response.statusCode, 409);
        assert.equal(
            (response.body as { token?: unknown }).token,
            undefined
        );
        assert.deepEqual(mutationAttempts, []);
        assert.deepEqual(existingUser, accountBeforeSignIn);
    } finally {
        for (const restore of restoreMutatingMethods.reverse()) {
            restore();
        }
        restoreFindOne();
        restoreVerifyIdToken();
        if (originalGoogleClientId === undefined) {
            delete process.env.GOOGLE_CLIENT_ID;
        } else {
            process.env.GOOGLE_CLIENT_ID = originalGoogleClientId;
        }
    }
});

test("customer Google sign-in resolves a unique-index race without duplicating a user", async () => {
    const originalGoogleClientId = process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_ID = "customer-google-client-id";
    const user = {
        _id: new mongoose.Types.ObjectId(),
        name: "Racing Customer",
        email: "racing-customer@example.com",
        role: "customer",
        isActive: true,
        googleId: "google-sub-race",
    };
    let lookupCount = 0;
    let createCount = 0;
    const restoreVerifyIdToken = replaceMethod(
        OAuth2Client.prototype,
        "verifyIdToken",
        async () => ({
            getPayload: () => ({
                sub: "google-sub-race",
                email: "racing-customer@example.com",
                email_verified: true,
                name: "Racing Customer",
            }),
        })
    );
    const restoreFindOne = replaceMethod(
        User,
        "findOne",
        (filter: Record<string, unknown>) => {
            lookupCount += 1;
            if (lookupCount === 3 && "googleId" in filter) {
                return queryResult(user, []);
            }
            return queryResult(null, []);
        }
    );
    const restoreCreate = replaceMethod(User, "create", async () => {
        createCount += 1;
        throw Object.assign(new Error("duplicate key"), {
            code: 11000,
            keyPattern: { email: 1 },
        });
    });

    try {
        const response = await callRouteHandler("/google/customer", {
            body: { credential: "signed-google-id-token" },
        });

        assert.equal(response.statusCode, 200);
        assert.equal(lookupCount, 3);
        assert.equal(createCount, 1);
        assert.equal((response.body as { success: boolean }).success, true);
    } finally {
        restoreCreate();
        restoreFindOne();
        restoreVerifyIdToken();
        if (originalGoogleClientId === undefined) {
            delete process.env.GOOGLE_CLIENT_ID;
        } else {
            process.env.GOOGLE_CLIENT_ID = originalGoogleClientId;
        }
    }
});

test("customer Google sign-in does not auto-link an email account found after a registration race", async () => {
    const originalGoogleClientId = process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_ID = "customer-google-client-id";
    const existingUser = {
        _id: new mongoose.Types.ObjectId(),
        name: "Password Customer",
        email: "racing-customer@example.com",
        role: "customer",
        isActive: true,
    };
    let lookupCount = 0;
    let createCount = 0;
    const restoreVerifyIdToken = replaceMethod(
        OAuth2Client.prototype,
        "verifyIdToken",
        async () => ({
            getPayload: () => ({
                sub: "google-sub-race-conflict",
                email: "racing-customer@example.com",
                email_verified: true,
                name: "Google Customer",
            }),
        })
    );
    const restoreFindOne = replaceMethod(
        User,
        "findOne",
        (filter: Record<string, unknown>) => {
            lookupCount += 1;
            if (!("googleId" in filter) && lookupCount === 4) {
                return queryResult(existingUser, []);
            }
            return queryResult(null, []);
        }
    );
    const restoreCreate = replaceMethod(User, "create", async () => {
        createCount += 1;
        throw Object.assign(new Error("duplicate key"), {
            code: 11000,
            keyPattern: { email: 1 },
        });
    });

    try {
        const response = await callRouteHandler("/google/customer", {
            body: { credential: "signed-google-id-token" },
        });

        assert.equal(response.statusCode, 409);
        assert.equal(lookupCount, 4);
        assert.equal(createCount, 1);
    } finally {
        restoreCreate();
        restoreFindOne();
        restoreVerifyIdToken();
        if (originalGoogleClientId === undefined) {
            delete process.env.GOOGLE_CLIENT_ID;
        } else {
            process.env.GOOGLE_CLIENT_ID = originalGoogleClientId;
        }
    }
});

test("customer Google sign-in does not link a non-customer account", async () => {
    const originalGoogleClientId = process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_ID = "customer-google-client-id";
    const shopOwner = {
        _id: new mongoose.Types.ObjectId(),
        name: "Shop Owner",
        email: "owner@example.com",
        role: "shop_owner",
        isActive: true,
    };
    const restoreVerifyIdToken = replaceMethod(
        OAuth2Client.prototype,
        "verifyIdToken",
        async () => ({
            getPayload: () => ({
                sub: "google-sub-789",
                email: "owner@example.com",
                email_verified: true,
                name: "Shop Owner",
            }),
        })
    );
    const restoreFindOne = replaceMethod(
        User,
        "findOne",
        (filter: Record<string, unknown>) =>
            queryResult(
                "googleId" in filter ? null : shopOwner,
                []
            )
    );
    const restoreCreate = replaceMethod(User, "create", async () => {
        assert.fail("Non-customer accounts must not be duplicated");
    });

    try {
        const response = await callRouteHandler("/google/customer", {
            body: { credential: "signed-google-id-token" },
        });

        assert.equal(response.statusCode, 409);
    } finally {
        restoreCreate();
        restoreFindOne();
        restoreVerifyIdToken();
        if (originalGoogleClientId === undefined) {
            delete process.env.GOOGLE_CLIENT_ID;
        } else {
            process.env.GOOGLE_CLIENT_ID = originalGoogleClientId;
        }
    }
});

test("customer Google sign-in refuses to replace an already linked Google subject", async () => {
    const originalGoogleClientId = process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_ID = "customer-google-client-id";
    const existingUser = {
        _id: new mongoose.Types.ObjectId(),
        name: "Customer",
        email: "customer@example.com",
        role: "customer",
        isActive: true,
        googleId: "original-google-subject",
    };
    const restoreVerifyIdToken = replaceMethod(
        OAuth2Client.prototype,
        "verifyIdToken",
        async () => ({
            getPayload: () => ({
                sub: "different-google-subject",
                email: "customer@example.com",
                email_verified: true,
            }),
        })
    );
    const restoreFindOne = replaceMethod(
        User,
        "findOne",
        (filter: Record<string, unknown>) =>
            queryResult(
                "googleId" in filter ? null : existingUser,
                []
            )
    );
    const restoreCreate = replaceMethod(User, "create", async () => {
        assert.fail("A linked customer account must not be duplicated");
    });

    try {
        const response = await callRouteHandler("/google/customer", {
            body: { credential: "signed-google-id-token" },
        });

        assert.equal(response.statusCode, 409);
    } finally {
        restoreCreate();
        restoreFindOne();
        restoreVerifyIdToken();
        if (originalGoogleClientId === undefined) {
            delete process.env.GOOGLE_CLIENT_ID;
        } else {
            process.env.GOOGLE_CLIENT_ID = originalGoogleClientId;
        }
    }
});

test("customer registration normalizes identity, hashes the password, and returns only a safe customer summary", async () => {
    const deadlines: number[] = [];
    let createdDocument: Record<string, unknown> | undefined;
    const user = {
        _id: new mongoose.Types.ObjectId(),
        name: "Ada Customer",
        email: "ada@example.com",
        role: "customer",
        isActive: true,
    };
    const restoreFindOne = replaceMethod(
        User,
        "findOne",
        (filter: Record<string, unknown>) => {
            assert.deepEqual(filter, { email: "ada@example.com" });
            return queryResult(null, deadlines);
        }
    );
    const restoreCreate = replaceMethod(
        User,
        "create",
        async (document: Record<string, unknown>) => {
            createdDocument = document;
            return user;
        }
    );

    try {
        const response = await callRouteHandler("/register-customer", {
            body: {
                name: "  Ada Customer ",
                email: " ADA@EXAMPLE.COM ",
                password: "secure-pass-123",
            },
        });

        assert.equal(response.statusCode, 201);
        assert.deepEqual(response.body, {
            success: true,
            user: {
                id: user._id,
                name: user.name,
                email: user.email,
                role: "customer",
            },
        });
        assert.deepEqual(deadlines, [5000]);
        assert.equal(createdDocument?.name, "Ada Customer");
        assert.equal(createdDocument?.email, "ada@example.com");
        assert.equal(createdDocument?.role, "customer");
        assert.equal(createdDocument?.isActive, true);
        assert.equal(typeof createdDocument?.passwordHash, "string");
        assert.equal(createdDocument?.passwordHash === "secure-pass-123", false);
        assert.equal(
            await comparePassword(
                "secure-pass-123",
                String(createdDocument?.passwordHash)
            ),
            true
        );
        assert.equal(JSON.stringify(response.body).includes("password"), false);
        assert.equal(JSON.stringify(response.body).includes("isActive"), false);
    } finally {
        restoreCreate();
        restoreFindOne();
    }
});

test("customer registration rejects missing, malformed, and unapproved fields before database access", async () => {
    let lookupCount = 0;
    const restoreFindOne = replaceMethod(User, "findOne", () => {
        lookupCount += 1;
        return queryResult(null, []);
    });
    const validBody = {
        name: "Customer",
        email: "customer@example.com",
        password: "password-123",
    };

    try {
        const missingName = await callRouteHandler("/register-customer", {
            body: { email: validBody.email, password: validBody.password },
        });
        const missingEmail = await callRouteHandler("/register-customer", {
            body: { name: validBody.name, password: validBody.password },
        });
        const missingPassword = await callRouteHandler("/register-customer", {
            body: { name: validBody.name, email: validBody.email },
        });
        const invalidEmail = await callRouteHandler("/register-customer", {
            body: { ...validBody, email: "not-an-email" },
        });
        const roleAttempt = await callRouteHandler("/register-customer", {
            body: { ...validBody, role: "admin" },
        });
        const activeAttempt = await callRouteHandler("/register-customer", {
            body: { ...validBody, isActive: false },
        });

        for (const response of [
            missingName,
            missingEmail,
            missingPassword,
            invalidEmail,
            roleAttempt,
            activeAttempt,
        ]) {
            assert.equal(response.statusCode, 400);
        }
        assert.equal(lookupCount, 0);
    } finally {
        restoreFindOne();
    }
});

test("customer registration rejects weak and bcrypt-oversized UTF-8 passwords", async () => {
    let lookupCount = 0;
    const restoreFindOne = replaceMethod(User, "findOne", () => {
        lookupCount += 1;
        return queryResult(null, []);
    });

    try {
        const weak = await callRouteHandler("/register-customer", {
            body: { name: "Customer", email: "customer@example.com", password: "short" },
        });
        const tooManyBytes = await callRouteHandler("/register-customer", {
            body: { name: "Customer", email: "customer@example.com", password: "é".repeat(37) },
        });

        assert.equal(weak.statusCode, 400);
        assert.equal(tooManyBytes.statusCode, 400);
        assert.equal(lookupCount, 0);
    } finally {
        restoreFindOne();
    }
});

test("customer registration returns 409 for normalized duplicate email", async () => {
    const deadlines: number[] = [];
    const restoreFindOne = replaceMethod(
        User,
        "findOne",
        (filter: Record<string, unknown>) => {
            assert.deepEqual(filter, { email: "customer@example.com" });
            return queryResult({ _id: "existing-customer" }, deadlines);
        }
    );
    const restoreCreate = replaceMethod(User, "create", async () => {
        assert.fail("User.create should not run for an existing email");
    });

    try {
        const response = await callRouteHandler("/register-customer", {
            body: {
                name: "Customer",
                email: " CUSTOMER@EXAMPLE.COM ",
                password: "password-123",
            },
        });
        assert.equal(response.statusCode, 409);
        assert.deepEqual(deadlines, [5000]);
    } finally {
        restoreCreate();
        restoreFindOne();
    }
});

test("customer registration maps a concurrent unique-email collision to 409", async () => {
    const persistedEmails = new Set<string>();
    const restoreFindOne = replaceMethod(User, "findOne", () =>
        queryResult(null, [])
    );
    const restoreCreate = replaceMethod(
        User,
        "create",
        async (document: { email: string; name: string; role: string }) => {
            if (persistedEmails.has(document.email)) {
                throw Object.assign(new Error("duplicate key"), {
                    code: 11000,
                    keyPattern: { email: 1 },
                });
            }
            persistedEmails.add(document.email);
            return {
                _id: "customer-1",
                name: document.name,
                email: document.email,
                role: document.role,
            };
        }
    );

    const request = {
        body: {
            name: "Customer",
            email: "customer@example.com",
            password: "password-123",
        },
        ip: "192.0.2.45",
    };

    try {
        const responses = await Promise.all([
            callRouteHandler("/register-customer", request),
            callRouteHandler("/register-customer", request),
        ]);

        assert.deepEqual(
            responses.map((response) => response.statusCode).sort(),
            [201, 409]
        );
        const conflict = responses.find((response) => response.statusCode === 409);
        assert.deepEqual(conflict?.body, {
            success: false,
            message: "Email already registered.",
        });
        assert.equal(persistedEmails.size, 1);
    } finally {
        restoreCreate();
        restoreFindOne();
    }
});

test("customer registration is limited to five requests per hour per IP", () => {
    const middleware = getRouteHandlerAt("/register-customer", 0);
    let nextCount = 0;
    let blocked: MockResponse | undefined;

    for (let attempt = 0; attempt < 6; attempt += 1) {
        const response = new MockResponse();
        middleware(
            { ip: "192.0.2.44" } as never,
            response as unknown as Response,
            (() => { nextCount += 1; }) as NextFunction
        );
        if (response.statusCode === 429) blocked = response;
    }

    assert.equal(nextCount, 5);
    assert.equal(blocked?.statusCode, 429);
    const retryAfter = Number(blocked?.headers["Retry-After"]);
    assert.ok(retryAfter >= 1 && retryAfter <= 3600);
});

test("customer login remains compatible with newly registered customer accounts", async () => {
    const passwordHash = await hashPassword("password-123");
    const restoreFindOne = replaceMethod(User, "findOne", () =>
        queryResult(
            {
                _id: new mongoose.Types.ObjectId(),
                name: "Customer",
                email: "customer@example.com",
                phone: undefined,
                role: "customer",
                isActive: true,
                passwordHash,
            },
            []
        )
    );

    try {
        const response = await callRouteHandler("/login", {
            body: { email: " CUSTOMER@example.com ", password: "password-123" },
        });
        assert.equal(response.statusCode, 200);
        assert.equal((response.body as { user: { role: string } }).user.role, "customer");
        assert.equal(typeof (response.body as { token?: unknown }).token, "string");
    } finally {
        restoreFindOne();
    }
});
