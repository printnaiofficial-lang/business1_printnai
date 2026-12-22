import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { AddressInfo } from "node:net";
import express from "express";
import mongoose from "mongoose";
import { test } from "node:test";

import { connectDatabase } from "../database.js";
import { Order } from "../models/Order.js";
import { Shop } from "../models/Shop.js";
import { UploadedFile } from "../models/UploadedFile.js";
import { User } from "../models/User.js";
import { assertSecurityTestEnvironment } from "../utils/securityTestEnvironment.js";

const TEST_DATABASE = "printnai_security_test";

type OrderResponse = {
    success: boolean;
    message?: string;
    order?: {
        id: string;
        orderNumber: string;
        shopId: string;
        fileId: string;
        fileName: string;
        totalPages: number;
        copies: number;
    };
};

type RequestResult = {
    status: number;
    body: OrderResponse;
};

function idempotentOrderNumber(customerId: string, key: string): string {
    const digest = createHash("sha256")
        .update(`printnai-order-idempotency:v1\0${customerId}\0${key}`)
        .digest("hex");
    return `PN-${digest}`;
}

function requestFingerprint(body: Record<string, unknown>): string {
    const compactPageRanges = (value: unknown) =>
        typeof value === "string"
            ? value.trim().replace(/\s+/g, "")
            : value ?? "";
    const normalized = {
        shopId:
            typeof body.shopId === "string"
                ? body.shopId.toLowerCase()
                : body.shopId,
        fileId:
            typeof body.fileId === "string"
                ? body.fileId.toLowerCase()
                : body.fileId,
        copies: body.copies === undefined ? 1 : Number(body.copies),
        paperSize: body.paperSize ?? "A4",
        sides: body.sides ?? "single",
        pageSelection: body.pageSelection ?? "all",
        customPages: compactPageRanges(body.customPages),
        colorPages: compactPageRanges(body.colorPages),
        bwPages: compactPageRanges(body.bwPages),
        pagesPerSide:
            body.pagesPerSide === undefined ? 1 : Number(body.pagesPerSide),
    };
    return createHash("sha256")
        .update(JSON.stringify(normalized))
        .digest("hex");
}

test(
    "customer order idempotency persists correctly through the real HTTP route and MongoDB",
    { timeout: 90_000 },
    async (t) => {
        assertSecurityTestEnvironment();

        const [{ default: ordersRouter }, { createToken }] = await Promise.all([
            import("./orders.js"),
            import("../auth.js"),
        ]);

        const runId = randomUUID();
        const customerIds = [
            new mongoose.Types.ObjectId(),
            new mongoose.Types.ObjectId(),
        ];
        const customerEmails = [
            `idempotency-${runId}-one@example.test`,
            `idempotency-${runId}-two@example.test`,
        ];
        const shopId = new mongoose.Types.ObjectId();
        const uploadIds = [
            new mongoose.Types.ObjectId(),
            new mongoose.Types.ObjectId(),
        ];
        const keyA = `batch3b2-a-${runId}`;
        const crossCustomerKey = `batch3b2-cross-${runId}`;
        const keyE1 = `batch3b2-e1-${runId}`;
        const keyE2 = `batch3b2-e2-${runId}`;
        const keyConcurrent = `batch3b2-f-${runId}`;
        let server: ReturnType<express.Express["listen"]> | undefined;
        let fixtureWritesStarted = false;

        await connectDatabase();
        t.after(async () => {
            const cleanupErrors: Error[] = [];

            if (server?.listening) {
                try {
                    await new Promise<void>((resolve, reject) => {
                        server!.close((error) =>
                            error ? reject(error) : resolve(),
                        );
                    });
                } catch (error) {
                    cleanupErrors.push(
                        error instanceof Error ? error : new Error(String(error)),
                    );
                }
            }

            if (fixtureWritesStarted && mongoose.connection.readyState === 1) {
                try {
                    const runOrders = await Order.find({
                        customer_id: { $in: customerIds },
                    })
                        .select("_id customer_id")
                        .lean();
                    if (runOrders.length > 0) {
                        await Order.deleteMany({
                            _id: { $in: runOrders.map((order) => order._id) },
                            customer_id: { $in: customerIds },
                        });
                    }

                    await UploadedFile.deleteMany({
                        _id: { $in: uploadIds },
                        user_id: { $in: customerIds },
                    });
                    await Shop.deleteOne({ _id: shopId });
                    await User.deleteMany({
                        _id: { $in: customerIds },
                        email: { $in: customerEmails },
                    });

                    const remaining = {
                        orders: await Order.countDocuments({
                            customer_id: { $in: customerIds },
                        }),
                        uploads: await UploadedFile.countDocuments({
                            _id: { $in: uploadIds },
                            user_id: { $in: customerIds },
                        }),
                        shops: await Shop.countDocuments({ _id: shopId }),
                        users: await User.countDocuments({
                            _id: { $in: customerIds },
                            email: { $in: customerEmails },
                        }),
                    };
                    assert.deepEqual(remaining, {
                        orders: 0,
                        uploads: 0,
                        shops: 0,
                        users: 0,
                    });

                    const finalIndexes = await Order.collection
                        .listIndexes()
                        .toArray();
                    const uniqueOrderIndex = finalIndexes.find(
                        (index) => index.name === "order_number_1",
                    );
                    assert.ok(
                        uniqueOrderIndex &&
                            uniqueOrderIndex.unique === true &&
                            uniqueOrderIndex.key.order_number === 1 &&
                            Object.keys(uniqueOrderIndex.key).length === 1,
                        "Cleanup must preserve the physical unique order index.",
                    );
                    console.log(
                        "PASS cleanup removed only run-owned fixtures; index remains intact",
                    );
                } catch (error) {
                    cleanupErrors.push(
                        error instanceof Error ? error : new Error(String(error)),
                    );
                }
            }

            try {
                await mongoose.disconnect();
            } catch (error) {
                cleanupErrors.push(
                    error instanceof Error ? error : new Error(String(error)),
                );
            }

            if (cleanupErrors.length > 0) {
                throw new AggregateError(cleanupErrors, "Integration test cleanup failed.");
            }
        });

        assert.equal(mongoose.connection.host, "127.0.0.1");
        assert.equal(mongoose.connection.port, 27018);
        assert.equal(mongoose.connection.db?.databaseName, TEST_DATABASE);

        const initialOrders = await Order.countDocuments({});
        assert.equal(initialOrders, 0, "Refusing to provision indexes on a nonempty isolated orders collection.");
        await Order.createIndexes();

        const currentDatabase = mongoose.connection.db;
        assert.equal(currentDatabase?.databaseName, TEST_DATABASE);
        const physicalIndexes = await Order.collection.listIndexes().toArray();
        const uniqueOrderIndex = physicalIndexes.find(
            (index) => index.name === "order_number_1",
        );
        assert.ok(
            uniqueOrderIndex &&
                uniqueOrderIndex.unique === true &&
                uniqueOrderIndex.key.order_number === 1 &&
                Object.keys(uniqueOrderIndex.key).length === 1,
            "Physical order_number_1 unique index is required for this integration test.",
        );
        console.log(
            "PASS physical MongoDB index order_number_1 is unique on { order_number: 1 }",
        );

        assert.equal(
            await User.countDocuments({ _id: { $in: customerIds } }),
            0,
            "Generated customer IDs unexpectedly already exist.",
        );
        assert.equal(
            await Shop.countDocuments({ _id: shopId }),
            0,
            "Generated shop ID unexpectedly already exists.",
        );
        assert.equal(
            await UploadedFile.countDocuments({ _id: { $in: uploadIds } }),
            0,
            "Generated upload IDs unexpectedly already exist.",
        );
        assert.equal(
            await Order.countDocuments({ customer_id: { $in: customerIds } }),
            0,
            "Generated customers unexpectedly already own orders.",
        );

        fixtureWritesStarted = true;
        await User.create([
            {
                _id: customerIds[0],
                name: `Idempotency Customer One ${runId}`,
                email: customerEmails[0],
                passwordHash: "integration-test-only-not-a-login-credential",
                role: "customer",
                isActive: true,
            },
            {
                _id: customerIds[1],
                name: `Idempotency Customer Two ${runId}`,
                email: customerEmails[1],
                passwordHash: "integration-test-only-not-a-login-credential",
                role: "customer",
                isActive: true,
            },
        ]);
        await Shop.create({
            _id: shopId,
            name: `Idempotency Test Shop ${runId}`,
            address: `Test-only ${runId}`,
            approvalStatus: "approved",
            is_open: true,
            prices: {
                bw_single: 1,
                bw_double: 1,
                color_single: 5,
                color_double: 5,
            },
        });
        await UploadedFile.create([
            {
                _id: uploadIds[0],
                user_id: customerIds[0],
                file_name: `test-one-${runId}.pdf`,
                file_path: `security-test-only/${runId}/one.pdf`,
                file_type: "application/pdf",
                file_size: 1024,
                total_pages: 2,
            },
            {
                _id: uploadIds[1],
                user_id: customerIds[1],
                file_name: `test-two-${runId}.pdf`,
                file_path: `security-test-only/${runId}/two.pdf`,
                file_type: "application/pdf",
                file_size: 1024,
                total_pages: 2,
            },
        ]);

        const app = express();
        app.use(express.json());
        app.use("/api/orders", ordersRouter);
        server = app.listen(0, "127.0.0.1");
        await once(server, "listening");
        const address = server.address() as AddressInfo | null;
        assert.ok(address && typeof address === "object");
        const baseUrl = `http://127.0.0.1:${address.port}/api/orders`;
        const customerTokens = [
            createToken(customerIds[0].toString(), "customer"),
            createToken(customerIds[1].toString(), "customer"),
        ];
        const bodyForUpload = (uploadId: mongoose.Types.ObjectId) => ({
            shopId: shopId.toString(),
            fileId: uploadId.toString(),
        });
        const postOrder = async (
            customerIndex: 0 | 1,
            key: string,
            body: Record<string, unknown>,
        ): Promise<RequestResult> => {
            const response = await fetch(baseUrl, {
                method: "POST",
                headers: {
                    authorization: `Bearer ${customerTokens[customerIndex]}`,
                    "content-type": "application/json",
                    "idempotency-key": key,
                },
                body: JSON.stringify(body),
            });
            return {
                status: response.status,
                body: (await response.json()) as OrderResponse,
            };
        };

        const customerOneId = customerIds[0].toString();
        const customerTwoId = customerIds[1].toString();
        const customerOneBody = bodyForUpload(uploadIds[0]);
        const customerTwoBody = bodyForUpload(uploadIds[1]);
        const expectedOrderNumber = (
            customerIndex: 0 | 1,
            key: string,
        ) => idempotentOrderNumber(customerIds[customerIndex].toString(), key);
        const assertCustomerOrderCount = async (
            customerId: mongoose.Types.ObjectId,
            count: number,
        ) => {
            assert.equal(
                await Order.countDocuments({ customer_id: customerId }),
                count,
            );
        };

        await t.test("A — first request persists a customer-owned order", async () => {
            const response = await postOrder(0, keyA, customerOneBody);
            assert.equal(response.status, 201);
            assert.equal(response.body.success, true);
            assert.ok(response.body.order);
            assert.equal(
                response.body.order.orderNumber,
                expectedOrderNumber(0, keyA),
            );

            const persisted = await Order.findOne({
                _id: response.body.order.id,
                customer_id: customerIds[0],
            }).select("+idempotency_fingerprint");
            assert.ok(persisted);
            assert.equal(persisted.customer_id.toString(), customerOneId);
            assert.equal(persisted.idempotency_fingerprint, requestFingerprint(customerOneBody));
            assert.match(persisted.idempotency_fingerprint, /^[a-f0-9]{64}$/);
            await assertCustomerOrderCount(customerIds[0], 1);
        });

        await t.test("B — identical retry returns the original persisted order", async () => {
            const firstOrder = await Order.findOne({
                customer_id: customerIds[0],
                order_number: expectedOrderNumber(0, keyA),
            });
            assert.ok(firstOrder);

            const retry = await postOrder(0, keyA, customerOneBody);
            assert.equal(retry.status, 200);
            assert.equal(retry.body.order?.id, firstOrder._id.toString());
            assert.equal(retry.body.order?.orderNumber, firstOrder.order_number);
            await assertCustomerOrderCount(customerIds[0], 1);
        });

        await t.test("C — same key with changed payload returns HTTP 409", async () => {
            const conflict = await postOrder(0, keyA, {
                ...customerOneBody,
                copies: 2,
            });
            assert.equal(conflict.status, 409);
            assert.equal(
                conflict.body.message,
                "Idempotency key conflicts with a different order request.",
            );
            await assertCustomerOrderCount(customerIds[0], 1);
        });

        await t.test("D — the same key is scoped to separate authenticated customers", async () => {
            const firstCustomer = await postOrder(
                0,
                crossCustomerKey,
                customerOneBody,
            );
            const secondCustomer = await postOrder(
                1,
                crossCustomerKey,
                customerTwoBody,
            );
            assert.equal(firstCustomer.status, 201);
            assert.equal(secondCustomer.status, 201);
            assert.ok(firstCustomer.body.order && secondCustomer.body.order);
            assert.notEqual(firstCustomer.body.order.id, secondCustomer.body.order.id);
            assert.notEqual(
                firstCustomer.body.order.orderNumber,
                secondCustomer.body.order.orderNumber,
            );
            const [firstPersisted, secondPersisted] = await Promise.all([
                Order.findById(firstCustomer.body.order.id),
                Order.findById(secondCustomer.body.order.id),
            ]);
            assert.equal(firstPersisted?.customer_id.toString(), customerOneId);
            assert.equal(secondPersisted?.customer_id.toString(), customerTwoId);
            await assertCustomerOrderCount(customerIds[0], 2);
            await assertCustomerOrderCount(customerIds[1], 1);
        });

        await t.test("E — different keys create separate orders for one customer", async () => {
            const first = await postOrder(1, keyE1, customerTwoBody);
            const second = await postOrder(1, keyE2, customerTwoBody);
            assert.equal(first.status, 201);
            assert.equal(second.status, 201);
            assert.ok(first.body.order && second.body.order);
            assert.notEqual(first.body.order.id, second.body.order.id);
            assert.notEqual(
                first.body.order.orderNumber,
                second.body.order.orderNumber,
            );
            await assertCustomerOrderCount(customerIds[1], 3);
        });

        await t.test("F — concurrent identical HTTP requests persist exactly one order", async () => {
            const responses = await Promise.all([
                postOrder(1, keyConcurrent, customerTwoBody),
                postOrder(1, keyConcurrent, customerTwoBody),
            ]);
            assert.deepEqual(
                responses.map((response) => response.status).sort(),
                [200, 201],
            );
            assert.ok(responses[0].body.order && responses[1].body.order);
            assert.equal(
                responses[0].body.order.id,
                responses[1].body.order.id,
            );

            const expectedNumber = expectedOrderNumber(1, keyConcurrent);
            assert.equal(
                await Order.countDocuments({ order_number: expectedNumber }),
                1,
            );
            await assertCustomerOrderCount(customerIds[1], 4);
        });

        await t.test("G — persisted integration orders use the physical unique index", async () => {
            const indexes = await Order.collection.listIndexes().toArray();
            const confirmed = indexes.find(
                (index) => index.name === "order_number_1",
            );
            assert.ok(confirmed);
            assert.deepEqual(confirmed.key, { order_number: 1 });
            assert.equal(confirmed.unique, true);

            const testOrders = await Order.find({
                customer_id: { $in: customerIds },
            }).lean();
            assert.equal(testOrders.length, 6);
            assert.equal(
                new Set(testOrders.map((order) => order.order_number)).size,
                6,
            );
            console.log("PASS six actual orders persisted across scenarios A–G");
        });
    },
);
