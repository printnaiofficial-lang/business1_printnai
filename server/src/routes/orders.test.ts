import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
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

const [
    { default: router, logRazorpayFailure },
    { Order },
    { UploadedFile },
    { Shop },
] =
    await Promise.all([
        import("./orders.js"),
        import("../models/Order.js"),
        import("../models/UploadedFile.js"),
        import("../models/Shop.js"),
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
    methods?: Record<string, boolean>;
    stack: Array<{ handle: RequestHandler }>;
};

type RouterStack = {
    stack: Array<{ route?: RegisteredRoute }>;
};

function getHandler(
    path: string,
    method?: string
): RequestHandler {
    const stack = (router as unknown as RouterStack).stack;
    const route = stack.find(
        (layer) =>
            layer.route?.path === path &&
            (!method || layer.route.methods?.[method])
    )?.route;
    assert.ok(route, `Expected route ${path} to be registered`);

    const handler = route.stack.at(-1)?.handle;
    assert.ok(handler, `Expected route ${path} to have a handler`);
    return handler;
}

function getRouteHandlerAt(
    path: string,
    index: number,
    method?: string
): RequestHandler {
    const stack = (router as unknown as RouterStack).stack;
    const route = stack.find(
        (layer) =>
            layer.route?.path === path &&
            (!method || layer.route.methods?.[method])
    )?.route;
    assert.ok(route, `Expected route ${path} to be registered`);

    const handler = route.stack[index]?.handle;
    assert.ok(handler, `Expected handler ${index} for ${path}`);
    return handler;
}

class MockResponse {
    statusCode = 200;
    body: unknown;

    status(statusCode: number): this {
        this.statusCode = statusCode;
        return this;
    }

    json(body: unknown): this {
        this.body = body;
        return this;
    }
}

async function callRouteHandler(
    path: string,
    request: Record<string, unknown>,
    method?: string
): Promise<MockResponse> {
    const response = new MockResponse();
    await Promise.resolve(
        getHandler(path, method)(
            request as never,
            response as unknown as Response,
            (() => undefined) as NextFunction
        )
    );
    return response;
}

async function captureConsoleError<T>(
    action: () => T | Promise<T>
): Promise<{ result: T; calls: unknown[][] }> {
    const originalConsoleError = console.error;
    const calls: unknown[][] = [];
    console.error = (...args: unknown[]) => {
        calls.push(args);
    };

    try {
        return { result: await action(), calls };
    } finally {
        console.error = originalConsoleError;
    }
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

type SelectablePromise = Promise<unknown> & {
    select(fields: string): SelectablePromise;
};

function orderQuery(result: unknown): SelectablePromise {
    const query = Promise.resolve(result) as SelectablePromise;
    query.select = () => query;
    return query;
}

test("safe Razorpay logging retains a valid numeric HTTP status", async () => {
    const { calls } = await captureConsoleError(() =>
        logRazorpayFailure("order creation", {
            statusCode: 502,
            error: { description: "provider error detail" },
        })
    );

    assert.deepEqual(calls, [
        ["Razorpay order creation failed (HTTP 502)."],
    ]);
});

test("idempotency uses the existing unique order number index and a private optional fingerprint", () => {
    assert.equal(Order.schema.path("order_number").options.unique, true);
    assert.equal(
        Order.schema.path("idempotency_fingerprint").options.select,
        false
    );
});

test("UPI claims have an explicit method and a physical unique multikey index declaration", () => {
    assert.deepEqual(Order.schema.path("payment_method").options.enum, ["upi_direct", "razorpay"]);
    const utrIndex = Order.schema.indexes().find(([keys, options]) =>
        (keys as Record<string, unknown>)["payment_claims.utr"] === 1 &&
        (options as Record<string, unknown>).name === "payment_claims_utr_unique"
    );
    assert.ok(utrIndex);
    assert.equal((utrIndex[1] as Record<string, unknown>).unique, true);
});

test("customer payment selection locks UPI and returns recipient from the order shop", async () => {
    const order = {
        _id: { toString: () => "507f1f77bcf86cd799439011" },
        shop_id: "shop-from-order",
        order_number: "PN-1001",
        status: "awaiting_payment",
        final_price: 125,
        payment_method: undefined,
        payment_status: "not_submitted",
        payment_utr: "",
        payment_rejection_reason: "",
    };
    const filters: unknown[] = [];
    const restores = [
        replaceMethod(Order.collection, "listIndexes", () => ({ toArray: async () => [{ name: "payment_claims_utr_unique", unique: true, key: { "payment_claims.utr": 1 }, partialFilterExpression: { "payment_claims.utr": { $type: "string" } } }] })),
        replaceMethod(Order, "findOne", async () => order),
        replaceMethod(Shop, "findById", () => orderQuery({ name: "Actual shop", upi_id: "actual@upi", payment_qr_url: "/uploads/shops/qr.png" })),
        replaceMethod(Order, "findOneAndUpdate", async (filter: unknown) => {
            filters.push(filter);
            return { ...order, payment_method: "upi_direct" };
        }),
    ];
    try {
        const response = await callRouteHandler("/:orderId/select-payment-method", {
            params: { orderId: "507f1f77bcf86cd799439011" },
            body: { paymentMethod: "upi_direct" },
            user: { userId: "customer-1", role: "customer" },
        }, "post");
        assert.equal(response.statusCode, 200);
        assert.deepEqual(response.body, {
            success: true,
            payment: {
                paymentMethod: "upi_direct",
                shopName: "Actual shop",
                upiId: "actual@upi",
                qrUrl: "/uploads/shops/qr.png",
                amount: 125,
                orderNumber: "PN-1001",
                paymentStatus: "not_submitted",
                paymentUtr: "",
                rejectionReason: "",
            },
        });
        assert.deepEqual(filters[0], {
            _id: order._id,
            customer_id: "customer-1",
            status: "awaiting_payment",
            $or: [
                { payment_method: { $exists: false } },
                { payment_method: "upi_direct" },
            ],
            razorpay_order_id: { $in: [null, ""] },
            razorpay_payment_id: { $in: [null, ""] },
            payment_status: { $in: ["not_submitted", "rejected", "pending_verification"] },
        });
    } finally {
        for (const restore of restores.reverse()) restore();
    }
});

test("UPI selection fails closed when the physical duplicate-protection index is missing", async () => {
    let writes = 0;
    const restores = [
        replaceMethod(Order, "findOne", async () => ({
            _id: "507f1f77bcf86cd799439011", shop_id: "shop-1", status: "awaiting_payment",
            final_price: 25, payment_method: undefined, payment_status: "not_submitted",
        })),
        replaceMethod(Order.collection, "listIndexes", () => ({ toArray: async () => [{ name: "_id_", unique: true, key: { _id: 1 } }] })),
        replaceMethod(Shop, "findById", () => { throw new Error("Shop lookup must wait for index preflight"); }),
        replaceMethod(Order, "findOneAndUpdate", async () => { writes += 1; return {}; }),
    ];
    try {
        const response = await callRouteHandler("/:orderId/select-payment-method", {
            params: { orderId: "507f1f77bcf86cd799439011" },
            body: { paymentMethod: "upi_direct" },
            user: { userId: "customer-1", role: "customer" },
        }, "post");
        assert.equal(response.statusCode, 503);
        assert.equal(writes, 0);
    } finally {
        for (const restore of restores.reverse()) restore();
    }
});

test("UPI claim submission is retry-safe and leaves order fulfillment status unchanged", async () => {
    const order = {
        _id: { toString: () => "507f1f77bcf86cd799439011" },
        order_number: "PN-1001",
        shop_id: { toString: () => "shop-1" },
        status: "awaiting_payment",
        payment_method: "upi_direct",
        payment_status: "not_submitted",
        payment_utr: "",
        payment_rejection_reason: "",
    };
    const updates: unknown[] = [];
    const restores = [
        replaceMethod(Order.collection, "listIndexes", () => ({ toArray: async () => [{ name: "payment_claims_utr_unique", unique: true, key: { "payment_claims.utr": 1 }, partialFilterExpression: { "payment_claims.utr": { $type: "string" } } }] })),
        replaceMethod(Order, "findOne", async () => order),
        replaceMethod(Order, "exists", async () => null),
        replaceMethod(Order, "findOneAndUpdate", async (_filter: unknown, update: unknown) => {
            updates.push(update);
            return { ...order, payment_status: "pending_verification", payment_utr: "ABC12345678" };
        }),
    ];
    try {
        const response = await callRouteHandler("/:orderId/payment-proof", {
            params: { orderId: "507f1f77bcf86cd799439011" },
            body: { utr: " abc12345678 " },
            user: { userId: "customer-1", role: "customer" },
            app: { get: () => undefined },
        }, "post");
        assert.equal(response.statusCode, 200);
        assert.deepEqual(response.body, {
            success: true,
            message: "Payment details submitted. Waiting for shop verification.",
            order: {
                id: "507f1f77bcf86cd799439011",
                status: "awaiting_payment",
                paymentStatus: "pending_verification",
                paymentUtr: "ABC12345678",
            },
        });
        const update = updates[0] as { $set: Record<string, unknown>; $push: Record<string, unknown> };
        assert.equal(update.$set.payment_status, "pending_verification");
        assert.equal(update.$set.payment_utr, "ABC12345678");
        assert.equal("status" in update.$set, false);
        assert.deepEqual(update.$push.payment_claims, {
            utr: "ABC12345678",
            submitted_at: update.$set.payment_submitted_at,
            status: "pending_verification",
        });
    } finally {
        for (const restore of restores.reverse()) restore();
    }
});

test("safe Razorpay logging uses a generic fallback for missing or invalid statuses", async () => {
    const invalidErrors: unknown[] = [
        undefined,
        new Error("provider error detail"),
        {},
        { statusCode: "502" },
        { statusCode: 99 },
        { statusCode: 600 },
        { statusCode: 502.5 },
        { statusCode: Number.NaN },
    ];

    for (const error of invalidErrors) {
        const { calls } = await captureConsoleError(() =>
            logRazorpayFailure("payment verification", error)
        );

        assert.deepEqual(calls, [
            ["Razorpay payment verification failed."],
        ]);
    }
});

test("safe Razorpay logging excludes provider, request, and payment details", async () => {
    const sensitiveValues = [
        "provider message canary",
        "provider description canary",
        "provider body canary",
        "credential canary",
        "authorization canary",
        "payment id canary",
        "order id canary",
        "signature canary",
        "customer canary",
        "payment method canary",
        "request metadata canary",
    ];
    const error = {
        statusCode: 422,
        message: sensitiveValues[0],
        error: {
            description: sensitiveValues[1],
            body: sensitiveValues[2],
            payment_id: sensitiveValues[5],
            order_id: sensitiveValues[6],
            signature: sensitiveValues[7],
            customer: sensitiveValues[8],
            method: sensitiveValues[9],
        },
        credentials: sensitiveValues[3],
        request: {
            metadata: sensitiveValues[10],
            headers: { authorization: sensitiveValues[4] },
        },
        response: { data: sensitiveValues[2] },
    };

    const { calls } = await captureConsoleError(() =>
        logRazorpayFailure("payment verification", error)
    );
    const loggedText = calls
        .flat()
        .filter((entry): entry is string => typeof entry === "string")
        .join(" ");

    assert.deepEqual(calls, [
        ["Razorpay payment verification failed (HTTP 422)."],
    ]);
    for (const value of sensitiveValues) {
        assert.equal(loggedText.includes(value), false);
    }
});

test("payment order creation retains its generic error response", async () => {
    const restoreFindOne = replaceMethod(Order, "findOne", async () => {
        throw { statusCode: 503, error: { description: "provider detail" } };
    });

    try {
        const { result: response, calls } = await captureConsoleError(() =>
            callRouteHandler("/:orderId/create-payment", {
                params: { orderId: "507f1f77bcf86cd799439011" },
                user: { userId: "customer-1", role: "customer" },
            })
        );

        assert.equal(response.statusCode, 500);
        assert.deepEqual(response.body, {
            success: false,
            message: "Unable to create payment order",
        });
        assert.deepEqual(calls, [
            ["Razorpay order creation failed (HTTP 503)."],
        ]);
    } finally {
        restoreFindOne();
    }
});

test("payment verification retains its generic error response", async () => {
    const restoreFindOne = replaceMethod(Order, "findOne", async () => {
        throw { statusCode: 502, error: { description: "provider detail" } };
    });

    try {
        const { result: response, calls } = await captureConsoleError(() =>
            callRouteHandler("/:orderId/verify-payment", {
                params: { orderId: "507f1f77bcf86cd799439011" },
                body: {
                    razorpay_order_id: "order-canary",
                    razorpay_payment_id: "payment-canary",
                    razorpay_signature: "signature-canary",
                },
                user: { userId: "customer-1", role: "customer" },
            })
        );

        assert.equal(response.statusCode, 500);
        assert.deepEqual(response.body, {
            success: false,
            message: "Unable to verify payment",
        });
        assert.deepEqual(calls, [
            ["Razorpay payment verification failed (HTTP 502)."],
        ]);
    } finally {
        restoreFindOne();
    }
});

const customerOrderBody = {
    shopId: "507f1f77bcf86cd799439011",
    fileId: "507f1f77bcf86cd799439022",
};

const ownedUpload = {
    _id: customerOrderBody.fileId,
    file_name: "assignment.pdf",
    file_path: "uploads/opaque.pdf",
    file_type: "application/pdf",
    file_size: 1024,
    total_pages: 2,
};

const eligibleShop = {
    _id: customerOrderBody.shopId,
    approvalStatus: "approved",
    is_open: true,
    payment_qr_url: "",
    upi_id: "",
};

function customerOrderRequest(
    role = "customer",
    body: Record<string, unknown> = customerOrderBody,
    key = "test-key-order-create-0001"
) {
    return {
        body,
        headers: { "idempotency-key": key },
        user: { userId: "customer-1", role },
    };
}

function expectedOrderFingerprint(
    overrides: Record<string, unknown> = {}
): string {
    const normalizedRequest = {
        shopId: customerOrderBody.shopId,
        fileId: customerOrderBody.fileId,
        copies: 1,
        paperSize: "A4",
        sides: "single",
        pageSelection: "all",
        customPages: "",
        colorPages: "",
        bwPages: "",
        pagesPerSide: 1,
        ...overrides,
    };
    return createHash("sha256")
        .update(JSON.stringify(normalizedRequest))
        .digest("hex");
}

function expectedIdempotentOrderNumber(
    customerId: string,
    key: string
): string {
    const digest = createHash("sha256")
        .update(`printnai-order-idempotency:v1\0${customerId}\0${key}`)
        .digest("hex");
    return `PN-${digest}`;
}

function makeStoredOrder(
    customerId: string,
    key: string,
    fingerprint: string,
    id = "existing-order-id"
) {
    return {
        _id: { toString: () => id },
        order_number: expectedIdempotentOrderNumber(customerId, key),
        idempotency_fingerprint: fingerprint,
        customer_id: { toString: () => customerId },
        shop_id: { toString: () => customerOrderBody.shopId },
        file_id: { toString: () => customerOrderBody.fileId },
        file_name: ownedUpload.file_name,
        total_pages: 2,
        copies: 1,
        paper_size: "A4",
        sides: "single",
        color_mode: "bw",
        pageSelection: "all",
        customPages: "",
        colorPages: "",
        bwPages: "",
        pagesPerSide: 1,
        status: "placed",
    };
}

test("customer order creation rejects unauthenticated requests", async () => {
    const response = new MockResponse();
    await Promise.resolve(
        getRouteHandlerAt("/", 0, "post")(
            { headers: {} } as never,
            response as unknown as Response,
            (() => undefined) as NextFunction
        )
    );

    assert.equal(response.statusCode, 401);
    assert.deepEqual(response.body, {
        success: false,
        message: "Authentication required",
    });
});

test("shop owners and admins cannot create customer orders", async () => {
    const restoreFileLookup = replaceMethod(UploadedFile, "findOne", async () => {
        assert.fail("Non-customer roles must be rejected before file lookup");
    });
    const restoreShopLookup = replaceMethod(Shop, "findById", async () => {
        assert.fail("Non-customer roles must be rejected before shop lookup");
    });
    const restoreOrderCreate = replaceMethod(Order, "create", async () => {
        assert.fail("Non-customer roles must not create orders");
    });

    try {
        for (const role of ["shop_owner", "admin"]) {
            const response = await callRouteHandler(
                "/",
                customerOrderRequest(role),
                "post"
            );
            assert.equal(response.statusCode, 403);
            assert.deepEqual(response.body, {
                success: false,
                message: "Only customers can create orders",
            });
        }
    } finally {
        restoreOrderCreate();
        restoreShopLookup();
        restoreFileLookup();
    }
});

test("customer cannot create an order from another customer's upload", async () => {
    let orderCreated = false;
    const restoreExistingOrderLookup = replaceMethod(
        Order,
        "findOne",
        () => orderQuery(null)
    );
    const restoreFileLookup = replaceMethod(
        UploadedFile,
        "findOne",
        async (filter: Record<string, unknown>) => {
            assert.deepEqual(filter, {
                _id: customerOrderBody.fileId,
                user_id: "customer-1",
            });
            return null;
        }
    );
    const restoreShopLookup = replaceMethod(Shop, "findById", async () => {
        assert.fail("Shop lookup must not run when the file is not owned");
    });
    const restoreOrderCreate = replaceMethod(Order, "create", async () => {
        orderCreated = true;
    });

    try {
        const response = await callRouteHandler(
            "/",
            customerOrderRequest(),
            "post"
        );
        assert.equal(response.statusCode, 404);
        assert.deepEqual(response.body, {
            success: false,
            message: "Uploaded file not found",
        });
        assert.equal(orderCreated, false);
    } finally {
        restoreOrderCreate();
        restoreShopLookup();
        restoreFileLookup();
        restoreExistingOrderLookup();
    }
});

for (const [description, shop] of [
    ["unapproved", { ...eligibleShop, approvalStatus: "pending" }],
    ["closed", { ...eligibleShop, is_open: false }],
] as const) {
    test(`customer order creation rejects a ${description} shop`, async () => {
        const restoreExistingOrderLookup = replaceMethod(
            Order,
            "findOne",
            () => orderQuery(null)
        );
        const restoreFileLookup = replaceMethod(
            UploadedFile,
            "findOne",
            async () => ownedUpload
        );
        const restoreShopLookup = replaceMethod(
            Shop,
            "findById",
            async () => shop
        );
        const restoreOrderCreate = replaceMethod(Order, "create", async () => {
            assert.fail("Unavailable shop must not create an order");
        });

        try {
            const response = await callRouteHandler(
                "/",
                customerOrderRequest(),
                "post"
            );
            assert.equal(response.statusCode, 409);
            assert.deepEqual(response.body, {
                success: false,
                message: "Selected shop is not available for new orders.",
            });
        } finally {
            restoreOrderCreate();
            restoreShopLookup();
            restoreFileLookup();
            restoreExistingOrderLookup();
        }
    });
}

test("customer order creation preserves behavior for an approved open shop", async () => {
    let createdDocument: Record<string, unknown> | undefined;
    const restoreExistingOrderLookup = replaceMethod(
        Order,
        "findOne",
        () => orderQuery(null)
    );
    const restoreFileLookup = replaceMethod(
        UploadedFile,
        "findOne",
        async (filter: Record<string, unknown>) => {
            assert.deepEqual(filter, {
                _id: customerOrderBody.fileId,
                user_id: "customer-1",
            });
            return ownedUpload;
        }
    );
    const restoreShopLookup = replaceMethod(
        Shop,
        "findById",
        async (shopId: string) => {
            assert.equal(shopId, customerOrderBody.shopId);
            return eligibleShop;
        }
    );
    const restoreOrderCreate = replaceMethod(
        Order,
        "create",
        async (document: Record<string, unknown>) => {
            createdDocument = document;
            return {
                _id: "order-1",
                order_number: document.order_number,
                shop_id: document.shop_id,
                file_id: document.file_id,
                file_name: document.file_name,
                total_pages: document.total_pages,
                copies: document.copies,
                paper_size: document.paper_size,
                sides: document.sides,
                color_mode: document.color_mode,
                pageSelection: document.pageSelection,
                customPages: document.customPages,
                colorPages: document.colorPages,
                bwPages: document.bwPages,
                pagesPerSide: document.pagesPerSide,
                status: document.status,
            };
        }
    );

    try {
        const response = await callRouteHandler(
            "/",
            customerOrderRequest("customer", {
                ...customerOrderBody,
                customerId: "attacker-controlled-id",
                role: "admin",
            }),
            "post"
        );

        assert.equal(response.statusCode, 201);
        assert.equal(createdDocument?.customer_id, "customer-1");
        assert.equal(createdDocument?.shop_id, eligibleShop._id);
        assert.equal(createdDocument?.file_id, ownedUpload._id);
        assert.equal(createdDocument?.status, "placed");
        assert.equal(
            createdDocument?.order_number,
            expectedIdempotentOrderNumber(
                "customer-1",
                "test-key-order-create-0001"
            )
        );
        assert.equal(
            createdDocument?.idempotency_fingerprint,
            expectedOrderFingerprint()
        );
        assert.deepEqual(response.body, {
            success: true,
            message: "Print order created successfully",
            order: {
                id: "order-1",
                orderNumber: createdDocument?.order_number,
                shopId: eligibleShop._id,
                fileId: ownedUpload._id,
                fileName: "assignment.pdf",
                totalPages: 2,
                copies: 1,
                paperSize: "A4",
                sides: "single",
                colorMode: "bw",
                pageSelection: "all",
                customPages: "",
                colorPages: "",
                bwPages: "",
                pagesPerSide: 1,
                status: "placed",
            },
        });
    } finally {
        restoreOrderCreate();
        restoreShopLookup();
        restoreFileLookup();
        restoreExistingOrderLookup();
    }
});

test("same idempotency key and normalized payload return the existing order", async () => {
    const key = "test-key-order-replay-0001";
    const existingOrder = makeStoredOrder(
        "customer-1",
        key,
        expectedOrderFingerprint()
    );
    const restoreOrderLookup = replaceMethod(
        Order,
        "findOne",
        (filter: Record<string, unknown>) => {
            assert.deepEqual(filter, {
                customer_id: "customer-1",
                order_number: expectedIdempotentOrderNumber("customer-1", key),
            });
            return orderQuery(existingOrder);
        }
    );
    const restoreFileLookup = replaceMethod(UploadedFile, "findOne", async () => {
        assert.fail("A replay should return before upload lookup");
    });
    const restoreOrderCreate = replaceMethod(Order, "create", async () => {
        assert.fail("A replay must not create another order");
    });

    try {
        const response = await callRouteHandler(
            "/",
            customerOrderRequest(
                "customer",
                {
                    ...customerOrderBody,
                    shopId: customerOrderBody.shopId.toUpperCase(),
                    fileId: customerOrderBody.fileId.toUpperCase(),
                    copies: "1",
                    pagesPerSide: "1",
                },
                key
            ),
            "post"
        );
        assert.equal(response.statusCode, 200);
        assert.equal(
            (response.body as { order: { id: string } }).order.id,
            "existing-order-id"
        );
    } finally {
        restoreOrderCreate();
        restoreFileLookup();
        restoreOrderLookup();
    }
});

test("same idempotency key with a different payload returns conflict", async () => {
    const key = "test-key-order-conflict-0001";
    const existingOrder = makeStoredOrder(
        "customer-1",
        key,
        expectedOrderFingerprint()
    );
    const restoreOrderLookup = replaceMethod(
        Order,
        "findOne",
        () => orderQuery(existingOrder)
    );
    const restoreOrderCreate = replaceMethod(Order, "create", async () => {
        assert.fail("A conflicting replay must not create another order");
    });

    try {
        const response = await callRouteHandler(
            "/",
            customerOrderRequest(
                "customer",
                { ...customerOrderBody, copies: 2 },
                key
            ),
            "post"
        );
        assert.equal(response.statusCode, 409);
        assert.deepEqual(response.body, {
            success: false,
            message: "Idempotency key conflicts with a different order request.",
        });
    } finally {
        restoreOrderCreate();
        restoreOrderLookup();
    }
});

test("concurrent identical order requests create one order and replay its result", async () => {
    const key = "test-key-order-concurrent-0001";
    const ordersByNumber = new Map<string, ReturnType<typeof makeStoredOrder>>();
    let createCount = 0;
    const restoreOrderLookup = replaceMethod(
        Order,
        "findOne",
        (filter: Record<string, unknown>) =>
            orderQuery(ordersByNumber.get(String(filter.order_number)) ?? null)
    );
    const restoreFileLookup = replaceMethod(
        UploadedFile,
        "findOne",
        async () => ownedUpload
    );
    const restoreShopLookup = replaceMethod(
        Shop,
        "findById",
        async () => eligibleShop
    );
    const restoreOrderCreate = replaceMethod(
        Order,
        "create",
        async (document: Record<string, unknown>) => {
            createCount += 1;
            const orderNumber = String(document.order_number);
            if (ordersByNumber.has(orderNumber)) {
                throw Object.assign(new Error("duplicate key"), { code: 11000 });
            }
            const order = makeStoredOrder(
                "customer-1",
                key,
                String(document.idempotency_fingerprint),
                "concurrent-order-id"
            );
            ordersByNumber.set(orderNumber, order);
            return order;
        }
    );

    try {
        const responses = await Promise.all([
            callRouteHandler(
                "/",
                customerOrderRequest("customer", customerOrderBody, key),
                "post"
            ),
            callRouteHandler(
                "/",
                customerOrderRequest("customer", customerOrderBody, key),
                "post"
            ),
        ]);
        assert.deepEqual(
            responses.map((response) => response.statusCode).sort(),
            [200, 201]
        );
        assert.equal(createCount, 2);
        assert.equal(ordersByNumber.size, 1);
        assert.deepEqual(
            responses.map(
                (response) => (response.body as { order: { id: string } }).order.id
            ),
            ["concurrent-order-id", "concurrent-order-id"]
        );
    } finally {
        restoreOrderCreate();
        restoreShopLookup();
        restoreFileLookup();
        restoreOrderLookup();
    }
});

test("retry after an uncertain create response returns the persisted order", async () => {
    const key = "test-key-order-retry-0001";
    let persistedOrder: ReturnType<typeof makeStoredOrder> | null = null;
    let createCount = 0;
    const restoreOrderLookup = replaceMethod(
        Order,
        "findOne",
        (filter: Record<string, unknown>) =>
            orderQuery(
                String(filter.order_number) === persistedOrder?.order_number
                    ? persistedOrder
                    : null
            )
    );
    const restoreFileLookup = replaceMethod(
        UploadedFile,
        "findOne",
        async () => ownedUpload
    );
    const restoreShopLookup = replaceMethod(
        Shop,
        "findById",
        async () => eligibleShop
    );
    const restoreOrderCreate = replaceMethod(
        Order,
        "create",
        async (document: Record<string, unknown>) => {
            createCount += 1;
            persistedOrder = makeStoredOrder(
                "customer-1",
                key,
                String(document.idempotency_fingerprint),
                "retry-order-id"
            );
            throw new Error("Simulated response-path network failure");
        }
    );

    try {
        const request = customerOrderRequest("customer", customerOrderBody, key);
        const { result: firstResponse } = await captureConsoleError(() =>
            callRouteHandler("/", request, "post")
        );
        const retryResponse = await callRouteHandler("/", request, "post");
        assert.equal(firstResponse.statusCode, 500);
        assert.equal(retryResponse.statusCode, 200);
        assert.equal(
            (retryResponse.body as { order: { id: string } }).order.id,
            "retry-order-id"
        );
        assert.equal(createCount, 1);
    } finally {
        restoreOrderCreate();
        restoreShopLookup();
        restoreFileLookup();
        restoreOrderLookup();
    }
});

test("different keys create separate orders for the same customer", async () => {
    const ordersByNumber = new Map<string, ReturnType<typeof makeStoredOrder>>();
    let createCount = 0;
    const restoreOrderLookup = replaceMethod(
        Order,
        "findOne",
        (filter: Record<string, unknown>) =>
            orderQuery(ordersByNumber.get(String(filter.order_number)) ?? null)
    );
    const restoreFileLookup = replaceMethod(
        UploadedFile,
        "findOne",
        async () => ownedUpload
    );
    const restoreShopLookup = replaceMethod(
        Shop,
        "findById",
        async () => eligibleShop
    );
    const restoreOrderCreate = replaceMethod(
        Order,
        "create",
        async (document: Record<string, unknown>) => {
            createCount += 1;
            const orderNumber = String(document.order_number);
            const order = makeStoredOrder(
                "customer-1",
                createCount === 1
                    ? "test-key-order-distinct-0001"
                    : "test-key-order-distinct-0002",
                String(document.idempotency_fingerprint),
                `distinct-order-${createCount}`
            );
            ordersByNumber.set(orderNumber, order);
            return order;
        }
    );

    try {
        const first = await callRouteHandler(
            "/",
            customerOrderRequest(
                "customer",
                customerOrderBody,
                "test-key-order-distinct-0001"
            ),
            "post"
        );
        const second = await callRouteHandler(
            "/",
            customerOrderRequest(
                "customer",
                customerOrderBody,
                "test-key-order-distinct-0002"
            ),
            "post"
        );
        assert.equal(first.statusCode, 201);
        assert.equal(second.statusCode, 201);
        assert.equal(createCount, 2);
        assert.notEqual(
            (first.body as { order: { id: string } }).order.id,
            (second.body as { order: { id: string } }).order.id
        );
    } finally {
        restoreOrderCreate();
        restoreShopLookup();
        restoreFileLookup();
        restoreOrderLookup();
    }
});

test("the same key is isolated between different customers", async () => {
    const key = "test-key-customer-scope-0001";
    const ordersByNumber = new Map<string, ReturnType<typeof makeStoredOrder>>();
    let createCount = 0;
    const restoreOrderLookup = replaceMethod(
        Order,
        "findOne",
        (filter: Record<string, unknown>) =>
            orderQuery(ordersByNumber.get(String(filter.order_number)) ?? null)
    );
    const restoreFileLookup = replaceMethod(
        UploadedFile,
        "findOne",
        async () => ownedUpload
    );
    const restoreShopLookup = replaceMethod(
        Shop,
        "findById",
        async () => eligibleShop
    );
    const restoreOrderCreate = replaceMethod(
        Order,
        "create",
        async (document: Record<string, unknown>) => {
            createCount += 1;
            const customerId = String(document.customer_id);
            const order = makeStoredOrder(
                customerId,
                key,
                String(document.idempotency_fingerprint),
                `scoped-order-${createCount}`
            );
            ordersByNumber.set(String(document.order_number), order);
            return order;
        }
    );

    try {
        const first = await callRouteHandler(
            "/",
            customerOrderRequest("customer", customerOrderBody, key),
            "post"
        );
        const secondRequest = customerOrderRequest(
            "customer",
            customerOrderBody,
            key
        );
        secondRequest.user.userId = "customer-2";
        const second = await callRouteHandler("/", secondRequest, "post");
        assert.equal(first.statusCode, 201);
        assert.equal(second.statusCode, 201);
        assert.equal(createCount, 2);
        assert.notEqual(
            (first.body as { order: { orderNumber: string } }).order.orderNumber,
            (second.body as { order: { orderNumber: string } }).order.orderNumber
        );
    } finally {
        restoreOrderCreate();
        restoreShopLookup();
        restoreFileLookup();
        restoreOrderLookup();
    }
});
