import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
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

async function assertRequiredOrderIndexes(collection: typeof Order.collection) {
    const indexes = await collection.listIndexes().toArray();
    const orderNumberIndex = indexes.find((entry) => entry.name === "order_number_1");
    assert.ok(
        orderNumberIndex?.unique === true &&
        orderNumberIndex.key.order_number === 1 &&
        Object.keys(orderNumberIndex.key).length === 1,
        "Physical order_number_1 must match the production Order schema.",
    );
    const utrIndex = indexes.find((entry) => entry.name === "payment_claims_utr_unique");
    assert.ok(
        utrIndex?.unique === true &&
        utrIndex.key["payment_claims.utr"] === 1 &&
        Object.keys(utrIndex.key).length === 1 &&
        utrIndex.partialFilterExpression?.["payment_claims.utr"]?.$type === "string",
        "Physical payment_claims_utr_unique must match the production Order schema.",
    );
}

test("direct UPI claim journey, duplicate protection, rejection retry and approval use isolated MongoDB", { timeout: 90_000 }, async (t) => {
    assertSecurityTestEnvironment();
    const [{ default: ordersRouter }, { default: shopsRouter }, { default: shopOrdersRouter }] = await Promise.all([import("./orders.js"), import("./shops.js"), import("./shop.js")]);
    await connectDatabase();

    let cleanupFixtures: () => Promise<void> = async () => {};
    t.after(async () => {
        const cleanupErrors: Error[] = [];
        try { await cleanupFixtures(); }
        catch (error) { cleanupErrors.push(error instanceof Error ? error : new Error(String(error))); }
        try { await mongoose.disconnect(); }
        catch (error) { cleanupErrors.push(error instanceof Error ? error : new Error(String(error))); }
        if (cleanupErrors.length) throw new AggregateError(cleanupErrors, "UPI integration cleanup failed");
    });

    assert.equal(mongoose.connection.host, "127.0.0.1");
    assert.equal(mongoose.connection.port, 27018);
    assert.equal(mongoose.connection.db?.databaseName, DATABASE);

    const collection = Order.collection;
    const baselineCount = await collection.countDocuments({});
    assert.equal(baselineCount, 0, "Refusing to modify a nonempty isolated orders collection");
    await Order.createIndexes();
    await assertRequiredOrderIndexes(collection);
    console.log("PASS isolated MongoDB has physical Order schema indexes for order number and UTR claims");

    const indexProbeIds = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    let indexProbeWritesStarted = false;

    const runId = randomUUID();
    const customerIds = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    const ownerId = new mongoose.Types.ObjectId();
    const shopId = new mongoose.Types.ObjectId();
    const orderIds = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    const emails = [`upi-${runId}-one@example.test`, `upi-${runId}-two@example.test`, `upi-${runId}-owner@example.test`];
    let fixturesStarted = false;
    let server: import("node:http").Server | undefined;

    cleanupFixtures = async () => {
        const cleanupErrors: Error[] = [];
        if (server?.listening) {
            try { await new Promise<void>((resolve, reject) => server!.close((error?: Error) => error ? reject(error) : resolve())); }
            catch (error) { cleanupErrors.push(error instanceof Error ? error : new Error(String(error))); }
        }
        if (fixturesStarted && mongoose.connection.readyState === 1) {
            try {
                await Order.deleteMany({ _id: { $in: orderIds }, customer_id: { $in: customerIds } });
                await Shop.deleteOne({ _id: shopId, owner_id: ownerId });
                await User.deleteMany({ _id: { $in: [...customerIds, ownerId] }, email: { $in: emails } });
                assert.equal(await Order.countDocuments({ _id: { $in: orderIds } }), 0);
                assert.equal(await collection.countDocuments({}), baselineCount);
                assert.equal(await Shop.countDocuments({ _id: shopId }), 0);
                assert.equal(await User.countDocuments({ _id: { $in: [...customerIds, ownerId] } }), 0);
                await assertRequiredOrderIndexes(collection);
                console.log("PASS cleanup removed only this test's orders, shop and users; both unique indexes remain");
            } catch (error) { cleanupErrors.push(error instanceof Error ? error : new Error(String(error))); }
        }
        if (indexProbeWritesStarted && mongoose.connection.readyState === 1) {
            try {
                await collection.deleteMany({ _id: { $in: indexProbeIds } });
                assert.equal(await collection.countDocuments({ _id: { $in: indexProbeIds } }), 0);
                assert.equal(await collection.countDocuments({}), baselineCount);
                console.log("PASS cleanup removed only unique-index probe documents");
            } catch (error) { cleanupErrors.push(error instanceof Error ? error : new Error(String(error))); }
        }
        if (cleanupErrors.length) throw new AggregateError(cleanupErrors, "UPI integration cleanup failed");
    };

    const probeUtr = `INDEX${randomUUID().replaceAll("-", "").slice(0, 20)}`.toUpperCase();
    const rawProbeOrder = (id: mongoose.Types.ObjectId, utr: string) => ({
        _id: id,
        order_number: `UPI-INDEX-${randomUUID()}`,
        customer_id: new mongoose.Types.ObjectId(),
        shop_id: new mongoose.Types.ObjectId(),
        payment_claims: [{ utr, submitted_at: new Date(), status: "pending_verification" }],
    });
    indexProbeWritesStarted = true;
    const duplicateProbe = await Promise.allSettled([
        collection.insertOne(rawProbeOrder(indexProbeIds[0]!, probeUtr)),
        collection.insertOne(rawProbeOrder(indexProbeIds[1]!, probeUtr)),
    ]);
    const probeSuccesses = duplicateProbe.filter((result) => result.status === "fulfilled");
    const probeFailures = duplicateProbe.filter((result) => result.status === "rejected");
    assert.equal(probeSuccesses.length, 1);
    assert.equal(probeFailures.length, 1);
    assert.equal((probeFailures[0] as PromiseRejectedResult).reason?.code, 11000);
    assert.equal(await collection.countDocuments({ "payment_claims.utr": probeUtr }), 1);
    await collection.insertOne(rawProbeOrder(indexProbeIds[2]!, `${probeUtr}X`));
    assert.equal(await collection.countDocuments({ "payment_claims.utr": `${probeUtr}X` }), 1);
    await collection.deleteMany({ _id: { $in: indexProbeIds } });
    indexProbeWritesStarted = false;
    assert.equal(await collection.countDocuments({}), baselineCount);
    console.log("PASS concurrent duplicate UTR inserts yielded one success and MongoDB E11000; a distinct UTR succeeded");

    assert.equal(await User.countDocuments({ _id: { $in: [...customerIds, ownerId] } }), 0);
    assert.equal(await Shop.countDocuments({ _id: shopId }), 0);
    fixturesStarted = true;
    await User.create([
        { _id: customerIds[0], name: "Test Customer One", email: emails[0], passwordHash: "integration-only", role: "customer", isActive: true },
        { _id: customerIds[1], name: "Test Customer Two", email: emails[1], passwordHash: "integration-only", role: "customer", isActive: true },
        { _id: ownerId, name: "Test Shop Owner", email: emails[2], passwordHash: "integration-only", role: "shop_owner", isActive: true },
    ]);
    await Shop.create({
        _id: shopId, owner_id: ownerId, name: `UPI Test Shop ${runId}`, address: "Isolated test location",
        approvalStatus: "approved", is_open: true, upi_id: "test-shop@upi", payment_qr_url: "/uploads/shops/test-only.png",
        prices: { bw_single: 1, bw_double: 1, color_single: 5, color_double: 5 },
    });
    await Promise.all(orderIds.map((id, index) => Order.create({
        _id: id, order_number: `UPI-${runId}-${index}`, customer_id: customerIds[index % 2]!, shop_id: shopId,
        file_name: "isolated-test.pdf", file_path: "test-only/isolated.pdf", file_type: "application/pdf",
        file_size: 100, total_pages: 1, copies: 1, paper_size: "A4", sides: "single", price_estimate: 10,
        final_price: 10, status: "awaiting_payment", payment_status: "not_submitted",
    })));

    const app = express();
    app.use(express.json());
    app.use("/api/orders", ordersRouter);
    app.use("/api/shops", shopsRouter);
    app.use("/api/shop", shopOrdersRouter);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${address.port}`;
    const customerTokens = customerIds.map((id) => createToken(id.toString(), "customer"));
    const ownerToken = createToken(ownerId.toString(), "shop_owner");
    const request = async (url: string, token: string, method: string, body?: unknown) => {
        const response = await fetch(`${base}${url}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: response.status, body: await response.json() as Record<string, any> };
    };

    await t.test("customer can get server-derived UPI details and cannot access another customer's order", async () => {
        const own = await request(`/api/orders/${orderIds[0]}/select-payment-method`, customerTokens[0], "POST", { paymentMethod: "upi_direct", shopId: "attacker-controlled" });
        assert.equal(own.status, 200);
        assert.equal(own.body.payment.upiId, "test-shop@upi");
        assert.equal(own.body.payment.shopName.startsWith("UPI Test Shop"), true);
        const other = await request(`/api/orders/${orderIds[0]}/select-payment-method`, customerTokens[1], "POST", { paymentMethod: "upi_direct" });
        assert.equal(other.status, 404);
    });

    await t.test("UTR claims are idempotent, status-separated, and enforce duplicate references concurrently", async () => {
        const firstUtr = `FIRST${runId.replaceAll("-", "").slice(0, 12)}`.toUpperCase();
        const first = await request(`/api/orders/${orderIds[0]}/payment-proof`, customerTokens[0], "POST", { utr: firstUtr });
        assert.equal(first.status, 200);
        assert.equal(first.body.order.status, "awaiting_payment");
        const unauthorizedDecision = await request(`/api/shops/orders/${orderIds[0]}/verify-payment`, customerTokens[0], "PATCH", {
            verificationMethod: "reject_customer_utr", evidenceReference: firstUtr, rejectionReason: "Not authorized",
        });
        assert.equal(unauthorizedDecision.status, 403);
        const retry = await request(`/api/orders/${orderIds[0]}/payment-proof`, customerTokens[0], "POST", { utr: firstUtr.toLowerCase() });
        assert.equal(retry.status, 200);
        assert.equal((await request(`/api/orders/${orderIds[0]}/select-payment-method`, customerTokens[0], "POST", { paymentMethod: "upi_direct" })).status, 200);
        const shopQueue = await request("/api/shop/orders", ownerToken, "GET");
        const listedClaim = shopQueue.body.orders.find((entry: Record<string, unknown>) => entry.id === orderIds[0].toString());
        assert.equal(listedClaim?.paymentMethod, "upi_direct");
        assert.equal(listedClaim?.paymentStatus, "pending_verification");
        assert.equal(listedClaim?.paymentUtr, firstUtr);
        const persisted = await Order.findById(orderIds[0]).lean();
        assert.equal(persisted?.payment_claims?.length, 1);
        assert.equal(persisted?.payment_claims?.[0]?.utr, firstUtr);
        assert.equal((await request(`/api/orders/${orderIds[1]}/select-payment-method`, customerTokens[1], "POST", { paymentMethod: "upi_direct" })).status, 200);
        assert.equal((await request(`/api/orders/${orderIds[2]}/select-payment-method`, customerTokens[0], "POST", { paymentMethod: "upi_direct" })).status, 200);

        const sharedUtr = `RACE${runId.replaceAll("-", "").slice(0, 12)}`.toUpperCase();
        const raced = await Promise.all([
            request(`/api/orders/${orderIds[1]}/payment-proof`, customerTokens[1], "POST", { utr: sharedUtr }),
            request(`/api/orders/${orderIds[2]}/payment-proof`, customerTokens[0], "POST", { utr: sharedUtr }),
        ]);
        assert.deepEqual(raced.map((result) => result.status).sort(), [200, 409]);
        assert.equal(await Order.countDocuments({ "payment_claims.utr": sharedUtr }), 1);
        const invalid = await request(`/api/orders/${orderIds[1]}/payment-proof`, customerTokens[1], "POST", { utr: "bad" });
        assert.equal(invalid.status, 400);

        const orderOne = await Order.findById(orderIds[1]).lean();
        const candidateId = orderOne?.payment_status === "not_submitted" ? orderIds[1] : orderIds[2];
        const candidateToken = candidateId.equals(orderIds[1]) ? customerTokens[1]! : customerTokens[0]!;
        const concurrencyUtr = `DECIDE${runId.replaceAll("-", "").slice(0, 12)}`.toUpperCase();
        const candidateOrder = await Order.findById(candidateId).lean();
        if (candidateOrder?.payment_status === "not_submitted") {
            assert.equal((await request(`/api/orders/${candidateId}/payment-proof`, candidateToken, "POST", { utr: concurrencyUtr })).status, 200);
        }
        const selectedCandidate = await Order.findById(candidateId).lean();
        assert.equal(selectedCandidate?.payment_status, "pending_verification");
        const competingDecisions = await Promise.all([
            request(`/api/shops/orders/${candidateId}/verify-payment`, ownerToken, "PATCH", { verificationMethod: "customer_utr", evidenceReference: selectedCandidate!.payment_utr }),
            request(`/api/shops/orders/${candidateId}/verify-payment`, ownerToken, "PATCH", { verificationMethod: "reject_customer_utr", evidenceReference: selectedCandidate!.payment_utr, rejectionReason: "Reference does not match" }),
        ]);
        assert.deepEqual(competingDecisions.map((result) => result.status).sort(), [200, 409]);
        const decisionWinner = await Order.findById(candidateId).lean();
        assert.ok(decisionWinner?.payment_status === "verified" || decisionWinner?.payment_status === "rejected");
        console.log("PASS concurrent shop approval and rejection yielded one state transition");
        console.log("PASS duplicate UTR race produced exactly one persisted claim");
    });

    await t.test("shop owner can reject then customer resubmits on the same order and owner approves", async () => {
        const current = await Order.findById(orderIds[0]).lean();
        assert.ok(current?.payment_utr);
        const rejected = await request(`/api/shops/orders/${orderIds[0]}/verify-payment`, ownerToken, "PATCH", {
            verificationMethod: "reject_customer_utr", evidenceReference: current!.payment_utr, rejectionReason: "Reference not found",
        });
        assert.equal(rejected.status, 200);
        const rejectedOrder = await Order.findById(orderIds[0]).lean();
        assert.equal(rejectedOrder?.status, "awaiting_payment");
        assert.equal(rejectedOrder?.payment_status, "rejected");
        const customerHistory = await request("/api/orders", customerTokens[0], "GET");
        const visibleRejected = customerHistory.body.orders.find((entry: Record<string, unknown>) => entry.id === orderIds[0].toString());
        assert.equal(visibleRejected?.paymentStatus, "rejected");
        assert.equal(visibleRejected?.paymentRejectionReason, "Reference not found");
        const replacementUtr = `RETRY${runId.replaceAll("-", "").slice(0, 12)}`.toUpperCase();
        const retry = await request(`/api/orders/${orderIds[0]}/payment-proof`, customerTokens[0], "POST", { utr: replacementUtr });
        assert.equal(retry.status, 200);
        const approved = await request(`/api/shops/orders/${orderIds[0]}/verify-payment`, ownerToken, "PATCH", {
            verificationMethod: "customer_utr", evidenceReference: replacementUtr,
        });
        assert.equal(approved.status, 200);
        const finalOrder = await Order.findById(orderIds[0]).lean();
        assert.equal(finalOrder?.payment_status, "verified");
        assert.equal(finalOrder?.status, "confirmed");
        assert.equal(finalOrder?.payment_claims?.length, 2);
        assert.equal(finalOrder?.payment_claims?.[0]?.status, "rejected");
        assert.equal(finalOrder?.payment_claims?.[1]?.status, "verified");
        console.log("PASS rejection history retained and resubmission approved on the same order");
    });
});
