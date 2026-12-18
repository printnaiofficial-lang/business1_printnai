import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import mongoose from "mongoose";
import type { NextFunction, RequestHandler, Response } from "express";

const originalEnvironment = {
    JWT_SECRET: process.env.JWT_SECRET,
    NODE_ENV: process.env.NODE_ENV,
    RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET,
};
process.env.JWT_SECRET = randomBytes(32).toString("base64url");
process.env.NODE_ENV = "development";
process.env.RAZORPAY_KEY_ID = randomBytes(12).toString("hex");
process.env.RAZORPAY_KEY_SECRET = randomBytes(32).toString("base64url");

const [{ default: shopRouter }, { Order }, { Shop }] = await Promise.all([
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

function quoteHandler(): RequestHandler {
    const route = (shopRouter as RouterLike).stack.find((layer) =>
        layer.route?.path === "/orders/:orderId/quote" && layer.route.methods?.patch
    )?.route;
    assert.ok(route, "Expected PATCH /orders/:orderId/quote");
    const handler = route.stack.at(-1)?.handle;
    assert.ok(handler);
    return handler;
}

class TestResponse {
    statusCode = 200;
    body: any;
    status(code: number) { this.statusCode = code; return this; }
    json(body: unknown) { this.body = body; return this; }
}

const orderId = new mongoose.Types.ObjectId();
const shopId = new mongoose.Types.ObjectId();
const ownerId = new mongoose.Types.ObjectId().toString();

function makeOrder(overrides: Record<string, unknown> = {}) {
    return {
        _id: orderId,
        shop_id: shopId,
        order_number: "PN-QUOTE-1",
        status: "placed",
        estimate_status: "pending",
        final_price: undefined,
        estimated_time_minutes: undefined,
        estimate_note: undefined,
        ...overrides,
    } as any;
}

function installMocks(
    initial: ReturnType<typeof makeOrder>,
    options: { shopExists?: boolean; orderExists?: boolean } = {},
) {
    let state = { ...initial };
    let shopLookups = 0;
    let orderReads = 0;
    let updateAttempts = 0;
    let successfulUpdates = 0;
    const filters: any[] = [];
    const updates: any[] = [];
    const updateOptions: any[] = [];
    const originals = [
        [Shop, "findOne", Shop.findOne],
        [Order, "findOne", Order.findOne],
        [Order, "findOneAndUpdate", Order.findOneAndUpdate],
    ] as const;

    Shop.findOne = (async (filter: any) => {
        shopLookups += 1;
        assert.equal(filter.owner_id, ownerId);
        return options.shopExists === false ? null : { _id: shopId };
    }) as typeof Shop.findOne;
    Order.findOne = (async (filter: any) => {
        orderReads += 1;
        if (options.orderExists === false || !state._id.equals(filter._id) || !state.shop_id.equals(filter.shop_id)) return null;
        return { ...state };
    }) as typeof Order.findOne;
    Order.findOneAndUpdate = (async (filter: any, update: any, opts: any) => {
        updateAttempts += 1;
        filters.push(filter);
        updates.push(update);
        updateOptions.push(opts);
        if (
            options.orderExists === false ||
            !state._id.equals(filter._id) ||
            !state.shop_id.equals(filter.shop_id) ||
            state.status !== filter.status ||
            state.estimate_status !== filter.estimate_status
        ) return null;
        state = { ...state, ...update.$set };
        successfulUpdates += 1;
        return { ...state };
    }) as typeof Order.findOneAndUpdate;

    return {
        state: () => state,
        shopLookups: () => shopLookups,
        orderReads: () => orderReads,
        updateAttempts: () => updateAttempts,
        successfulUpdates: () => successfulUpdates,
        filters,
        updates,
        updateOptions,
        restore: () => {
            for (const [target, key, original] of originals) {
                (target as any)[key] = original;
            }
        },
    };
}

function socketProbe() {
    let attempts = 0;
    return {
        io: { in: () => ({ fetchSockets: async () => { attempts += 1; return []; } }) },
        attempts: () => attempts,
    };
}

async function callQuote(
    body: unknown,
    options: { role?: string; userId?: string; orderId?: string; io?: unknown } = {},
) {
    const response = new TestResponse();
    await Promise.resolve(quoteHandler()(
        {
            params: { orderId: options.orderId ?? orderId.toString() },
            body,
            user: { role: options.role ?? "shop_owner", userId: options.userId ?? ownerId },
            app: { get: (key: string) => key === "io" ? options.io : undefined },
        } as never,
        response as unknown as Response,
        (() => undefined) as NextFunction,
    ));
    return response;
}

const validQuote = { price: 125.5, estimatedTimeMinutes: 1440, note: "  Ready soon  " };

test("shop owner quote submission atomically persists normalized quote and preserves response contract", async () => {
    const mocks = installMocks(makeOrder());
    const socket = socketProbe();
    try {
        const response = await callQuote(validQuote, { io: socket.io });
        assert.equal(response.statusCode, 200);
        assert.deepEqual(mocks.state(), makeOrder({
            final_price: 125.5,
            estimated_time_minutes: 1440,
            estimate_note: "Ready soon",
            estimate_status: "sent",
        }));
        assert.equal(mocks.updateAttempts(), 1);
        assert.equal(mocks.successfulUpdates(), 1);
        assert.deepEqual(mocks.filters[0], {
            _id: orderId.toString(), shop_id: shopId, status: "placed", estimate_status: "pending",
        });
        assert.deepEqual(mocks.updates[0].$set, {
            final_price: 125.5,
            estimated_time_minutes: 1440,
            estimate_note: "Ready soon",
            estimate_status: "sent",
        });
        assert.equal(mocks.updateOptions[0].runValidators, true);
        assert.equal(mocks.updateOptions[0].returnDocument, "after");
        assert.equal(socket.attempts(), 1);
        assert.equal(response.body.order.status, "placed");
        assert.equal(response.body.order.estimateStatus, "sent");
        assert.equal(response.body.order.estimatedTimeMinutes, 1440);
    } finally { mocks.restore(); }
});

test("only authenticated shop owners may submit quotes", async () => {
    for (const role of ["shop_staff", "customer", "admin"]) {
        const mocks = installMocks(makeOrder());
        try {
            const response = await callQuote(validQuote, { role });
            assert.equal(response.statusCode, 403, role);
            assert.equal(mocks.shopLookups(), 0);
            assert.equal(mocks.updateAttempts(), 0);
        } finally { mocks.restore(); }
    }
});

test("invalid order IDs, wrong shops, missing orders, and stale submissions return safe errors", async () => {
    let mocks = installMocks(makeOrder());
    try {
        assert.equal((await callQuote(validQuote, { orderId: "invalid" })).statusCode, 400);
        assert.equal(mocks.shopLookups(), 0);
    } finally { mocks.restore(); }

    mocks = installMocks(makeOrder(), { shopExists: false });
    try { assert.equal((await callQuote(validQuote)).statusCode, 404); }
    finally { mocks.restore(); }

    mocks = installMocks(makeOrder(), { orderExists: false });
    try { assert.equal((await callQuote(validQuote)).statusCode, 404); }
    finally { mocks.restore(); }

    mocks = installMocks(makeOrder({ estimate_status: "sent", final_price: 50, estimated_time_minutes: 5, estimate_note: "old" }));
    try { assert.equal((await callQuote(validQuote)).statusCode, 409); }
    finally { mocks.restore(); }
});

test("quote payload validation rejects coercion, invalid ranges, and long notes before database access", async () => {
    const invalidBodies = [
        { ...validQuote, price: 0 },
        { ...validQuote, price: "12" },
        { ...validQuote, price: true },
        { ...validQuote, price: Number.NaN },
        { ...validQuote, price: Number.POSITIVE_INFINITY },
        { ...validQuote, estimatedTimeMinutes: 0 },
        { ...validQuote, estimatedTimeMinutes: 1441 },
        { ...validQuote, estimatedTimeMinutes: 1.5 },
        { ...validQuote, estimatedTimeMinutes: "60" },
        { ...validQuote, estimatedTimeMinutes: false },
        { ...validQuote, estimatedTimeMinutes: Number.NaN },
        { ...validQuote, estimatedTimeMinutes: Number.POSITIVE_INFINITY },
        { ...validQuote, note: "x".repeat(301) },
        { ...validQuote, note: null },
    ];
    for (const body of invalidBodies) {
        const mocks = installMocks(makeOrder());
        try {
            assert.equal((await callQuote(body)).statusCode, 400);
            assert.equal(mocks.shopLookups(), 0);
            assert.equal(mocks.updateAttempts(), 0);
        } finally { mocks.restore(); }
    }
});

test("exact normalized retries succeed without another update or notification; changed quotes conflict", async () => {
    const mocks = installMocks(makeOrder());
    const socket = socketProbe();
    try {
        const first = await callQuote(validQuote, { io: socket.io });
        assert.equal(first.statusCode, 200);
        const persisted = { ...mocks.state() };
        const retry = await callQuote({ price: 125.5, estimatedTimeMinutes: 1440, note: "Ready soon" }, { io: socket.io });
        assert.equal(retry.statusCode, 200);
        assert.deepEqual(mocks.state(), persisted);
        assert.equal(mocks.updateAttempts(), 2);
        assert.equal(mocks.successfulUpdates(), 1);
        assert.equal(socket.attempts(), 1);

        const conflict = await callQuote({ ...validQuote, price: 126 }, { io: socket.io });
        assert.equal(conflict.statusCode, 409);
        assert.deepEqual(mocks.state(), persisted);
        assert.equal(socket.attempts(), 1);
    } finally { mocks.restore(); }
});

test("simultaneous different quotes have one atomic winner and one notification", async () => {
    const mocks = installMocks(makeOrder());
    const socket = socketProbe();
    try {
        const results = await Promise.all([
            callQuote(validQuote, { io: socket.io }),
            callQuote({ price: 200, estimatedTimeMinutes: 30, note: "Other quote" }, { io: socket.io }),
        ]);
        assert.deepEqual(results.map((result) => result.statusCode).sort(), [200, 409]);
        assert.equal(mocks.successfulUpdates(), 1);
        assert.equal(mocks.state().estimate_status, "sent");
        assert.equal(socket.attempts(), 1);
    } finally { mocks.restore(); }
});
