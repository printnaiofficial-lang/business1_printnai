import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { AddressInfo } from "node:net";
import express from "express";
import mongoose from "mongoose";
import { test } from "node:test";
import { connectDatabase } from "../database.js";
import { createToken } from "../auth.js";
import { Order } from "../models/Order.js";
import { Shop } from "../models/Shop.js";
import { User } from "../models/User.js";
import { assertSecurityTestEnvironment } from "../utils/securityTestEnvironment.js";

const DATABASE = "printnai_security_test";

function canonical(value: any): any {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") {
        return Object.fromEntries(
            Object.keys(value).sort().map((key) => [key, canonical(value[key])]),
        );
    }
    return value;
}

test("atomic customer quote and shop fulfillment transitions persist safely in isolated MongoDB", { timeout: 90_000 }, async (t) => {
    assertSecurityTestEnvironment();
    const [{ default: ordersRouter }, { default: shopRouter }] = await Promise.all([
        import("./orders.js"),
        import("./shop.js"),
    ]);

    await connectDatabase();

    const collection = Order.collection;
    const runId = randomUUID();
    const customerIds = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    const ownerIds = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    const shopIds = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    const orderIds = Array.from({ length: 13 }, () => new mongoose.Types.ObjectId());
    const emails = [
        `transition-${runId}-customer-a@example.test`,
        `transition-${runId}-customer-b@example.test`,
        `transition-${runId}-owner-a@example.test`,
        `transition-${runId}-owner-b@example.test`,
    ];
    let fixturesStarted = false;
    let server: import("node:http").Server | undefined;
    let cleanupSideEffects = 0;
    let baselineCount: number | undefined;
    let indexBaseline: any[] | undefined;
    const originalUpdateOneDescriptor = Object.getOwnPropertyDescriptor(Order, "updateOne");
    const originalUpdateOne = Order.updateOne;
    const restoreUpdateOne = () => {
        if (originalUpdateOneDescriptor) Object.defineProperty(Order, "updateOne", originalUpdateOneDescriptor);
        else Order.updateOne = originalUpdateOne;
    };

    t.after(async () => {
        const cleanupErrors: Error[] = [];
        restoreUpdateOne();
        if (server?.listening) {
            try {
                await new Promise<void>((resolve, reject) => server!.close((error?: Error) => error ? reject(error) : resolve()));
            } catch (error) { cleanupErrors.push(error instanceof Error ? error : new Error(String(error))); }
        }
        if (fixturesStarted && mongoose.connection.readyState === 1) {
            try {
                await Order.deleteMany({ _id: { $in: orderIds }, customer_id: { $in: customerIds } });
                await Shop.deleteMany({ _id: { $in: shopIds }, owner_id: { $in: ownerIds } });
                await User.deleteMany({ _id: { $in: [...customerIds, ...ownerIds] }, email: { $in: emails } });
                assert.equal(await Order.countDocuments({ _id: { $in: orderIds } }), 0);
                assert.equal(await Shop.countDocuments({ _id: { $in: shopIds } }), 0);
                assert.equal(await User.countDocuments({ _id: { $in: [...customerIds, ...ownerIds] } }), 0);
                if (baselineCount !== undefined) {
                    assert.equal(await collection.countDocuments({}), baselineCount, "orders count did not return to its baseline");
                }
                if (indexBaseline !== undefined) {
                    assert.deepEqual(canonical(await collection.listIndexes().toArray()), indexBaseline, "orders indexes changed during test");
                }
                console.log("PASS cleanup removed only run-owned fixtures; order baseline restored");
            } catch (error) { cleanupErrors.push(error instanceof Error ? error : new Error(String(error))); }
        }
        try { await mongoose.disconnect(); }
        catch (error) { cleanupErrors.push(error instanceof Error ? error : new Error(String(error))); }
        if (cleanupErrors.length) throw new AggregateError(cleanupErrors, "Order transition integration cleanup failed");
    });

    assert.equal(mongoose.connection.host, "127.0.0.1");
    assert.equal(mongoose.connection.port, 27018);
    assert.equal(mongoose.connection.db?.databaseName, DATABASE);
    console.log("PASS MongoDB connection verified at 127.0.0.1:27018/printnai_security_test");

    const existingCollection = await mongoose.connection.db!.listCollections({ name: "orders" }).toArray();
    assert.ok(existingCollection.length <= 1, "Unexpected duplicate orders collection metadata");
    if (existingCollection.length === 1) {
        baselineCount = await collection.countDocuments({});
        indexBaseline = canonical(await collection.listIndexes().toArray());
    } else {
        baselineCount = 0;
    }
    console.log(`PASS captured orders collection baseline (${baselineCount} documents; ${indexBaseline?.length ?? 0} indexes)`);

    assert.equal(await User.countDocuments({ _id: { $in: [...customerIds, ...ownerIds] } }), 0);
    assert.equal(await Shop.countDocuments({ _id: { $in: shopIds } }), 0);
    assert.equal(await collection.countDocuments({ _id: { $in: orderIds } }), 0);
    fixturesStarted = true;
    await User.create([
        { _id: customerIds[0], name: "Transition Customer A", email: emails[0], passwordHash: "integration-only", role: "customer", isActive: true },
        { _id: customerIds[1], name: "Transition Customer B", email: emails[1], passwordHash: "integration-only", role: "customer", isActive: true },
        { _id: ownerIds[0], name: "Transition Shop Owner A", email: emails[2], passwordHash: "integration-only", role: "shop_owner", isActive: true },
        { _id: ownerIds[1], name: "Transition Shop Owner B", email: emails[3], passwordHash: "integration-only", role: "shop_owner", isActive: true },
    ]);
    await Shop.create([
        { _id: shopIds[0], owner_id: ownerIds[0], name: `Transition Shop A ${runId}`, address: "Isolated test address A", approvalStatus: "approved", is_open: true },
        { _id: shopIds[1], owner_id: ownerIds[1], name: `Transition Shop B ${runId}`, address: "Isolated test address B", approvalStatus: "approved", is_open: true },
    ]);

    const seedOrder = (index: number, status: string, paymentStatus: string, overrides: Record<string, unknown> = {}) => ({
        _id: orderIds[index],
        order_number: `TRANSITION-${runId}-${index}`,
        customer_id: customerIds[index % 2],
        shop_id: shopIds[index === 5 ? 1 : 0],
        file_name: "isolated-test.pdf",
        file_path: `security-test-only/${runId}/fixture-${index}.pdf`,
        file_type: "application/pdf",
        file_size: 100,
        total_pages: 1,
        copies: 1,
        paper_size: "A4",
        sides: "single",
        price_estimate: 10,
        final_price: 10,
        status,
        estimate_status: "sent",
        payment_status: paymentStatus,
        ...overrides,
    });
    await Promise.all([
        seedOrder(0, "placed", "not_submitted"),
        seedOrder(1, "accepted", "verified"),
        seedOrder(2, "ready", "verified"),
        seedOrder(3, "confirmed", "not_submitted"),
        seedOrder(4, "confirmed", "verified"),
        seedOrder(5, "confirmed", "verified"),
        seedOrder(6, "printing", "verified"),
        seedOrder(7, "placed", "not_submitted", { estimate_status: "pending", final_price: undefined, estimated_time_minutes: undefined, estimate_note: undefined }),
        seedOrder(8, "placed", "not_submitted", { estimate_status: "pending", final_price: undefined, estimated_time_minutes: undefined, estimate_note: undefined }),
        seedOrder(9, "placed", "not_submitted", { estimate_status: "pending", final_price: undefined, estimated_time_minutes: undefined, estimate_note: undefined }),
        seedOrder(10, "placed", "not_submitted", { estimate_status: "pending", final_price: undefined, estimated_time_minutes: undefined, estimate_note: undefined }),
        seedOrder(11, "placed", "not_submitted", { estimate_status: "pending", final_price: undefined, estimated_time_minutes: undefined, estimate_note: undefined }),
        seedOrder(12, "placed", "not_submitted", { estimate_status: "pending", final_price: undefined, estimated_time_minutes: undefined, estimate_note: undefined }),
    ].map((order) => Order.create(order as any)));

    const app = express();
    app.use(express.json());
    let socketEventAttempts = 0;
    app.set("io", {
        in: () => ({ fetchSockets: async () => { socketEventAttempts += 1; return []; } }),
    });
    app.use("/api/orders", ordersRouter);
    app.use("/api/shop", shopRouter);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${address.port}`;
    const customerTokens = customerIds.map((id) => createToken(id.toString(), "customer"));
    const ownerTokens = ownerIds.map((id) => createToken(id.toString(), "shop_owner"));
    const request = async (path: string, token: string, body: unknown) => {
        const response = await fetch(`${base}${path}`, {
            method: "PATCH",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify(body),
        });
        return { status: response.status, body: await response.json() as Record<string, any> };
    };
    const quotePath = (index: number) => `/api/orders/${orderIds[index]}/quote-response`;
    const shopQuotePath = (index: number) => `/api/shop/orders/${orderIds[index]}/quote`;
    const statusPath = (index: number) => `/api/shop/orders/${orderIds[index]}/status`;

    await t.test("accept versus reject uses MongoDB compare-and-set; one decision wins", async () => {
        const results = await Promise.all([
            request(quotePath(0), customerTokens[0]!, { decision: "accept" }),
            request(quotePath(0), customerTokens[0]!, { decision: "reject" }),
        ]);
        assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
        const saved = await Order.findById(orderIds[0]).lean();
        assert.ok(saved?.status === "awaiting_payment" || saved?.status === "rejected");
        assert.equal(saved?.accepted_at instanceof Date, saved?.status === "awaiting_payment");
        console.log(`PASS two concurrent quote decisions; persisted winner=${saved?.status}`);
    });

    await t.test("quote exact retry returns 200 without a second event or timestamp write", async () => {
        const saved = await Order.findById(orderIds[0]).lean();
        assert.ok(saved?.status === "awaiting_payment" || saved?.status === "rejected");
        const decision = saved.status === "awaiting_payment" ? "accept" : "reject";
        const eventsBefore = socketEventAttempts;
        const retry = await request(quotePath(0), customerTokens[0]!, { decision });
        assert.equal(retry.status, 200);
        assert.equal(socketEventAttempts, eventsBefore);
        const after = await Order.findById(orderIds[0]).lean();
        assert.equal(after?.status, saved.status);
        assert.equal(after?.accepted_at?.getTime(), saved.accepted_at?.getTime());
    });

    const observeQuoteWrites = () => {
        let attempts = 0;
        let winners = 0;
        const descriptor = Object.getOwnPropertyDescriptor(Order, "findOneAndUpdate");
        const original = Order.findOneAndUpdate.bind(Order);
        Order.findOneAndUpdate = (async (...args: any[]) => {
            attempts += 1;
            const result = await (original as any)(...args);
            if (result) winners += 1;
            return result;
        }) as typeof Order.findOneAndUpdate;
        return {
            counts: () => ({ attempts, winners }),
            restore: () => {
                if (descriptor) Object.defineProperty(Order, "findOneAndUpdate", descriptor);
                else Order.findOneAndUpdate = original as typeof Order.findOneAndUpdate;
            },
        };
    };
    const quotePayload = (price: number, estimatedTimeMinutes: number, note: string) => ({ price, estimatedTimeMinutes, note });

    await t.test("different simultaneous shop quotes have one persisted winner and one notification", async () => {
        const eventsBefore = socketEventAttempts;
        const writes = observeQuoteWrites();
        try {
            const results = await Promise.all([
                request(shopQuotePath(7), ownerTokens[0]!, quotePayload(125, 30, "first")),
                request(shopQuotePath(7), ownerTokens[0]!, quotePayload(200, 60, "second")),
            ]);
            assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
            assert.deepEqual(writes.counts(), { attempts: 2, winners: 1 });
            assert.equal(socketEventAttempts - eventsBefore, 1);
            const saved = await Order.findById(orderIds[7]).lean();
            assert.equal(saved?.estimate_status, "sent");
            assert.ok(
                (saved?.final_price === 125 && saved.estimated_time_minutes === 30 && saved.estimate_note === "first") ||
                (saved?.final_price === 200 && saved.estimated_time_minutes === 60 && saved.estimate_note === "second"),
            );
        } finally { writes.restore(); }
    });

    await t.test("identical simultaneous shop quotes both succeed with one persisted update and event", async () => {
        const eventsBefore = socketEventAttempts;
        const writes = observeQuoteWrites();
        try {
            const results = await Promise.all([
                request(shopQuotePath(8), ownerTokens[0]!, quotePayload(135, 1440, "  same quote  ")),
                request(shopQuotePath(8), ownerTokens[0]!, quotePayload(135, 1440, "same quote")),
            ]);
            assert.deepEqual(results.map((result) => result.status), [200, 200]);
            assert.deepEqual(writes.counts(), { attempts: 2, winners: 1 });
            assert.equal(socketEventAttempts - eventsBefore, 1);
            const saved = await Order.findById(orderIds[8]).lean();
            assert.equal(saved?.estimate_status, "sent");
            assert.equal(saved?.final_price, 135);
            assert.equal(saved?.estimated_time_minutes, 1440);
            assert.equal(saved?.estimate_note, "same quote");
        } finally { writes.restore(); }
    });

    await t.test("retry after a discarded response returns the original quote without another event", async () => {
        const payload = quotePayload(150, 45, "  persisted once  ");
        const eventsBefore = socketEventAttempts;
        const first = await request(shopQuotePath(9), ownerTokens[0]!, payload);
        assert.equal(first.status, 200);
        const firstSaved = await Order.findById(orderIds[9]).lean();
        const retry = await request(shopQuotePath(9), ownerTokens[0]!, quotePayload(150, 45, "persisted once"));
        assert.equal(retry.status, 200);
        assert.equal(socketEventAttempts - eventsBefore, 1);
        const afterRetry = await Order.findById(orderIds[9]).lean();
        assert.equal(afterRetry?.final_price, firstSaved?.final_price);
        assert.equal(afterRetry?.estimated_time_minutes, firstSaved?.estimated_time_minutes);
        assert.equal(afterRetry?.estimate_note, firstSaved?.estimate_note);
    });

    await t.test("quote submission racing customer acceptance serializes on the persisted sent quote", async () => {
        const eventsBefore = socketEventAttempts;
        const results = await Promise.all([
            request(shopQuotePath(10), ownerTokens[0]!, quotePayload(160, 20, "accept race")),
            request(quotePath(10), customerTokens[0]!, { decision: "accept" }),
        ]);
        assert.equal(results[0]?.status, 200);
        assert.ok(results[1]?.status === 200 || results[1]?.status === 409);
        const saved = await Order.findById(orderIds[10]).lean();
        assert.equal(saved?.estimate_status, "sent");
        assert.equal(saved?.final_price, 160);
        assert.ok(saved?.status === "placed" || saved?.status === "awaiting_payment");
        assert.equal(saved?.status === "awaiting_payment", results[1]?.status === 200);
        assert.equal(socketEventAttempts - eventsBefore, 1 + (results[1]?.status === 200 ? 1 : 0));
    });

    await t.test("quote submission racing customer rejection preserves the quote and valid final status", async () => {
        const eventsBefore = socketEventAttempts;
        const results = await Promise.all([
            request(shopQuotePath(11), ownerTokens[0]!, quotePayload(175, 25, "reject race")),
            request(quotePath(11), customerTokens[1]!, { decision: "reject" }),
        ]);
        assert.equal(results[0]?.status, 200);
        assert.ok(results[1]?.status === 200 || results[1]?.status === 409);
        const saved = await Order.findById(orderIds[11]).lean();
        assert.equal(saved?.estimate_status, "sent");
        assert.equal(saved?.final_price, 175);
        assert.ok(saved?.status === "placed" || saved?.status === "rejected");
        assert.equal(saved?.status === "rejected", results[1]?.status === 200);
        assert.equal(socketEventAttempts - eventsBefore, 1 + (results[1]?.status === 200 ? 1 : 0));
    });

    await t.test("quote route rejects an unauthorized customer and a different shop owner", async () => {
        const unauthorized = await request(shopQuotePath(12), customerTokens[0]!, quotePayload(190, 15, "unauthorized"));
        assert.equal(unauthorized.status, 403);
        const wrongShop = await request(shopQuotePath(12), ownerTokens[1]!, quotePayload(190, 15, "wrong shop"));
        assert.equal(wrongShop.status, 404);
        const saved = await Order.findById(orderIds[12]).lean();
        assert.equal(saved?.estimate_status, "pending");
        assert.equal(saved?.final_price, undefined);
    });

    await t.test("competing shop transitions persist one winner and loser conflicts", async () => {
        const results = await Promise.all([
            request(statusPath(1), ownerTokens[0]!, { status: "printing" }),
            request(statusPath(1), ownerTokens[0]!, { status: "failed" }),
        ]);
        assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
        const saved = await Order.findById(orderIds[1]).lean();
        assert.ok(saved?.status === "printing" || saved?.status === "failed");
        console.log(`PASS two concurrent shop transitions; persisted winner=${saved?.status}`);
    });

    await t.test("identical concurrent collection retries run cleanup and notification once", async () => {
        const beforeEvents = socketEventAttempts;
        const originalDescriptor = Object.getOwnPropertyDescriptor(Order, "updateOne");
        const original = Order.updateOne.bind(Order);
        Order.updateOne = ((...args: any[]) => {
            cleanupSideEffects += 1;
            return (original as any)(...args);
        }) as typeof Order.updateOne;
        try {
            const results = await Promise.all([
                request(statusPath(2), ownerTokens[0]!, { status: "collected" }),
                request(statusPath(2), ownerTokens[0]!, { status: "collected" }),
            ]);
            assert.deepEqual(results.map((result) => result.status), [200, 200]);
            const saved = await Order.findById(orderIds[2]).lean();
            assert.equal(saved?.status, "collected");
            assert.equal(saved?.file_path, undefined);
            assert.equal(cleanupSideEffects, 1);
            assert.equal(socketEventAttempts - beforeEvents, 1);
        } finally {
            if (originalDescriptor) Object.defineProperty(Order, "updateOne", originalDescriptor);
            else Order.updateOne = original as typeof Order.updateOne;
        }
        console.log("PASS identical concurrent transition persisted once; cleanup and event ran once");
    });

    await t.test("unverified payment blocks fulfillment; verified payment permits it and persists acceptance time", async () => {
        const blocked = await request(statusPath(3), ownerTokens[0]!, { status: "accepted" });
        assert.equal(blocked.status, 409);
        assert.equal((await Order.findById(orderIds[3]).lean())?.status, "confirmed");

        const allowed = await request(statusPath(4), ownerTokens[0]!, { status: "accepted" });
        assert.equal(allowed.status, 200);
        const saved = await Order.findById(orderIds[4]).lean();
        assert.equal(saved?.status, "accepted");
        assert.ok(saved?.accepted_at instanceof Date);
    });

    await t.test("ready timestamp persists atomically with printing to ready", async () => {
        const response = await request(statusPath(6), ownerTokens[0]!, { status: "ready" });
        assert.equal(response.status, 200);
        const saved = await Order.findById(orderIds[6]).lean();
        assert.equal(saved?.status, "ready");
        assert.ok(saved?.completed_at instanceof Date);
    });

    await t.test("wrong assigned shop owner receives not found and leaves order unchanged", async () => {
        const response = await request(statusPath(5), ownerTokens[0]!, { status: "accepted" });
        assert.equal(response.status, 404);
        const saved = await Order.findById(orderIds[5]).lean();
        assert.equal(saved?.status, "confirmed");
    });
});
