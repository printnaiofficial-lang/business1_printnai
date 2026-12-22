import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import { after, test } from "node:test";
import type { Response } from "express";

const originalSecret = process.env.JWT_SECRET;
const testSecret = randomBytes(32).toString("base64url");
process.env.JWT_SECRET = testSecret;
const JWT_SECRET_CONFIG_ERROR =
    "JWT_SECRET must be a non-placeholder hexadecimal, Base64, or Base64URL secret containing at least 32 decoded bytes.";

const {
    authenticate,
    requireAdmin,
    requireOwnerVerification,
    resolveAuthenticatedToken,
} = await import("./auth.js");
const {
    assertValidJwtSecret,
    createOwnerVerificationToken,
    createToken: createAccessToken,
    verifyJwt,
    verifyOwnerVerificationToken,
} = await import("../auth.js");
const { User } = await import("../models/User.js");

after(() => {
    if (originalSecret === undefined) {
        delete process.env.JWT_SECRET;
    } else {
        process.env.JWT_SECRET = originalSecret;
    }
});

function createToken(
    userId: string,
    role: string,
    tokenVersion = 0
): string {
    return jwt.sign(
        {
            userId,
            role,
            ...(tokenVersion > 0 ? { tokenVersion } : {}),
        },
        testSecret,
        { expiresIn: "15m" }
    );
}

function signHs256PayloadJson(
    payloadJson: string,
    secret = testSecret
): string {
    const header = Buffer.from(
        JSON.stringify({ alg: "HS256", typ: "JWT" })
    ).toString("base64url");
    const payload = Buffer.from(payloadJson).toString("base64url");
    const signingInput = `${header}.${payload}`;
    const signature = createHmac("sha256", secret)
        .update(signingInput)
        .digest("base64url");
    return `${signingInput}.${signature}`;
}

test("JWT secret validation rejects missing, empty, and whitespace-only values", () => {
    for (const secret of [undefined, "", " \t\r\n "]) {
        assert.throws(
            () => assertValidJwtSecret(secret),
            { message: JWT_SECRET_CONFIG_ERROR }
        );
    }
});

test("JWT secret validation rejects known placeholders", () => {
    for (const secret of [
        "change-me",
        "your-secret",
        "secret",
        "example-secret-placeholder",
        "<JWT_SECRET>",
    ]) {
        assert.throws(
            () => assertValidJwtSecret(secret),
            { message: JWT_SECRET_CONFIG_ERROR }
        );
    }
});

test("JWT secret validation rejects short decoded material", () => {
    assert.throws(
        () => assertValidJwtSecret(randomBytes(31).toString("base64url")),
        { message: JWT_SECRET_CONFIG_ERROR }
    );
});

test("JWT secret validation accepts randomly generated 32-byte material", () => {
    assert.doesNotThrow(() =>
        assertValidJwtSecret(randomBytes(32).toString("base64url"))
    );
});

test("JWT secret validation accepts canonical 32-byte hex material", () => {
    assert.doesNotThrow(() =>
        assertValidJwtSecret(randomBytes(32).toString("hex"))
    );
});

test("JWT secret validation accepts canonical 32-byte Base64 material", () => {
    assert.doesNotThrow(() =>
        assertValidJwtSecret(randomBytes(32).toString("base64"))
    );
});

test("JWT secret validation rejects invalid and noncanonical encodings", () => {
    const invalidSecrets = [
        "!",
        `${"A".repeat(42)}B`,
        "AAAA=",
    ];

    for (const secret of invalidSecrets) {
        assert.throws(
            () => assertValidJwtSecret(secret),
            { message: JWT_SECRET_CONFIG_ERROR }
        );
    }
});

test("tokens are signed and verified with the pinned HS256 algorithm", async () => {
    const token = createAccessToken("user-1", "customer");
    const decoded = jwt.decode(token, { complete: true });

    assert.ok(decoded);
    assert.equal(decoded.header.alg, "HS256");
    assert.deepEqual(
        await resolveAuthenticatedToken(
            token,
            async () => userRecord("user-1", "customer")
        ),
        { userId: "user-1", role: "customer" }
    );
});

test("authentication rejects tokens signed with an unexpected algorithm", async () => {
    const token = jwt.sign(
        { userId: "user-1", role: "customer" },
        testSecret,
        { algorithm: "HS384", expiresIn: "15m" }
    );
    let lookupCalled = false;

    const identity = await resolveAuthenticatedToken(token, async () => {
        lookupCalled = true;
        return userRecord("user-1", "customer");
    });

    assert.equal(identity, null);
    assert.equal(lookupCalled, false);
});

test("authentication rejects access tokens without an expiration claim", async () => {
    const token = jwt.sign(
        { userId: "user-1", role: "customer" },
        testSecret,
        { algorithm: "HS256" }
    );
    let lookupCalled = false;

    const identity = await resolveAuthenticatedToken(token, async () => {
        lookupCalled = true;
        return userRecord("user-1", "customer");
    });

    assert.equal(identity, null);
    assert.equal(lookupCalled, false);
});

test("authentication rejects a correctly signed token with malformed exp", async () => {
    const token = signHs256PayloadJson(
        '{"userId":"user-1","role":"customer","exp":"not-a-number"}'
    );
    let lookupCalled = false;

    assert.throws(() => verifyJwt(token));
    const identity = await resolveAuthenticatedToken(token, async () => {
        lookupCalled = true;
        return userRecord("user-1", "customer");
    });

    assert.equal(identity, null);
    assert.equal(lookupCalled, false);
});

test("authentication rejects a correctly structured HS256 token signed by another secret", async () => {
    const token = jwt.sign(
        { userId: "user-1", role: "customer" },
        randomBytes(32).toString("base64url"),
        { algorithm: "HS256", expiresIn: "15m" }
    );
    let lookupCalled = false;

    const identity = await resolveAuthenticatedToken(token, async () => {
        lookupCalled = true;
        return userRecord("user-1", "customer");
    });

    assert.equal(identity, null);
    assert.equal(lookupCalled, false);
});

test("authentication rejects a non-finite numeric exp claim", async () => {
    const payloadJson =
        '{"userId":"user-1","role":"customer","exp":1e1000}';
    const token = signHs256PayloadJson(payloadJson);
    let lookupCalled = false;

    assert.equal(Number.isFinite(JSON.parse(payloadJson).exp), false);
    assert.throws(() => verifyJwt(token));
    const identity = await resolveAuthenticatedToken(token, async () => {
        lookupCalled = true;
        return userRecord("user-1", "customer");
    });

    assert.equal(identity, null);
    assert.equal(lookupCalled, false);
});

test("authentication rejects expired access tokens", async () => {
    const token = jwt.sign(
        { userId: "user-1", role: "customer" },
        testSecret,
        { algorithm: "HS256", expiresIn: -1 }
    );
    let lookupCalled = false;

    const identity = await resolveAuthenticatedToken(token, async () => {
        lookupCalled = true;
        return userRecord("user-1", "customer");
    });

    assert.equal(identity, null);
    assert.equal(lookupCalled, false);
});

function userRecord(
    userId: string,
    role: string,
    isActive = true,
    tokenVersion = 0
) {
    return {
        _id: { toString: () => userId },
        role,
        isActive,
        tokenVersion,
    };
}

function stubUserLookup(
    lookup: () => unknown,
    deadlines: number[]
): () => void {
    const originalFindById = Object.getOwnPropertyDescriptor(User, "findById");
    Object.defineProperty(User, "findById", {
        configurable: true,
        value: () => {
            const query = {
                maxTimeMS(milliseconds: number) {
                    deadlines.push(milliseconds);
                    return query;
                },
                select() {
                    return lookup();
                },
            };
            return query;
        },
    });

    return () => {
        if (originalFindById) {
            Object.defineProperty(User, "findById", originalFindById);
        } else {
            Reflect.deleteProperty(User, "findById");
        }
    };
}

test("resolves an active user's verified identity from the database", async () => {
    const identity = await resolveAuthenticatedToken(
        createToken("user-1", "customer"),
        async () => userRecord("user-1", "customer")
    );

    assert.deepEqual(identity, { userId: "user-1", role: "customer" });
});

test("rejects a token for an inactive user", async () => {
    const identity = await resolveAuthenticatedToken(
        createToken("user-1", "customer"),
        async () => userRecord("user-1", "customer", false)
    );

    assert.equal(identity, null);
});

test("rejects a token when the user no longer exists", async () => {
    const identity = await resolveAuthenticatedToken(
        createToken("user-1", "customer"),
        async () => null
    );

    assert.equal(identity, null);
});

test("rejects a token when the current database role differs", async () => {
    const identity = await resolveAuthenticatedToken(
        createToken("user-1", "shop_owner"),
        async () => userRecord("user-1", "customer")
    );

    assert.equal(identity, null);
});

test("password reset token versions revoke old JWTs and preserve newly issued JWTs", async () => {
    const oldToken = createToken("user-1", "customer");
    const oldIdentity = await resolveAuthenticatedToken(
        oldToken,
        async () => userRecord("user-1", "customer", true, 1)
    );
    assert.equal(oldIdentity, null);

    const newToken = createToken("user-1", "customer", 1);
    const newIdentity = await resolveAuthenticatedToken(
        newToken,
        async () => userRecord("user-1", "customer", true, 1)
    );
    assert.deepEqual(newIdentity, { userId: "user-1", role: "customer" });
});

test("rejects an invalid token", async () => {
    const identity = await resolveAuthenticatedToken(
        "not-a-valid-token",
        async () => userRecord("user-1", "customer")
    );

    assert.equal(identity, null);
});

test("owner-verification tokens are rejected by normal auth but accepted by owner verification", async () => {
    const token = createOwnerVerificationToken("user-1");

    assert.equal(verifyOwnerVerificationToken(token, "user-1"), true);
    assert.equal(
        await resolveAuthenticatedToken(
            token,
            async () => userRecord("user-1", "shop_owner")
        ),
        null
    );

    let responseStatus: number | undefined;
    let nextCalled = false;
    const response = {
        status(status: number) {
            responseStatus = status;
            return this;
        },
        json() {
            return this;
        },
    };

    await authenticate(
        { headers: { authorization: `Bearer ${token}` } } as never,
        response as never,
        () => {
            nextCalled = true;
        }
    );

    assert.equal(responseStatus, 401);
    assert.equal(nextCalled, false);

    let ownerVerificationNextCalled = false;
    requireOwnerVerification(
        {
            user: { userId: "user-1", role: "shop_owner" },
            headers: { "x-owner-verification": token },
        } as never,
        response as never,
        () => {
            ownerVerificationNextCalled = true;
        }
    );

    assert.equal(ownerVerificationNextCalled, true);
});

test("authentication fails closed when the database lookup fails", async () => {
    const originalFindById = Object.getOwnPropertyDescriptor(User, "findById");
    const originalConsoleError = console.error;
    let responseStatus: number | undefined;
    let responseBody: unknown;
    let nextCalled = false;
    const response = {
        status(status: number) {
            responseStatus = status;
            return this;
        },
        json(body: unknown) {
            responseBody = body;
            return this;
        },
    };

    Object.defineProperty(User, "findById", {
        configurable: true,
        value: () => {
            throw new Error("offline database lookup failure");
        },
    });
    console.error = () => {};

    try {
        await authenticate(
            {
                headers: {
                    authorization: `Bearer ${createToken("user-1", "customer")}`,
                },
            } as never,
            response as never,
            () => {
                nextCalled = true;
            }
        );
    } finally {
        if (originalFindById) {
            Object.defineProperty(User, "findById", originalFindById);
        } else {
            Reflect.deleteProperty(User, "findById");
        }
        console.error = originalConsoleError;
    }

    assert.equal(responseStatus, 500);
    assert.deepEqual(responseBody, {
        success: false,
        message: "Unable to verify authentication",
    });
    assert.equal(nextCalled, false);
});

test("preserves compatibility for the existing role values", async () => {
    for (const role of ["customer", "shop_owner", "shop_staff", "admin"]) {
        const identity = await resolveAuthenticatedToken(
            createToken("user-1", role),
            async () => userRecord("user-1", role)
        );

        assert.deepEqual(identity, { userId: "user-1", role });
    }
});

test("authentication middleware rejects a missing bearer token", async () => {
    let responseStatus: number | undefined;
    let responseBody: unknown;
    let nextCalled = false;
    const response = {
        status(status: number) {
            responseStatus = status;
            return this;
        },
        json(body: unknown) {
            responseBody = body;
            return this;
        },
    };

    await authenticate(
        { headers: {} } as never,
        response as never,
        () => {
            nextCalled = true;
        }
    );

    assert.equal(responseStatus, 401);
    assert.deepEqual(responseBody, {
        success: false,
        message: "Authentication required",
    });
    assert.equal(nextCalled, false);
});

test("authentication middleware rejects an invalid bearer token", async () => {
    let responseStatus: number | undefined;
    let responseBody: unknown;
    let nextCalled = false;
    const response = {
        status(status: number) {
            responseStatus = status;
            return this;
        },
        json(body: unknown) {
            responseBody = body;
            return this;
        },
    };

    await authenticate(
        { headers: { authorization: "Bearer not-a-valid-token" } } as never,
        response as never,
        () => {
            nextCalled = true;
        }
    );

    assert.equal(responseStatus, 401);
    assert.deepEqual(responseBody, {
        success: false,
        message: "Invalid or expired token",
    });
    assert.equal(nextCalled, false);
});

test("authentication lookup uses a 5000 ms query deadline and preserves valid auth", async () => {
    const deadlines: number[] = [];
    const restoreFindById = stubUserLookup(
        () => userRecord("user-1", "customer"),
        deadlines
    );
    const request = {
        headers: {
            authorization: `Bearer ${createToken("user-1", "customer")}`,
        },
    };
    let responseStatus: number | undefined;
    let nextCalled = false;
    const response = {
        status(status: number) {
            responseStatus = status;
            return this;
        },
        json() {
            return this;
        },
    };

    try {
        await authenticate(
            request as never,
            response as never,
            () => {
                nextCalled = true;
            }
        );
    } finally {
        restoreFindById();
    }

    assert.deepEqual(deadlines, [5000]);
    assert.equal(responseStatus, undefined);
    assert.equal(nextCalled, true);
    assert.deepEqual(
        (request as { user?: { userId: string; role: string } }).user,
        { userId: "user-1", role: "customer" }
    );
});

test("authentication timeout fails closed with a generic response", async () => {
    const deadlines: number[] = [];
    const timeoutError = Object.assign(
        new Error("private MongoDB query details"),
        { code: 50 }
    );
    const restoreFindById = stubUserLookup(
        () => Promise.reject(timeoutError),
        deadlines
    );
    const originalConsoleError = console.error;
    console.error = () => {};
    let responseStatus: number | undefined;
    let responseBody: unknown;
    let nextCalled = false;
    const response = {
        status(status: number) {
            responseStatus = status;
            return this;
        },
        json(body: unknown) {
            responseBody = body;
            return this;
        },
    };

    try {
        await authenticate(
            {
                headers: {
                    authorization: `Bearer ${createToken("user-1", "customer")}`,
                },
            } as never,
            response as never,
            () => {
                nextCalled = true;
            }
        );
    } finally {
        restoreFindById();
        console.error = originalConsoleError;
    }

    assert.deepEqual(deadlines, [5000]);
    assert.equal(responseStatus, 500);
    assert.deepEqual(responseBody, {
        success: false,
        message: "Unable to verify authentication",
    });
    assert.equal(nextCalled, false);
});

test("admin authorization lookup uses a 5000 ms query deadline", async () => {
    const originalAdminEmail = process.env.ADMIN_EMAIL;
    process.env.ADMIN_EMAIL = "admin@example.com";
    const deadlines: number[] = [];
    const restoreFindById = stubUserLookup(
        () => ({
            ...userRecord("admin-1", "admin"),
            email: "ADMIN@example.com",
        }),
        deadlines
    );
    let nextCalled = false;

    try {
        await requireAdmin(
            {
                user: { userId: "admin-1", role: "admin" },
            } as never,
            {
                status() {
                    return this;
                },
                json() {
                    return this;
                },
            } as never,
            () => {
                nextCalled = true;
            }
        );
    } finally {
        restoreFindById();
        if (originalAdminEmail === undefined) {
            delete process.env.ADMIN_EMAIL;
        } else {
            process.env.ADMIN_EMAIL = originalAdminEmail;
        }
    }

    assert.deepEqual(deadlines, [5000]);
    assert.equal(nextCalled, true);
});

test("admin authorization timeout fails closed with a generic response", async () => {
    const deadlines: number[] = [];
    const timeoutError = Object.assign(
        new Error("private MongoDB query details"),
        { codeName: "MaxTimeMSExpired" }
    );
    const restoreFindById = stubUserLookup(
        () => Promise.reject(timeoutError),
        deadlines
    );
    const originalConsoleError = console.error;
    console.error = () => {};
    let responseStatus: number | undefined;
    let responseBody: unknown;
    let nextCalled = false;

    try {
        await requireAdmin(
            {
                user: { userId: "admin-1", role: "admin" },
            } as never,
            {
                status(status: number) {
                    responseStatus = status;
                    return this;
                },
                json(body: unknown) {
                    responseBody = body;
                    return this;
                },
            } as never,
            () => {
                nextCalled = true;
            }
        );
    } finally {
        restoreFindById();
        console.error = originalConsoleError;
    }

    assert.deepEqual(deadlines, [5000]);
    assert.equal(responseStatus, 500);
    assert.deepEqual(responseBody, {
        success: false,
        message: "Unable to verify admin access",
    });
    assert.equal(nextCalled, false);
});

test("admin authorization continues rejecting inactive and non-admin users", async () => {
    const originalAdminEmail = process.env.ADMIN_EMAIL;
    process.env.ADMIN_EMAIL = "admin@example.com";

    try {
        for (const scenario of [
            {
                record: {
                    ...userRecord("user-1", "admin", false),
                    email: "admin@example.com",
                },
                expectedMessage: "Your account is inactive or unavailable",
            },
            {
                record: {
                    ...userRecord("user-1", "customer"),
                    email: "admin@example.com",
                },
                expectedMessage: "Admin access required",
            },
        ]) {
            const restoreFindById = stubUserLookup(
                () => scenario.record,
                []
            );
            let responseStatus: number | undefined;
            let responseBody: unknown;
            let nextCalled = false;

            try {
                await requireAdmin(
                    {
                        user: { userId: "user-1", role: scenario.record.role },
                    } as never,
                    {
                        status(status: number) {
                            responseStatus = status;
                            return this;
                        },
                        json(body: unknown) {
                            responseBody = body;
                            return this;
                        },
                    } as never,
                    () => {
                        nextCalled = true;
                    }
                );
            } finally {
                restoreFindById();
            }

            assert.equal(responseStatus, 403);
            assert.deepEqual(responseBody, {
                success: false,
                message: scenario.expectedMessage,
            });
            assert.equal(nextCalled, false);
        }
    } finally {
        if (originalAdminEmail === undefined) {
            delete process.env.ADMIN_EMAIL;
        } else {
            process.env.ADMIN_EMAIL = originalAdminEmail;
        }
    }
});
