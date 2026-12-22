import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { test } from "node:test";
import { connectDatabase } from "../database.js";
import { Order } from "../models/Order.js";
import { assertSecurityTestEnvironment } from "../utils/securityTestEnvironment.js";
import {
    confirmRazorpayPaymentAtomically,
    createRazorpayOrderAtomically,
    type RazorpayOrderCreationResult,
} from "./razorpayPayment.js";

const DATABASE = "printnai_security_test";

async function assertRequiredPaymentIndexes(collection: typeof Order.collection) {
    const indexes = await collection.listIndexes().toArray();
    const orderNumberIndex = indexes.find((index) => index.name === "order_number_1");
    const utrIndex = indexes.find((index) => index.name === "payment_claims_utr_unique");
    assert.ok(orderNumberIndex?.unique === true && orderNumberIndex.key.order_number === 1);
    assert.ok(
        utrIndex?.unique === true &&
        utrIndex.key["payment_claims.utr"] === 1 &&
        utrIndex.partialFilterExpression?.["payment_claims.utr"]?.$type === "string",
    );
}

test("atomic Razorpay confirmation is durable and single-winner in isolated MongoDB", { timeout: 60_000 }, async (t) => {
    assertSecurityTestEnvironment();
    await connectDatabase();

    let cleanupFixtures: () => Promise<void> = async () => {};
    t.after(async () => {
        const failures: Error[] = [];
        try { await cleanupFixtures(); }
        catch (error) { failures.push(error instanceof Error ? error : new Error(String(error))); }
        try { await mongoose.disconnect(); }
        catch (error) { failures.push(error instanceof Error ? error : new Error(String(error))); }
        if (failures.length) throw new AggregateError(failures, "Razorpay integration cleanup failed");
    });

    assert.equal(mongoose.connection.host, "127.0.0.1");
    assert.equal(mongoose.connection.port, 27018);
    assert.equal(mongoose.connection.db?.databaseName, DATABASE);

    const collection = Order.collection;
    const baselineCount = await collection.countDocuments({});
    assert.equal(baselineCount, 0, "Refusing to provision indexes on a nonempty isolated orders collection");
    await Order.createIndexes();
    await assertRequiredPaymentIndexes(collection);

    const id = new mongoose.Types.ObjectId();
    const creationId = new mongoose.Types.ObjectId();
    const runId = randomUUID();
    const customerId = new mongoose.Types.ObjectId();
    const orderNumber = `RP-${runId}`;
    const creationOrderNumber = `RP-CREATE-${runId}`;
    let fixtureCreated = false;

    cleanupFixtures = async () => {
        if (fixtureCreated && mongoose.connection.readyState === 1) {
            await collection.deleteMany({
                _id: { $in: [id, creationId] },
                order_number: { $in: [orderNumber, creationOrderNumber] },
            });
            assert.equal(await collection.countDocuments({ _id: { $in: [id, creationId] } }), 0);
            assert.equal(await collection.countDocuments({}), baselineCount);
            await assertRequiredPaymentIndexes(collection);
        }
    };

    const orderId = `order_${runId.replaceAll("-", "")}`;
    // Arm exact-ID cleanup before the insert in case its response is uncertain.
    fixtureCreated = true;
    await collection.insertOne({
        _id: id,
        order_number: orderNumber,
        customer_id: customerId,
        shop_id: new mongoose.Types.ObjectId(),
        file_name: "isolated-test.pdf",
        file_path: "test-only/isolated.pdf",
        file_type: "application/pdf",
        file_size: 100,
        total_pages: 1,
        copies: 1,
        paper_size: "A4",
        sides: "single",
        color_mode: "bw",
        price_estimate: 125,
        final_price: 125,
        status: "awaiting_payment",
        payment_status: "not_submitted",
        payment_method: "razorpay",
        razorpay_order_id: orderId,
        razorpay_payment_id: "",
    });
    const input = {
        orderId: id.toString(),
        customerId: customerId.toString(),
        razorpayOrderId: orderId,
        razorpayPaymentId: `pay_${runId.replaceAll("-", "")}`,
        razorpaySignature: "integration-test-signature",
        verifiedAt: new Date(),
    };
    const outcomes = await Promise.all([
        confirmRazorpayPaymentAtomically(input),
        confirmRazorpayPaymentAtomically(input),
    ]);
    assert.deepEqual(outcomes.map((outcome) => outcome.kind).sort(), ["already_verified", "verified"]);

    const stored = await collection.findOne({ _id: id });
    assert.equal(stored?.status, "confirmed");
    assert.equal(stored?.payment_status, "verified");
    assert.equal(stored?.razorpay_payment_id, input.razorpayPaymentId);
    assert.equal(stored?.payment_method, "razorpay");

    const conflicting = await confirmRazorpayPaymentAtomically({
        ...input,
        razorpayPaymentId: `pay_conflict_${runId.replaceAll("-", "")}`,
    });
    assert.equal(conflicting.kind, "conflict");
    assert.equal(await collection.countDocuments({ _id: id }), 1);
    console.log("PASS atomic Razorpay confirmation persisted one winner, retried idempotently, and rejected conflicting payment identity");
});

test("Razorpay order creation claim is durable, single-owner, and fail-closed on uncertainty", { timeout: 60_000 }, async (t) => {
    assertSecurityTestEnvironment();
    await connectDatabase();

    let cleanupFixtures: () => Promise<void> = async () => {};
    t.after(async () => {
        const failures: Error[] = [];
        try { await cleanupFixtures(); }
        catch (error) { failures.push(error instanceof Error ? error : new Error(String(error))); }
        try { await mongoose.disconnect(); }
        catch (error) { failures.push(error instanceof Error ? error : new Error(String(error))); }
        if (failures.length) throw new AggregateError(failures, "Razorpay creation integration cleanup failed");
    });

    assert.equal(mongoose.connection.host, "127.0.0.1");
    assert.equal(mongoose.connection.port, 27018);
    assert.equal(mongoose.connection.db?.databaseName, DATABASE);

    const collection = Order.collection;
    const baselineCount = await collection.countDocuments({});
    assert.equal(baselineCount, 0, "Refusing to provision indexes on a nonempty isolated orders collection");
    await Order.createIndexes();
    await assertRequiredPaymentIndexes(collection);

    const runId = randomUUID().replaceAll("-", "");
    const customerId = new mongoose.Types.ObjectId();
    const createId = new mongoose.Types.ObjectId();
    const uncertainId = new mongoose.Types.ObjectId();
    const fixtures = [
        { _id: createId, order_number: `RP-CREATE-${runId}` },
        { _id: uncertainId, order_number: `RP-UNCERTAIN-${runId}` },
    ];
    let fixtureWritesStarted = false;
    let releaseProvider!: () => void;
    let providerOperation: Promise<RazorpayOrderCreationResult> | undefined;
    const providerGate = new Promise<void>((resolve) => { releaseProvider = resolve; });

    cleanupFixtures = async () => {
        const failures: Error[] = [];
        releaseProvider();
        if (providerOperation) {
            try { await providerOperation; }
            catch (error) { failures.push(error instanceof Error ? error : new Error(String(error))); }
        }
        if (fixtureWritesStarted && mongoose.connection.readyState === 1) {
            try {
                await collection.deleteMany({
                    _id: { $in: fixtures.map((fixture) => fixture._id) },
                    order_number: { $in: fixtures.map((fixture) => fixture.order_number) },
                    customer_id: customerId,
                });
                assert.equal(await collection.countDocuments({ _id: { $in: fixtures.map((fixture) => fixture._id) } }), 0);
                assert.equal(await collection.countDocuments({}), baselineCount);
                await assertRequiredPaymentIndexes(collection);
                console.log("PASS creation fixture cleanup restored baseline; unique indexes remain intact");
            } catch (error) {
                failures.push(error instanceof Error ? error : new Error(String(error)));
            }
        }
        if (failures.length) throw new AggregateError(failures, "Razorpay creation integration cleanup failed");
    };

    const fixtureDocuments = fixtures.map((fixture) => ({
        ...fixture,
        customer_id: customerId,
        shop_id: new mongoose.Types.ObjectId(),
        file_name: "isolated-creation-test.pdf",
        file_path: "test-only/isolated-creation.pdf",
        file_type: "application/pdf",
        file_size: 100,
        total_pages: 1,
        copies: 1,
        paper_size: "A4",
        sides: "single",
        color_mode: "bw",
        price_estimate: 125,
        final_price: 125,
        status: "awaiting_payment",
        payment_status: "not_submitted",
        razorpay_order_id: "",
        razorpay_payment_id: "",
    }));
    fixtureWritesStarted = true;
    await collection.insertMany(fixtureDocuments);

    let providerCalls = 0;
    let signalProviderStarted!: () => void;
    const providerStarted = new Promise<void>((resolve) => { signalProviderStarted = resolve; });
    const creationInput = (orderId: mongoose.Types.ObjectId, createProviderOrder: () => Promise<{ id: string }>) => ({
        orderId: orderId.toString(),
        customerId: customerId.toString(),
        expectedFinalPrice: 125,
        createProviderOrder,
    });
    providerOperation = createRazorpayOrderAtomically(creationInput(createId, async () => {
        providerCalls += 1;
        signalProviderStarted();
        await providerGate;
        return { id: `order_${runId}` };
    }));

    const firstOutcome = await Promise.race([
        providerStarted.then(() => ({ state: "provider_started" as const })),
        providerOperation.then((result) => ({ state: "creation_finished_early" as const, result })),
    ]);
    assert.equal(
        firstOutcome.state,
        "provider_started",
        "Creation returned before entering its provider callback; refusing to wait on an unsignaled promise.",
    );

    const concurrentRetry = await createRazorpayOrderAtomically(creationInput(createId, async () => {
        providerCalls += 1;
        return { id: `order_duplicate_${runId}` };
    }));
    assert.equal(concurrentRetry.kind, "in_progress");
    assert.equal(providerCalls, 1);
    console.log("PASS concurrent creation request did not make a second provider call");

    releaseProvider();
    const creationResult = await providerOperation!;
    assert.equal(creationResult.kind, "created");
    const savedOrderId = (creationResult as { razorpayOrderId: string }).razorpayOrderId;
    const storedOrder = await collection.findOne({ _id: createId });
    assert.equal(storedOrder?.razorpay_order_id, savedOrderId);
    assert.equal(storedOrder?.razorpay_order_creation_state, "completed");
    const successfulRetry = await createRazorpayOrderAtomically(creationInput(createId, async () => {
        providerCalls += 1;
        return { id: `order_must_not_replace_${runId}` };
    }));
    assert.deepEqual(successfulRetry, { kind: "existing", razorpayOrderId: savedOrderId });
    assert.equal(providerCalls, 1);
    console.log("PASS persisted provider order was returned on retry and could not be replaced");

    let uncertainProviderCalls = 0;
    const uncertain = await createRazorpayOrderAtomically(creationInput(uncertainId, async () => {
        uncertainProviderCalls += 1;
        throw new Error("Simulated uncertain provider response");
    }));
    assert.equal(uncertain.kind, "recovery_required");
    const persistedUncertainty = await collection.findOne({ _id: uncertainId });
    assert.equal(persistedUncertainty?.razorpay_order_creation_state, "uncertain");
    const uncertainRetry = await createRazorpayOrderAtomically(creationInput(uncertainId, async () => {
        uncertainProviderCalls += 1;
        return { id: `order_must_not_be_recreated_${runId}` };
    }));
    assert.equal(uncertainRetry.kind, "recovery_required");
    assert.equal(uncertainProviderCalls, 1);
    console.log("PASS uncertain provider outcome was persisted and retry did not call provider again");
});
