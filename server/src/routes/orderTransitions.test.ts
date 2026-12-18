import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import type { NextFunction, RequestHandler, Response } from "express";

const originalEnvironment = {
    JWT_SECRET: process.env.JWT_SECRET,
    NODE_ENV: process.env.NODE_ENV,
    RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET,
    SECURITY_TEST_ENABLED: process.env.SECURITY_TEST_ENABLED,
};
process.env.JWT_SECRET = randomBytes(32).toString("base64url");
process.env.NODE_ENV = "development";
process.env.RAZORPAY_KEY_ID = randomBytes(12).toString("hex");
process.env.RAZORPAY_KEY_SECRET = randomBytes(32).toString("base64url");
delete process.env.SECURITY_TEST_ENABLED;

const [{ default: ordersRouter }, { default: shopRouter }, { Order }, { Shop }] =
    await Promise.all([
        import("./orders.js"),
        import("./shop.js"),
        import("../models/Order.js"),
        import("../models/Shop.js"),
    ]);

after(() => {
    for (const [name, value] of Object.entries(originalEnvironment)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
});

type Route = { path: string; methods?: Record<string, boolean>; stack: Array<{ handle: RequestHandler }> };
type RouterLike = { stack: Array<{ route?: Route }> };

function routeHandler(router: object, path: string, method: string): RequestHandler {
    const route = (router as RouterLike).stack.find((layer) =>
        layer.route?.path === path && layer.route.methods?.[method]
    )?.route;
    assert.ok(route, `Expected ${method.toUpperCase()} ${path}`);
    const handler = route.stack.at(-1)?.handle;
    assert.ok(handler);
    return handler;
}

class TestResponse {
    statusCode = 200;
    body: unknown;
    status(code: number) { this.statusCode = code; return this; }
    json(body: unknown) { this.body = body; return this; }
}

async function call(
    router: object,
    path: string,
    method: string,
    request: Record<string, any>,
): Promise<TestResponse> {
    const response = new TestResponse();
    await Promise.resolve(routeHandler(router, path, method)(
        request as never,
        response as unknown as Response,
        (() => undefined) as NextFunction,
    ));
    return response;
}

function replaceMethod(target: object, key: string, replacement: unknown): () => void {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, writable: true, value: replacement });
    return () => {
        if (descriptor) Object.defineProperty(target, key, descriptor);
        else Reflect.deleteProperty(target, key);
    };
}

const orderId = "507f1f77bcf86cd799439011";
const customerId = "customer-1";
const ownerId = "owner-1";
const shopId = "shop-1";
const shop = { _id: { toString: () => shopId } };

function makeOrder(overrides: Record<string, unknown> = {}) {
    return {
        _id: { toString: () => orderId },
        order_number: "PN-TRANSITION-1",
        customer_id: customerId,
        shop_id: shop._id,
        status: "placed",
        estimate_status: "sent",
        final_price: 125,
        estimated_time_minutes: 10,
        estimate_note: "Ready soon",
        payment_status: "not_submitted",
        total_pages: 2,
        copies: 1,
        paper_size: "A4",
        sides: "single",
        pageSelection: "all",
        customPages: "",
        colorPages: "",
        bwPages: "",
        pagesPerSide: 1,
        accepted_at: undefined,
        completed_at: undefined,
        file_name: "document.pdf",
        file_path: "",
        file_id: undefined,
        ...overrides,
    } as any;
}

function socketProbe() {
    let attempts = 0;
    const io = {
        in: () => ({ fetchSockets: async () => { attempts += 1; return []; } }),
    };
    return { io, attempts: () => attempts };
}

function installQuoteMocks(initial: ReturnType<typeof makeOrder>) {
    let state = { ...initial };
    const filters: any[] = [];
    let writes = 0;
    const restores = [
        replaceMethod(Order, "findOne", async (filter: any) =>
            filter.customer_id === state.customer_id ? { ...state } : null),
        replaceMethod(Order, "findOneAndUpdate", async (filter: any, update: any) => {
            filters.push(filter);
            writes += 1;
            if (
                state._id.toString() !== filter._id ||
                state.customer_id !== filter.customer_id ||
                state.status !== filter.status ||
                state.estimate_status !== filter.estimate_status
            ) return null;
            state = { ...state, ...update.$set };
            return { ...state };
        }),
    ];
    return { state: () => state, filters, writes: () => writes, restore: () => restores.reverse().forEach((restore) => restore()) };
}

function installShopMocks(initial: ReturnType<typeof makeOrder>, options: { ownerExists?: boolean } = {}) {
    let state = { ...initial };
    const filters: any[] = [];
    let writes = 0;
    let cleanupWrites = 0;
    const restores = [
        replaceMethod(Shop, "findOne", async (filter: any) =>
            options.ownerExists === false || filter.owner_id !== ownerId ? null : shop),
        replaceMethod(Order, "findOne", async (filter: any) => {
            if (filter._id !== orderId || filter.shop_id !== shop._id || state.shop_id !== filter.shop_id) return null;
            return { ...state };
        }),
        replaceMethod(Order, "findOneAndUpdate", async (filter: any, update: any) => {
            filters.push(filter);
            writes += 1;
            if (
                state._id.toString() !== filter._id ||
                state.shop_id !== filter.shop_id ||
                state.status !== filter.status ||
                (filter.payment_status && state.payment_status !== filter.payment_status)
            ) return null;
            state = { ...state, ...update.$set };
            return { ...state };
        }),
        replaceMethod(Order, "updateOne", async () => { cleanupWrites += 1; return { matchedCount: 1 }; }),
        replaceMethod(Order, "countDocuments", async () => 0),
    ];
    return {
        state: () => state,
        filters,
        writes: () => writes,
        cleanupWrites: () => cleanupWrites,
        restore: () => restores.reverse().forEach((restore) => restore()),
    };
}

function quoteRequest(decision: "accept" | "reject", role = "customer", userId = customerId, io?: unknown) {
    return {
        params: { orderId },
        body: { decision },
        user: { userId, role },
        app: { get: (key: string) => key === "io" ? io : undefined },
    };
}

function shopRequest(status: string, io?: unknown, role = "shop_owner", userId = ownerId) {
    return {
        params: { orderId },
        body: { status },
        user: { userId, role },
        app: { get: (key: string) => key === "io" ? io : undefined },
    };
}

test("customer quote accept and reject each persist exactly one conditional decision", async (t) => {
    for (const decision of ["accept", "reject"] as const) {
        await t.test(decision, async () => {
            const mocks = installQuoteMocks(makeOrder());
            const socket = socketProbe();
            try {
                const response = await call(ordersRouter, "/:orderId/quote-response", "patch", quoteRequest(decision, "customer", customerId, socket.io));
                assert.equal(response.statusCode, 200);
                assert.equal(mocks.writes(), 1);
                assert.deepEqual(mocks.filters[0], {
                    _id: orderId,
                    customer_id: customerId,
                    status: "placed",
                    estimate_status: "sent",
                });
                assert.equal(mocks.state().status, decision === "accept" ? "awaiting_payment" : "rejected");
                if (decision === "accept") assert.ok(mocks.state().accepted_at instanceof Date);
                await new Promise((resolve) => setImmediate(resolve));
                assert.equal(socket.attempts(), 1);
            } finally {
                mocks.restore();
            }
        });
    }
});

test("simultaneous customer accept and reject have one winner; stale loser and exact retry do not emit", async () => {
    const mocks = installQuoteMocks(makeOrder());
    const acceptSocket = socketProbe();
    const rejectSocket = socketProbe();
    try {
        const [accept, reject] = await Promise.all([
            call(ordersRouter, "/:orderId/quote-response", "patch", quoteRequest("accept", "customer", customerId, acceptSocket.io)),
            call(ordersRouter, "/:orderId/quote-response", "patch", quoteRequest("reject", "customer", customerId, rejectSocket.io)),
        ]);
        assert.deepEqual([accept.statusCode, reject.statusCode].sort(), [200, 409]);
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(acceptSocket.attempts() + rejectSocket.attempts(), 1);

        const winner = mocks.state().status === "awaiting_payment" ? "accept" : "reject";
        const retrySocket = socketProbe();
        const retry = await call(ordersRouter, "/:orderId/quote-response", "patch", quoteRequest(winner, "customer", customerId, retrySocket.io));
        assert.equal(retry.statusCode, 200);
        assert.equal(mocks.writes(), 2); // loser CAS plus winning CAS; retry does not write
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(retrySocket.attempts(), 0);
    } finally {
        mocks.restore();
    }
});

test("quote response requires customer role and ownership", async () => {
    const mocks = installQuoteMocks(makeOrder());
    try {
        const wrongRole = await call(ordersRouter, "/:orderId/quote-response", "patch", quoteRequest("accept", "shop_owner", ownerId));
        assert.equal(wrongRole.statusCode, 403);
        const wrongCustomer = await call(ordersRouter, "/:orderId/quote-response", "patch", quoteRequest("accept", "customer", "other-customer"));
        assert.equal(wrongCustomer.statusCode, 404);
        assert.equal(mocks.writes(), 0);
    } finally {
        mocks.restore();
    }
});

test("shop route atomically covers each approved transition and only runs collection cleanup once", async (t) => {
    const cases = [
        ["placed", "rejected", "not_submitted"],
        ["pending", "rejected", "not_submitted"],
        ["confirmed", "accepted", "verified"],
        ["accepted", "printing", "verified"],
        ["accepted", "failed", "verified"],
        ["printing", "ready", "verified"],
        ["printing", "failed", "verified"],
        ["ready", "collected", "verified"],
    ] as const;
    for (const [from, to, paymentStatus] of cases) {
        await t.test(`${from} -> ${to}`, async () => {
            const mocks = installShopMocks(makeOrder({ status: from, payment_status: paymentStatus }));
            const socket = socketProbe();
            try {
                const response = await call(shopRouter, "/orders/:orderId/status", "patch", shopRequest(to, socket.io));
                assert.equal(response.statusCode, 200);
                assert.equal(mocks.state().status, to);
                assert.equal(mocks.writes(), 1);
                assert.deepEqual(mocks.filters[0], {
                    _id: orderId,
                    shop_id: shop._id,
                    status: from,
                    ...(paymentStatus === "verified" ? { payment_status: "verified" } : {}),
                });
                if (to === "accepted") assert.ok(mocks.state().accepted_at instanceof Date);
                if (to === "ready") assert.ok(mocks.state().completed_at instanceof Date);
                await new Promise((resolve) => setImmediate(resolve));
                assert.equal(socket.attempts(), 1);
                if (to === "collected") {
                    assert.equal(mocks.cleanupWrites(), 1);
                    const retry = await call(shopRouter, "/orders/:orderId/status", "patch", shopRequest(to, socket.io));
                    assert.equal(retry.statusCode, 200);
                    assert.equal(mocks.cleanupWrites(), 1);
                    assert.equal(mocks.writes(), 1);
                    await new Promise((resolve) => setImmediate(resolve));
                    assert.equal(socket.attempts(), 1);
                }
            } finally {
                mocks.restore();
            }
        });
    }
});

test("simultaneous shop transitions have one persisted winner and one socket event", async () => {
    const mocks = installShopMocks(makeOrder({ status: "accepted", payment_status: "verified" }));
    const printingSocket = socketProbe();
    const failedSocket = socketProbe();
    try {
        const [printing, failed] = await Promise.all([
            call(shopRouter, "/orders/:orderId/status", "patch", shopRequest("printing", printingSocket.io)),
            call(shopRouter, "/orders/:orderId/status", "patch", shopRequest("failed", failedSocket.io)),
        ]);
        assert.deepEqual([printing.statusCode, failed.statusCode].sort(), [200, 409]);
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(printingSocket.attempts() + failedSocket.attempts(), 1);
        assert.equal(mocks.writes(), 2);
    } finally {
        mocks.restore();
    }
});

test("simultaneous identical shop transitions persist once and emit once", async () => {
    const mocks = installShopMocks(makeOrder({ status: "accepted", payment_status: "verified" }));
    const firstSocket = socketProbe();
    const secondSocket = socketProbe();
    try {
        const responses = await Promise.all([
            call(shopRouter, "/orders/:orderId/status", "patch", shopRequest("printing", firstSocket.io)),
            call(shopRouter, "/orders/:orderId/status", "patch", shopRequest("printing", secondSocket.io)),
        ]);
        assert.deepEqual(responses.map((response) => response.statusCode), [200, 200]);
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(mocks.writes(), 2); // second conditional write loses; retry read is a no-op
        assert.equal(firstSocket.attempts() + secondSocket.attempts(), 1);
    } finally {
        mocks.restore();
    }
});

test("exact repeated shop transition is a no-op with no repeated event or cleanup", async () => {
    const mocks = installShopMocks(makeOrder({ status: "ready", payment_status: "verified" }));
    const socket = socketProbe();
    try {
        const response = await call(shopRouter, "/orders/:orderId/status", "patch", shopRequest("ready", socket.io));
        assert.equal(response.statusCode, 200);
        assert.equal(mocks.writes(), 0);
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(socket.attempts(), 0);
    } finally {
        mocks.restore();
    }
});

test("shop transition blocks unverified fulfillment, confirmed rejection, and wrong shop ownership", async () => {
    const unauthorized = installShopMocks(makeOrder({ status: "confirmed", payment_status: "verified" }));
    try {
        const response = await call(shopRouter, "/orders/:orderId/status", "patch", shopRequest("accepted", undefined, "customer", customerId));
        assert.equal(response.statusCode, 403);
        assert.equal(unauthorized.writes(), 0);
    } finally {
        unauthorized.restore();
    }

    const unverified = installShopMocks(makeOrder({ status: "confirmed", payment_status: "not_submitted" }));
    try {
        const response = await call(shopRouter, "/orders/:orderId/status", "patch", shopRequest("accepted"));
        assert.equal(response.statusCode, 409);
        assert.equal(unverified.writes(), 0);
    } finally {
        unverified.restore();
    }

    const rejection = installShopMocks(makeOrder({ status: "confirmed", payment_status: "verified" }));
    try {
        const response = await call(shopRouter, "/orders/:orderId/status", "patch", shopRequest("rejected"));
        assert.equal(response.statusCode, 400);
        assert.equal(rejection.writes(), 0);
    } finally {
        rejection.restore();
    }

    const wrongOwner = installShopMocks(makeOrder(), { ownerExists: false });
    try {
        const response = await call(shopRouter, "/orders/:orderId/status", "patch", shopRequest("rejected"));
        assert.equal(response.statusCode, 404);
        assert.equal(wrongOwner.writes(), 0);
    } finally {
        wrongOwner.restore();
    }

    const otherShopOrder = installShopMocks(makeOrder({ shop_id: { toString: () => "other-shop" } }));
    try {
        const response = await call(shopRouter, "/orders/:orderId/status", "patch", shopRequest("rejected"));
        assert.equal(response.statusCode, 404);
        assert.equal(otherShopOrder.writes(), 0);
    } finally {
        otherShopOrder.restore();
    }
});
