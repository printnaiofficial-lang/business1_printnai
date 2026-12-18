import assert from "node:assert/strict";
import type { Request, Response } from "express";
import { test } from "node:test";
import {
    authenticatedUserAndIpKey,
    authenticatedUserKey,
    clientIpKey,
    createFailureOnlyRateLimit,
    createRateLimitMiddleware,
    requestIpKey,
} from "./rateLimit.js";

function createRequest(
    options: { ip?: string; userId?: string; forwardedFor?: string } = {}
): Request {
    return {
        ip: options.ip,
        headers: options.forwardedFor
            ? { "x-forwarded-for": options.forwardedFor }
            : {},
        user: options.userId
            ? { userId: options.userId }
            : undefined,
    } as unknown as Request;
}

function invoke(
    handler: (req: Request, res: Response, next: () => void) => void,
    req: Request
) {
    let statusCode = 200;
    let body: unknown;
    let nextCalled = false;
    const headers: Record<string, string> = {};
    const res = {
        status(code: number) {
            statusCode = code;
            return this;
        },
        set(name: string, value: string) {
            headers[name] = value;
            return this;
        },
        json(value: unknown) {
            body = value;
            return this;
        },
    } as unknown as Response;

    handler(req, res, () => {
        nextCalled = true;
    });

    return { statusCode, body, headers, nextCalled };
}

function createAdminSearchLimiter(
    options: {
        perAdminLimit?: number;
        perIpLimit?: number;
        now?: () => number;
    } = {}
) {
    return createRateLimitMiddleware(
        [
            {
                limit: options.perAdminLimit ?? 2,
                windowMs: 60_000,
                key: authenticatedUserKey,
            },
            {
                limit: options.perIpLimit ?? 10,
                windowMs: 60_000,
                key: requestIpKey,
            },
        ],
        { now: options.now }
    );
}

test("rate limit allows requests below the limit and returns a generic 429 after it", () => {
    let now = 0;
    const limiter = createRateLimitMiddleware(
        [{ limit: 2, windowMs: 60_000, key: requestIpKey }],
        { now: () => now }
    );
    const req = createRequest({ ip: "192.0.2.1" });

    assert.equal(invoke(limiter, req).nextCalled, true);
    assert.equal(invoke(limiter, req).nextCalled, true);

    const blocked = invoke(limiter, req);
    assert.equal(blocked.statusCode, 429);
    assert.equal(blocked.nextCalled, false);
    assert.deepEqual(blocked.body, {
        success: false,
        message: "Too many requests. Please try again later.",
    });
    assert.ok(Number(blocked.headers["Retry-After"]) > 0);

    now = 60_000;
    assert.equal(invoke(limiter, req).nextCalled, true);
});

test("admin search limiter enforces the per-admin request limit", () => {
    const limiter = createAdminSearchLimiter({ perAdminLimit: 2 });
    const adminRequest = (ip: string) =>
        createRequest({ ip, userId: "admin-1" });

    assert.equal(invoke(limiter, adminRequest("192.0.2.1")).nextCalled, true);
    assert.equal(invoke(limiter, adminRequest("192.0.2.2")).nextCalled, true);
    assert.equal(invoke(limiter, adminRequest("192.0.2.3")).statusCode, 429);
});

test("admin search limiter enforces the per-IP request limit", () => {
    const limiter = createAdminSearchLimiter({ perIpLimit: 2 });
    const ipRequest = (userId: string) =>
        createRequest({ ip: "192.0.2.1", userId });

    assert.equal(invoke(limiter, ipRequest("admin-1")).nextCalled, true);
    assert.equal(invoke(limiter, ipRequest("admin-2")).nextCalled, true);
    assert.equal(invoke(limiter, ipRequest("admin-3")).statusCode, 429);
});

test("admin shop and order searches consume one shared request budget", () => {
    const limiter = createAdminSearchLimiter({ perAdminLimit: 2 });
    const req = createRequest({
        ip: "192.0.2.1",
        userId: "admin-1",
    });

    // Both endpoints use the same limiter instance in the admin router.
    assert.equal(invoke(limiter, req).nextCalled, true);
    assert.equal(invoke(limiter, req).nextCalled, true);
    assert.equal(invoke(limiter, req).statusCode, 429);
});

test("admin search budgets are independent for different admins", () => {
    const limiter = createAdminSearchLimiter({
        perAdminLimit: 2,
        perIpLimit: 10,
    });
    const requestFor = (userId: string) =>
        createRequest({ ip: "192.0.2.1", userId });

    assert.equal(invoke(limiter, requestFor("admin-1")).nextCalled, true);
    assert.equal(invoke(limiter, requestFor("admin-1")).nextCalled, true);
    assert.equal(invoke(limiter, requestFor("admin-2")).nextCalled, true);
    assert.equal(invoke(limiter, requestFor("admin-2")).nextCalled, true);
    assert.equal(invoke(limiter, requestFor("admin-1")).statusCode, 429);
    assert.equal(invoke(limiter, requestFor("admin-2")).statusCode, 429);
});

test("admin search limiter resets its window and reports Retry-After", () => {
    let now = 0;
    const limiter = createAdminSearchLimiter({
        perAdminLimit: 1,
        now: () => now,
    });
    const req = createRequest({
        ip: "192.0.2.1",
        userId: "admin-1",
    });

    assert.equal(invoke(limiter, req).nextCalled, true);
    const blocked = invoke(limiter, req);
    assert.equal(blocked.statusCode, 429);
    assert.equal(blocked.headers["Retry-After"], "60");

    now = 30_000;
    assert.equal(invoke(limiter, req).headers["Retry-After"], "30");
    now = 60_000;
    assert.equal(invoke(limiter, req).nextCalled, true);
});

test("per-user and per-IP limits keep independent keys", () => {
    const limiter = createRateLimitMiddleware(
        [
            { limit: 1, windowMs: 60_000, key: authenticatedUserKey },
            { limit: 2, windowMs: 60_000, key: requestIpKey },
        ],
        { now: () => 0 }
    );

    assert.equal(
        invoke(limiter, createRequest({ ip: "192.0.2.1", userId: "user-1" }))
            .nextCalled,
        true
    );
    assert.equal(
        invoke(limiter, createRequest({ ip: "192.0.2.2", userId: "user-1" }))
            .statusCode,
        429
    );
    assert.equal(
        invoke(limiter, createRequest({ ip: "192.0.2.1", userId: "user-2" }))
            .nextCalled,
        true
    );
});

test("quotation-response limit allows ten requests per user per 15-minute window", () => {
    let now = 0;
    const limiter = createRateLimitMiddleware(
        [
            {
                limit: 10,
                windowMs: 15 * 60_000,
                key: authenticatedUserKey,
            },
        ],
        { now: () => now }
    );
    const userRequest = createRequest({ userId: "customer-1" });

    for (let attempt = 0; attempt < 10; attempt += 1) {
        assert.equal(invoke(limiter, userRequest).nextCalled, true);
    }
    assert.equal(invoke(limiter, userRequest).statusCode, 429);
    assert.equal(
        invoke(limiter, createRequest({ userId: "customer-2" })).nextCalled,
        true
    );

    now = 15 * 60_000;
    assert.equal(invoke(limiter, userRequest).nextCalled, true);
});

test("missing and malformed IP values share a conservative fallback key", () => {
    assert.equal(clientIpKey(undefined), "ip:unknown");
    assert.equal(clientIpKey("not-an-ip"), "ip:unknown");

    const limiter = createRateLimitMiddleware(
        [{ limit: 1, windowMs: 60_000, key: requestIpKey }],
        { now: () => 0 }
    );
    assert.equal(invoke(limiter, createRequest()).nextCalled, true);
    assert.equal(
        invoke(limiter, createRequest({ ip: "not-an-ip" })).statusCode,
        429
    );

    assert.equal(
        requestIpKey(
            createRequest({
                ip: "192.0.2.2",
                forwardedFor: "203.0.113.99",
            })
        ),
        "ip:192.0.2.2"
    );
});

test("capacity exhaustion fails closed and expired keys can be reclaimed", () => {
    let now = 0;
    const limiter = createRateLimitMiddleware(
        [{ limit: 5, windowMs: 1_000, key: requestIpKey }],
        { now: () => now, maxKeys: 1 }
    );

    assert.equal(
        invoke(limiter, createRequest({ ip: "192.0.2.1" })).nextCalled,
        true
    );
    assert.equal(
        invoke(limiter, createRequest({ ip: "192.0.2.2" })).statusCode,
        429
    );

    now = 1_000;
    assert.equal(
        invoke(limiter, createRequest({ ip: "192.0.2.2" })).nextCalled,
        true
    );
});

test("failure-only limiter records only explicit authentication failures", () => {
    let now = 0;
    const limiter = createFailureOnlyRateLimit(
        {
            limit: 2,
            windowMs: 15 * 60_000,
            key: authenticatedUserAndIpKey,
        },
        { now: () => now }
    );
    const req = createRequest({ ip: "192.0.2.1", userId: "owner-1" });

    // Successful authentication and validation failures do not call recordFailure.
    for (let attempt = 0; attempt < 20; attempt += 1) {
        assert.equal(invoke(limiter.middleware, req).nextCalled, true);
    }

    limiter.recordFailure(req);
    assert.equal(invoke(limiter.middleware, req).nextCalled, true);
    limiter.recordFailure(req);

    const blocked = invoke(limiter.middleware, req);
    assert.equal(blocked.statusCode, 429);
    assert.equal(blocked.nextCalled, false);

    now = 15 * 60_000;
    assert.equal(invoke(limiter.middleware, req).nextCalled, true);
});

test("login failures are counted per IP while successes and validation failures are not", () => {
    const limiter = createFailureOnlyRateLimit(
        {
            limit: 10,
            windowMs: 15 * 60_000,
            key: requestIpKey,
        },
        { now: () => 0 }
    );
    const req = createRequest({ ip: "192.0.2.1" });

    for (let attempt = 0; attempt < 20; attempt += 1) {
        // Successful responses and validation failures do not record a failure.
        assert.equal(invoke(limiter.middleware, req).nextCalled, true);
    }

    let credentialComparisons = 0;
    for (let attempt = 0; attempt < 11; attempt += 1) {
        const result = invoke(limiter.middleware, req);
        if (!result.nextCalled) {
            assert.equal(result.statusCode, 429);
            break;
        }

        credentialComparisons += 1;
        limiter.recordFailure(req);
    }

    assert.equal(credentialComparisons, 10);
    assert.equal(
        invoke(limiter.middleware, createRequest({ ip: "192.0.2.2" }))
            .nextCalled,
        true
    );
});

test("failed-login key is IP-only while owner verification combines user and IP", () => {
    assert.equal(
        requestIpKey(createRequest({ ip: "192.0.2.1", userId: "user-1" })),
        requestIpKey(createRequest({ ip: "192.0.2.1", userId: "user-2" }))
    );
    assert.notEqual(
        authenticatedUserAndIpKey(
            createRequest({ ip: "192.0.2.1", userId: "user-1" })
        ),
        authenticatedUserAndIpKey(
            createRequest({ ip: "192.0.2.1", userId: "user-2" })
        )
    );
});

test("IPv4-mapped IPv6 addresses use the same key as their IPv4 address", () => {
    assert.equal(clientIpKey("::ffff:192.0.2.1"), clientIpKey("192.0.2.1"));
});
