import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { after, test } from "node:test";
import path from "node:path";
import type { Request, RequestHandler, Response } from "express";

const originalEnvironment = {
    ADMIN_EMAIL: process.env.ADMIN_EMAIL,
    JWT_SECRET: process.env.JWT_SECRET,
    NODE_ENV: process.env.NODE_ENV,
    RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET,
};

process.env.ADMIN_EMAIL = "admin@example.test";
process.env.JWT_SECRET = randomBytes(32).toString("base64url");
process.env.NODE_ENV = "development";
process.env.RAZORPAY_KEY_ID = randomBytes(12).toString("hex");
process.env.RAZORPAY_KEY_SECRET = randomBytes(32).toString("base64url");

const [
    { default: adminRouter },
    { default: ordersRouter },
    { default: shopRouter },
    { default: shopsRouter },
    { createOwnerVerificationToken, createToken },
    { User },
    { Order },
    { Shop },
] = await Promise.all([
    import("./admin.js"),
    import("./orders.js"),
    import("./shop.js"),
    import("./shops.js"),
    import("../auth.js"),
    import("../models/User.js"),
    import("../models/Order.js"),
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
    methods: Record<string, boolean>;
    stack: Array<{ handle: RequestHandler }>;
};

type RouterStack = {
    stack: Array<{ route?: RegisteredRoute }>;
    handle: (
        request: Request,
        response: Response,
        next: (error?: unknown) => void
    ) => void;
};

type MockQuery = Promise<unknown> & {
    maxTimeMS(milliseconds: number): MockQuery;
    select(fields: string): MockQuery;
    sort(fields: Record<string, number>): MockQuery;
    lean(): MockQuery;
};

function queryResult(result: unknown): MockQuery {
    const query = Promise.resolve(result) as MockQuery;
    query.maxTimeMS = () => query;
    query.select = () => query;
    query.sort = () => query;
    query.lean = () => query;
    return query;
}

function queryFailure(error: unknown): MockQuery {
    const query = Promise.reject(error) as MockQuery;
    query.maxTimeMS = () => query;
    query.select = () => query;
    query.sort = () => query;
    query.lean = () => query;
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

function authenticatedUser(
    userId: string,
    role: string,
    overrides: Record<string, unknown> = {}
) {
    return {
        _id: { toString: () => userId },
        role,
        isActive: true,
        email: `${role}@example.test`,
        ...overrides,
    };
}

type DispatchOptions = {
    userId?: string;
    role?: string;
    headers?: Record<string, string>;
    body?: unknown;
    query?: Record<string, unknown>;
    io?: unknown;
};

async function dispatch(
    router: object,
    method: string,
    url: string,
    options: DispatchOptions = {}
): Promise<{ statusCode: number; body: unknown; downloaded: boolean }> {
    const stack = router as RouterStack;
    let finish!: (result: {
        statusCode: number;
        body: unknown;
        downloaded: boolean;
    }) => void;
    let fail!: (error: unknown) => void;
    const completed = new Promise<{
        statusCode: number;
        body: unknown;
        downloaded: boolean;
    }>((resolve, reject) => {
        finish = resolve;
        fail = reject;
    });

    const result = {
        statusCode: 200,
        body: undefined as unknown,
        downloaded: false,
    };
    const response = {
        locals: {},
        status(code: number) {
            result.statusCode = code;
            return this;
        },
        json(body: unknown) {
            result.body = body;
            finish({ ...result });
            return this;
        },
        download() {
            result.downloaded = true;
            finish({ ...result });
            return this;
        },
    };
    const headers = { ...options.headers };
    if (options.userId && options.role) {
        headers.authorization = `Bearer ${createToken(
            options.userId,
            options.role
        )}`;
    }

    const request = {
        app: {
            get: (key: string) => key === "io" ? options.io : undefined,
        },
        baseUrl: "",
        body: options.body ?? {},
        headers,
        method,
        originalUrl: url,
        params: {},
        query: options.query ?? {},
        url,
    };

    stack.handle(
        request as unknown as Request,
        response as unknown as Response,
        (error) => {
            if (error) {
                fail(error);
            } else {
                finish({ ...result });
            }
        }
    );
    return completed;
}

function registeredRoutes(router: object): RegisteredRoute[] {
    return (router as RouterStack).stack
        .map((layer) => layer.route)
        .filter((route): route is RegisteredRoute => route !== undefined);
}

test("public shop catalog query uses a 5000 ms deadline", async () => {
    const deadlines: number[] = [];
    const sorts: Array<Record<string, number>> = [];
    const query = Promise.resolve([]) as MockQuery;
    query.maxTimeMS = (milliseconds) => {
        deadlines.push(milliseconds);
        return query;
    };
    query.sort = (fields) => {
        sorts.push(fields);
        return query;
    };
    const restoreShopFind = replaceMethod(Shop, "find", () => query);

    try {
        const response = await dispatch(shopsRouter, "GET", "/");
        assert.equal(response.statusCode, 200);
        assert.deepEqual(deadlines, [5000]);
        assert.deepEqual(sorts, [{ distance_km: 1 }]);
    } finally {
        restoreShopFind();
    }
});

test("public shop detail query uses a 5000 ms deadline and approved-only filter", async () => {
    const shopId = "507f1f77bcf86cd799439011";
    const deadlines: number[] = [];
    const filters: unknown[] = [];
    const query = Promise.resolve({
        _id: { toString: () => shopId },
        name: "Approved shop",
        address: "Main Street",
        latitude: 12.3,
        longitude: 45.6,
        distance_km: 1.5,
        wait_minutes: 10,
        is_open: true,
    }) as MockQuery;
    query.maxTimeMS = (milliseconds) => {
        deadlines.push(milliseconds);
        return query;
    };
    const restoreShopFindOne = replaceMethod(
        Shop,
        "findOne",
        (filter: unknown) => {
            filters.push(filter);
            return query;
        }
    );

    try {
        const response = await dispatch(
            shopsRouter,
            "GET",
            `/${shopId}`
        );

        assert.equal(response.statusCode, 200);
        assert.deepEqual(deadlines, [5000]);
        assert.deepEqual(filters, [
            { _id: shopId, approvalStatus: "approved" },
        ]);
        assert.deepEqual(response.body, {
            success: true,
            shop: {
                id: shopId,
                name: "Approved shop",
                address: "Main Street",
                latitude: 12.3,
                longitude: 45.6,
                distanceKm: 1.5,
                waitMinutes: 10,
                isOpen: true,
            },
        });
    } finally {
        restoreShopFindOne();
    }
});

test("shop profile query uses a 5000 ms deadline and preserves owner checks and responses", async () => {
    const shopId = "shop-1";
    const deadlines: number[] = [];
    const filters: unknown[] = [];
    const shop = {
        _id: { toString: () => shopId },
        name: "Owner shop",
        address: "Main Street",
        owner_name: "Shop owner",
        phone: "1234567890",
        city: "City",
        state: "State",
        pincode: "123456",
        shop_photo_url: "shop-photo",
        prices: { bw: 1, color: 2 },
        distance_km: 1.5,
        latitude: 12.3,
        longitude: 45.6,
        wait_minutes: 10,
        is_open: true,
        upi_id: "owner@upi",
        payment_qr_url: "payment-qr",
    };
    const restoreUserFindById = replaceMethod(
        User,
        "findById",
        (userId: string) =>
            queryResult(
                userId === "owner-1"
                    ? authenticatedUser(userId, "shop_owner")
                    : authenticatedUser(userId, "customer")
            )
    );
    let shopLookupCount = 0;
    const restoreShopFindOne = replaceMethod(
        Shop,
        "findOne",
        (filter: unknown) => {
            filters.push(filter);
            const result = shopLookupCount++ === 0 ? shop : null;
            const query = Promise.resolve(result) as MockQuery;
            query.maxTimeMS = (milliseconds) => {
                deadlines.push(milliseconds);
                return query;
            };
            return query;
        }
    );

    try {
        const ownerProfile = await dispatch(
            shopsRouter,
            "GET",
            "/profile",
            { userId: "owner-1", role: "shop_owner" }
        );
        const missingProfile = await dispatch(
            shopsRouter,
            "GET",
            "/profile",
            { userId: "owner-1", role: "shop_owner" }
        );
        const customerProfile = await dispatch(
            shopsRouter,
            "GET",
            "/profile",
            { userId: "customer-1", role: "customer" }
        );

        assert.equal(ownerProfile.statusCode, 200);
        assert.deepEqual(ownerProfile.body, {
            success: true,
            shop: {
                id: shopId,
                name: "Owner shop",
                address: "Main Street",
                ownerName: "Shop owner",
                phone: "1234567890",
                city: "City",
                state: "State",
                pincode: "123456",
                shopPhotoUrl: "shop-photo",
                prices: { bw: 1, color: 2 },
                distanceKm: 1.5,
                latitude: 12.3,
                longitude: 45.6,
                waitMinutes: 10,
                isOpen: true,
                upiId: "owner@upi",
                paymentQrUrl: "payment-qr",
            },
        });
        assert.equal(missingProfile.statusCode, 404);
        assert.deepEqual(missingProfile.body, {
            success: false,
            message: "Shop profile not created yet",
        });
        assert.equal(customerProfile.statusCode, 403);
        assert.deepEqual(customerProfile.body, {
            success: false,
            message: "Shop owner access required",
        });
        assert.deepEqual(deadlines, [5000, 5000]);
        assert.deepEqual(filters, [
            { owner_id: "owner-1" },
            { owner_id: "owner-1" },
        ]);
    } finally {
        restoreShopFindOne();
        restoreUserFindById();
    }
});

test("shop profile update bounds both owner-scoped queries and preserves validation and responses", async () => {
    const ownerId = "owner-1";
    const existingShop = {
        prices: {
            bw_single: 1,
            bw_double: 3,
            color_single: 4,
            color_double: 5,
        },
    };
    const updatedShop = {
        _id: { toString: () => "shop-1" },
        name: "Updated Shop",
        address: "1 Main Street",
        owner_name: "Shop Owner",
        phone: "1234567890",
        city: "City",
        state: "State",
        pincode: "123456",
        shop_photo_url: "shop-photo",
        prices: {
            bw_single: 2,
            bw_double: 3,
            color_single: 4,
            color_double: 5,
        },
        distance_km: 1.5,
        latitude: 12.3,
        longitude: 45.6,
        wait_minutes: 10,
        is_open: true,
        upi_id: "merchant@bank",
        payment_qr_url: "payment-qr",
    };
    const profileBody = {
        name: " Updated Shop ",
        address: " 1 Main Street ",
        ownerName: " Shop Owner ",
        phone: " 1234567890 ",
        city: " City ",
        state: " State ",
        pincode: "123456",
        prices: { bw_single: 2 },
        upiId: " merchant@bank ",
    };
    const expectedUpdate = {
        $set: {
            name: "Updated Shop",
            address: "1 Main Street",
            owner_id: ownerId,
            upi_id: "merchant@bank",
            owner_name: "Shop Owner",
            phone: "1234567890",
            city: "City",
            state: "State",
            pincode: "123456",
            prices: {
                bw_single: 2,
                bw_double: 3,
                color_single: 4,
                color_double: 5,
            },
        },
    };
    const expectedProfile = {
        id: "shop-1",
        name: "Updated Shop",
        address: "1 Main Street",
        ownerName: "Shop Owner",
        phone: "1234567890",
        city: "City",
        state: "State",
        pincode: "123456",
        shopPhotoUrl: "shop-photo",
        prices: {
            bw_single: 2,
            bw_double: 3,
            color_single: 4,
            color_double: 5,
        },
        distanceKm: 1.5,
        latitude: 12.3,
        longitude: 45.6,
        waitMinutes: 10,
        isOpen: true,
        upiId: "merchant@bank",
        paymentQrUrl: "payment-qr",
    };
    const findFilters: unknown[] = [];
    const updateFilters: unknown[] = [];
    const updates: unknown[] = [];
    const options: unknown[] = [];
    const findDeadlines: number[] = [];
    const updateDeadlines: number[] = [];
    const findError = new Error("shop lookup database details");
    const updateError = new Error("shop update database details");
    const queryWithDeadline = (
        query: MockQuery,
        deadlines: number[]
    ) => {
        query.maxTimeMS = (milliseconds) => {
            deadlines.push(milliseconds);
            return query;
        };
        return query;
    };
    const restoreUserFindById = replaceMethod(
        User,
        "findById",
        (userId: string) =>
            queryResult(
                authenticatedUser(
                    userId,
                    userId === "customer-1" ? "customer" : "shop_owner"
                )
            )
    );
    const restoreShopFindOne = replaceMethod(
        Shop,
        "findOne",
        (filter: unknown) => {
            findFilters.push(filter);
            const callNumber = findFilters.length;
            const query =
                callNumber === 1 || callNumber === 4
                    ? queryResult(existingShop)
                    : callNumber === 2
                        ? queryResult(null)
                        : queryFailure(findError);
            return queryWithDeadline(query, findDeadlines);
        }
    );
    const restoreShopFindOneAndUpdate = replaceMethod(
        Shop,
        "findOneAndUpdate",
        (filter: unknown, update: unknown, queryOptions: unknown) => {
            updateFilters.push(filter);
            updates.push(update);
            options.push(queryOptions);
            const query =
                updates.length < 3
                    ? queryResult(updatedShop)
                    : queryFailure(updateError);
            return queryWithDeadline(query, updateDeadlines);
        }
    );
    const errorLogs: unknown[][] = [];
    const restoreConsoleError = replaceMethod(
        console,
        "error",
        (...args: unknown[]) => {
            errorLogs.push(args);
        }
    );
    const ownerVerification = createOwnerVerificationToken(ownerId);
    const ownerOptions = {
        userId: ownerId,
        role: "shop_owner",
        headers: { "x-owner-verification": ownerVerification },
    };

    try {
        const unauthenticated = await dispatch(
            shopsRouter,
            "PUT",
            "/profile"
        );
        const customer = await dispatch(
            shopsRouter,
            "PUT",
            "/profile",
            { userId: "customer-1", role: "customer" }
        );
        const unverifiedOwner = await dispatch(
            shopsRouter,
            "PUT",
            "/profile",
            { userId: ownerId, role: "shop_owner" }
        );
        const invalidRequiredFields = await dispatch(
            shopsRouter,
            "PUT",
            "/profile",
            {
                ...ownerOptions,
                body: { name: "", address: "Main Street" },
            }
        );
        const invalidPincode = await dispatch(
            shopsRouter,
            "PUT",
            "/profile",
            {
                ...ownerOptions,
                body: { name: "Shop", address: "Main Street", pincode: "123" },
            }
        );
        const invalidPrices = await dispatch(
            shopsRouter,
            "PUT",
            "/profile",
            {
                ...ownerOptions,
                body: {
                    name: "Shop",
                    address: "Main Street",
                    prices: { bw_single: -1 },
                },
            }
        );
        const updatedProfile = await dispatch(
            shopsRouter,
            "PUT",
            "/profile",
            { ...ownerOptions, body: profileBody }
        );
        const createdProfile = await dispatch(
            shopsRouter,
            "PUT",
            "/profile",
            { ...ownerOptions, body: profileBody }
        );
        const failedLookup = await dispatch(
            shopsRouter,
            "PUT",
            "/profile",
            { ...ownerOptions, body: profileBody }
        );
        const failedUpdate = await dispatch(
            shopsRouter,
            "PUT",
            "/profile",
            { ...ownerOptions, body: profileBody }
        );

        assert.equal(unauthenticated.statusCode, 401);
        assert.deepEqual(unauthenticated.body, {
            success: false,
            message: "Authentication required",
        });
        assert.equal(customer.statusCode, 403);
        assert.deepEqual(customer.body, {
            success: false,
            message: "Shop owner access required",
        });
        assert.equal(unverifiedOwner.statusCode, 403);
        assert.deepEqual(unverifiedOwner.body, {
            success: false,
            message: "Owner verification required or expired",
        });
        assert.equal(invalidRequiredFields.statusCode, 400);
        assert.deepEqual(invalidRequiredFields.body, {
            success: false,
            message: "Shop name and address are required",
        });
        assert.equal(invalidPincode.statusCode, 400);
        assert.deepEqual(invalidPincode.body, {
            success: false,
            message: "PIN code must contain exactly 6 digits",
        });
        assert.equal(invalidPrices.statusCode, 400);
        assert.deepEqual(invalidPrices.body, {
            success: false,
            message: "Invalid price: bw_single",
        });
        assert.equal(updatedProfile.statusCode, 200);
        assert.deepEqual(updatedProfile.body, {
            success: true,
            message: "Shop profile updated",
            shop: expectedProfile,
        });
        assert.equal(createdProfile.statusCode, 200);
        assert.deepEqual(createdProfile.body, {
            success: true,
            message: "Shop profile created",
            shop: expectedProfile,
        });
        assert.equal(failedLookup.statusCode, 500);
        assert.deepEqual(failedLookup.body, {
            success: false,
            message: "Failed to save shop profile",
        });
        assert.equal(failedUpdate.statusCode, 500);
        assert.deepEqual(failedUpdate.body, {
            success: false,
            message: "Failed to save shop profile",
        });
        assert.deepEqual(errorLogs, [
            ["Save shop profile error:", findError],
            ["Save shop profile error:", updateError],
        ]);
        assert.deepEqual(findDeadlines, [5000, 5000, 5000, 5000]);
        assert.deepEqual(updateDeadlines, [5000, 5000, 5000]);
        assert.deepEqual(findFilters, [
            { owner_id: ownerId },
            { owner_id: ownerId },
            { owner_id: ownerId },
            { owner_id: ownerId },
        ]);
        assert.deepEqual(updateFilters, [
            { owner_id: ownerId },
            { owner_id: ownerId },
            { owner_id: ownerId },
        ]);
        assert.deepEqual(updates, [
            expectedUpdate,
            {
                $set: {
                    ...expectedUpdate.$set,
                    prices: { bw_single: 2 },
                },
            },
            expectedUpdate,
        ]);
        assert.deepEqual(options, [
            {
                new: true,
                upsert: true,
                runValidators: true,
                setDefaultsOnInsert: true,
            },
            {
                new: true,
                upsert: true,
                runValidators: true,
                setDefaultsOnInsert: true,
            },
            {
                new: true,
                upsert: true,
                runValidators: true,
                setDefaultsOnInsert: true,
            },
        ]);
    } finally {
        restoreConsoleError();
        restoreShopFindOneAndUpdate();
        restoreShopFindOne();
        restoreUserFindById();
    }
});

test("shop location update is owner-scoped, bounded, and preserves validation and responses", async () => {
    const ownerId = "owner-1";
    const deadlines: number[] = [];
    const filters: unknown[] = [];
    const updates: unknown[] = [];
    const options: unknown[] = [];
    const updateError = new Error("private MongoDB update details");
    const shop = {
        _id: { toString: () => "shop-1" },
        name: "Owner shop",
        address: "Main Street",
        owner_name: "Shop owner",
        phone: "1234567890",
        city: "City",
        state: "State",
        pincode: "123456",
        shop_photo_url: "shop-photo",
        prices: { bw: 1, color: 2 },
        distance_km: 1.5,
        latitude: 35.1,
        longitude: -120.2,
        wait_minutes: 10,
        is_open: true,
        upi_id: "owner@upi",
        payment_qr_url: "payment-qr",
    };
    const restoreUserFindById = replaceMethod(
        User,
        "findById",
        (userId: string) =>
            queryResult(authenticatedUser(userId, "shop_owner"))
    );
    const restoreFindOneAndUpdate = replaceMethod(
        Shop,
        "findOneAndUpdate",
        (filter: unknown, update: unknown, queryOptions: unknown) => {
            filters.push(filter);
            updates.push(update);
            options.push(queryOptions);
            const callNumber = updates.length;
            const query =
                callNumber === 1
                    ? queryResult(shop)
                    : callNumber === 2
                        ? queryResult(null)
                        : queryFailure(updateError);
            query.maxTimeMS = (milliseconds) => {
                deadlines.push(milliseconds);
                return query;
            };
            return query;
        }
    );
    const errorLogs: unknown[][] = [];
    const restoreConsoleError = replaceMethod(
        console,
        "error",
        (...args: unknown[]) => {
            errorLogs.push(args);
        }
    );
    const ownerVerification = createOwnerVerificationToken(ownerId);
    const ownerOptions = {
        userId: ownerId,
        role: "shop_owner",
        headers: { "x-owner-verification": ownerVerification },
    };

    try {
        const invalidCoordinates = await dispatch(
            shopsRouter,
            "PATCH",
            "/profile/location",
            {
                ...ownerOptions,
                body: { latitude: "35.1", longitude: -120.2 },
            }
        );
        const savedLocation = await dispatch(
            shopsRouter,
            "PATCH",
            "/profile/location",
            {
                ...ownerOptions,
                body: { latitude: 35.1, longitude: -120.2 },
            }
        );
        const missingShop = await dispatch(
            shopsRouter,
            "PATCH",
            "/profile/location",
            {
                ...ownerOptions,
                body: { latitude: 35.1, longitude: -120.2 },
            }
        );
        const failedUpdate = await dispatch(
            shopsRouter,
            "PATCH",
            "/profile/location",
            {
                ...ownerOptions,
                body: { latitude: 35.1, longitude: -120.2 },
            }
        );

        assert.equal(invalidCoordinates.statusCode, 400);
        assert.deepEqual(invalidCoordinates.body, {
            message: "Valid latitude and longitude are required.",
        });
        assert.equal(savedLocation.statusCode, 200);
        assert.deepEqual(savedLocation.body, {
            message: "Shop location saved successfully.",
            shop: {
                id: "shop-1",
                name: "Owner shop",
                address: "Main Street",
                ownerName: "Shop owner",
                phone: "1234567890",
                city: "City",
                state: "State",
                pincode: "123456",
                shopPhotoUrl: "shop-photo",
                prices: { bw: 1, color: 2 },
                distanceKm: 1.5,
                latitude: 35.1,
                longitude: -120.2,
                waitMinutes: 10,
                isOpen: true,
                upiId: "owner@upi",
                paymentQrUrl: "payment-qr",
            },
        });
        assert.equal(missingShop.statusCode, 404);
        assert.deepEqual(missingShop.body, {
            message:
                "Shop profile not found. Complete shop registration first.",
        });
        assert.equal(failedUpdate.statusCode, 500);
        assert.deepEqual(failedUpdate.body, {
            message: "Unable to save shop location.",
        });
        assert.deepEqual(deadlines, [5000, 5000, 5000]);
        assert.deepEqual(filters, [
            { owner_id: ownerId },
            { owner_id: ownerId },
            { owner_id: ownerId },
        ]);
        assert.deepEqual(updates, [
            { $set: { latitude: 35.1, longitude: -120.2 } },
            { $set: { latitude: 35.1, longitude: -120.2 } },
            { $set: { latitude: 35.1, longitude: -120.2 } },
        ]);
        assert.deepEqual(options, [
            { new: true, runValidators: true },
            { new: true, runValidators: true },
            { new: true, runValidators: true },
        ]);
        assert.deepEqual(errorLogs, [
            ["Save shop location error:", updateError],
        ]);
    } finally {
        restoreConsoleError();
        restoreFindOneAndUpdate();
        restoreUserFindById();
    }
});

test("payment details update uses a 5000 ms deadline and preserves owner checks and responses", async () => {
    const ownerId = "owner-1";
    const filters: unknown[] = [];
    const updates: unknown[] = [];
    const options: unknown[] = [];
    const deadlines: number[] = [];
    const updateError = new Error("private MongoDB update details");
    const shop = {
        _id: { toString: () => "shop-1" },
        get: (field: string) =>
            field === "upi_id" ? "merchant@bank" : "/uploads/payment.png",
    };
    const restoreUserFindById = replaceMethod(
        User,
        "findById",
        (userId: string) =>
            queryResult(
                authenticatedUser(
                    userId,
                    userId === "customer-1" ? "customer" : "shop_owner"
                )
            )
    );
    const restoreFindOneAndUpdate = replaceMethod(
        Shop,
        "findOneAndUpdate",
        (filter: unknown, update: unknown, queryOptions: unknown) => {
            filters.push(filter);
            updates.push(update);
            options.push(queryOptions);
            const callNumber = updates.length;
            const query =
                callNumber === 1
                    ? queryResult(shop)
                    : callNumber === 2
                        ? queryResult(null)
                        : queryFailure(updateError);
            query.maxTimeMS = (milliseconds) => {
                deadlines.push(milliseconds);
                return query;
            };
            return query;
        }
    );
    const errorLogs: unknown[][] = [];
    const restoreConsoleError = replaceMethod(
        console,
        "error",
        (...args: unknown[]) => {
            errorLogs.push(args);
        }
    );
    const ownerVerification = createOwnerVerificationToken(ownerId);
    const ownerOptions = {
        userId: ownerId,
        role: "shop_owner",
        headers: { "x-owner-verification": ownerVerification },
    };

    try {
        const unauthenticated = await dispatch(
            shopsRouter,
            "PATCH",
            "/profile/payment-details"
        );
        const customer = await dispatch(
            shopsRouter,
            "PATCH",
            "/profile/payment-details",
            { userId: "customer-1", role: "customer" }
        );
        const unverifiedOwner = await dispatch(
            shopsRouter,
            "PATCH",
            "/profile/payment-details",
            { userId: ownerId, role: "shop_owner" }
        );
        const invalidPaymentDetails = await dispatch(
            shopsRouter,
            "PATCH",
            "/profile/payment-details",
            {
                ...ownerOptions,
                body: { upiId: "invalid-upi" },
            }
        );
        const savedPaymentDetails = await dispatch(
            shopsRouter,
            "PATCH",
            "/profile/payment-details",
            {
                ...ownerOptions,
                body: { upiId: " merchant@bank " },
            }
        );
        const missingShop = await dispatch(
            shopsRouter,
            "PATCH",
            "/profile/payment-details",
            {
                ...ownerOptions,
                body: { upiId: "merchant@bank" },
            }
        );
        const failedUpdate = await dispatch(
            shopsRouter,
            "PATCH",
            "/profile/payment-details",
            {
                ...ownerOptions,
                body: { upiId: "merchant@bank" },
            }
        );

        assert.equal(unauthenticated.statusCode, 401);
        assert.deepEqual(unauthenticated.body, {
            success: false,
            message: "Authentication required",
        });
        assert.equal(customer.statusCode, 403);
        assert.deepEqual(customer.body, {
            success: false,
            message: "Shop owner access required",
        });
        assert.equal(unverifiedOwner.statusCode, 403);
        assert.deepEqual(unverifiedOwner.body, {
            success: false,
            message: "Owner verification required or expired",
        });
        assert.equal(invalidPaymentDetails.statusCode, 400);
        assert.deepEqual(invalidPaymentDetails.body, {
            success: false,
            message: "Enter a valid UPI ID, such as merchant@bank.",
        });
        assert.equal(savedPaymentDetails.statusCode, 200);
        assert.deepEqual(savedPaymentDetails.body, {
            success: true,
            message: "Payment details saved.",
            shop: {
                id: "shop-1",
                upiId: "merchant@bank",
                paymentQrUrl: "/uploads/payment.png",
            },
        });
        assert.equal(missingShop.statusCode, 404);
        assert.deepEqual(missingShop.body, {
            success: false,
            message: "Create your shop profile first.",
        });
        assert.equal(failedUpdate.statusCode, 500);
        assert.deepEqual(failedUpdate.body, {
            success: false,
            message: "Unable to save payment details.",
        });
        assert.deepEqual(errorLogs, [
            ["Save payment details error:", updateError],
        ]);
        assert.deepEqual(deadlines, [5000, 5000, 5000]);
        assert.deepEqual(filters, [
            { owner_id: ownerId },
            { owner_id: ownerId },
            { owner_id: ownerId },
        ]);
        assert.deepEqual(updates, [
            { $set: { upi_id: "merchant@bank" } },
            { $set: { upi_id: "merchant@bank" } },
            { $set: { upi_id: "merchant@bank" } },
        ]);
        assert.deepEqual(options, [
            { new: true, runValidators: true },
            { new: true, runValidators: true },
            { new: true, runValidators: true },
        ]);
    } finally {
        restoreConsoleError();
        restoreFindOneAndUpdate();
        restoreUserFindById();
    }
});

test("shop image upload routes use one bounded owner-scoped update and preserve files on uncertain writes", async () => {
    type MockUploadFile = {
        fieldname: string;
        originalname: string;
        encoding: string;
        mimetype: string;
        destination: string;
        filename: string;
        path: string;
        size: number;
    };
    type ImageField = "shop_photo_url" | "payment_qr_url";
    type ShopState = Record<ImageField, string>;

    const uploadRoutePaths = [
        "/profile/photo",
        "/profile/payment-qr",
    ];
    const restoreUploadParsers = uploadRoutePaths.map((routePath) => {
        const route = registeredRoutes(shopsRouter).find(
            (registeredRoute) => registeredRoute.path === routePath
        );
        assert.ok(route, `Expected ${routePath} to be registered`);
        const parserLayer = route.stack[route.stack.length - 2];
        assert.ok(parserLayer, `Expected upload parser for ${routePath}`);
        const originalParser = parserLayer.handle;
        parserLayer.handle = ((req, _res, next) => {
            const file = (req.body as { __testFile?: MockUploadFile } | undefined)
                ?.__testFile;
            if (file) {
                Object.defineProperty(req, "file", {
                    configurable: true,
                    value: file,
                });
            }
            next();
        }) as RequestHandler;
        return () => {
            parserLayer.handle = originalParser;
        };
    });

    const updates: Array<{
        filter: unknown;
        update: unknown;
        options: unknown;
    }> = [];
    const deadlines: number[] = [];
    const unlinkedPaths: string[] = [];
    const databaseError = new Error("private MongoDB write details");
    const states = new Map<string, ShopState>();
    let writeCount = 0;
    let saveCount = 0;
    const shopState = (ownerId: string): ShopState => {
        let state = states.get(ownerId);
        if (!state) {
            state = {
                shop_photo_url: "/uploads/shops/previous-photo.jpg",
                payment_qr_url: "/uploads/shops/previous-qr.jpg",
            };
            states.set(ownerId, state);
        }
        return state;
    };
    const shopDocument = (state: ShopState) => ({
        _id: { toString: () => "shop-1" },
        name: "Owner shop",
        address: "Main Street",
        owner_name: "Shop owner",
        phone: "1234567890",
        city: "City",
        state: "State",
        pincode: "123456",
        shop_photo_url: state.shop_photo_url,
        payment_qr_url: state.payment_qr_url,
        prices: { bw_single: 1, bw_double: 2, color_single: 3, color_double: 4 },
        distance_km: 1.5,
        latitude: 12.3,
        longitude: 45.6,
        wait_minutes: 10,
        is_open: true,
        upi_id: "owner@upi",
        set(field: ImageField, value: string) {
            this[field] = value;
        },
        get(field: ImageField) {
            return this[field];
        },
        save: async () => {
            saveCount += 1;
        },
    });
    const restoreUserFindById = replaceMethod(
        User,
        "findById",
        (userId: string) =>
            queryResult(
                authenticatedUser(
                    userId,
                    userId === "customer-1" ? "customer" : "shop_owner"
                )
            )
    );
    const restoreShopFindOneAndUpdate = replaceMethod(
        Shop,
        "findOneAndUpdate",
        (filter: unknown, update: unknown, options: unknown) => {
            updates.push({ filter, update, options });
            const ownerId = (filter as { owner_id: string }).owner_id;
            const set = (update as { $set: Partial<Record<ImageField, string>> }).$set;
            const field = Object.keys(set)[0] as ImageField;
            const newUrl = set[field];
            assert.ok(newUrl);
            const state = shopState(ownerId);
            const query = Promise.resolve().then(() => {
                if (ownerId === "photo-missing" || ownerId === "qr-missing") {
                    return null;
                }

                const previousDocument = shopDocument(state);
                if (ownerId === "photo-before-failure") {
                    throw databaseError;
                }

                state[field] = newUrl;
                writeCount += 1;
                if (ownerId === "qr-ambiguous") {
                    throw databaseError;
                }

                return previousDocument;
            }) as MockQuery;
            query.maxTimeMS = (milliseconds) => {
                deadlines.push(milliseconds);
                return query;
            };
            return query;
        }
    );
    const restoreUnlink = replaceMethod(
        fs,
        "unlink",
        async (filePath: Parameters<typeof fs.unlink>[0]) => {
            unlinkedPaths.push(path.resolve(String(filePath)));
        }
    );
    const errorLogs: unknown[][] = [];
    const restoreConsoleError = replaceMethod(
        console,
        "error",
        (...args: unknown[]) => {
            errorLogs.push(args);
        }
    );
    const uploadOptions = (userId: string, filename: string) => ({
        userId,
        role: "shop_owner",
        headers: {
            "x-owner-verification": createOwnerVerificationToken(userId),
        },
        body: {
            __testFile: {
                fieldname: "image",
                originalname: filename,
                encoding: "7bit",
                mimetype: "image/jpeg",
                destination: "",
                filename,
                path: path.join(
                    process.cwd(),
                    "uploads",
                    "shops",
                    `test-${userId}-${filename}`
                ),
                size: 128,
            } satisfies MockUploadFile,
        },
    });
    const expectedShopProfile = (
        shopPhotoUrl: string,
        paymentQrUrl: string
    ) => ({
        id: "shop-1",
        name: "Owner shop",
        address: "Main Street",
        ownerName: "Shop owner",
        phone: "1234567890",
        city: "City",
        state: "State",
        pincode: "123456",
        shopPhotoUrl,
        prices: {
            bw_single: 1,
            bw_double: 2,
            color_single: 3,
            color_double: 4,
        },
        distanceKm: 1.5,
        latitude: 12.3,
        longitude: 45.6,
        waitMinutes: 10,
        isOpen: true,
        upiId: "owner@upi",
        paymentQrUrl,
    });

    try {
        const unauthenticated = await dispatch(
            shopsRouter,
            "POST",
            "/profile/photo"
        );
        const unverifiedOwner = await dispatch(
            shopsRouter,
            "POST",
            "/profile/payment-qr",
            { userId: "unverified-owner", role: "shop_owner" }
        );
        const customer = await dispatch(
            shopsRouter,
            "POST",
            "/profile/photo",
            { userId: "customer-1", role: "customer" }
        );
        const photoSuccess = await dispatch(
            shopsRouter,
            "POST",
            "/profile/photo",
            uploadOptions("photo-success", "photo-success.jpg")
        );
        const paymentQrSuccess = await dispatch(
            shopsRouter,
            "POST",
            "/profile/payment-qr",
            uploadOptions("photo-success", "qr-success.jpg")
        );
        const photoMissingShop = await dispatch(
            shopsRouter,
            "POST",
            "/profile/photo",
            uploadOptions("photo-missing", "photo-missing.jpg")
        );
        const paymentQrMissingShop = await dispatch(
            shopsRouter,
            "POST",
            "/profile/payment-qr",
            uploadOptions("qr-missing", "qr-missing.jpg")
        );
        const photoBeforeCommitFailure = await dispatch(
            shopsRouter,
            "POST",
            "/profile/photo",
            uploadOptions("photo-before-failure", "photo-before-failure.jpg")
        );
        const paymentQrAmbiguousFailure = await dispatch(
            shopsRouter,
            "POST",
            "/profile/payment-qr",
            uploadOptions("qr-ambiguous", "qr-ambiguous.jpg")
        );
        const missingFile = await dispatch(
            shopsRouter,
            "POST",
            "/profile/photo",
            {
                userId: "no-file",
                role: "shop_owner",
                headers: {
                    "x-owner-verification":
                        createOwnerVerificationToken("no-file"),
                },
            }
        );

        assert.equal(unauthenticated.statusCode, 401);
        assert.deepEqual(unauthenticated.body, {
            success: false,
            message: "Authentication required",
        });
        assert.equal(unverifiedOwner.statusCode, 403);
        assert.deepEqual(unverifiedOwner.body, {
            success: false,
            message: "Owner verification required or expired",
        });
        assert.equal(customer.statusCode, 403);
        assert.deepEqual(customer.body, {
            success: false,
            message: "Shop owner access required",
        });
        assert.equal(photoSuccess.statusCode, 200);
        assert.deepEqual(photoSuccess.body, {
            success: true,
            message: "Shop photo updated",
            url: "/uploads/shops/photo-success.jpg",
            shop: expectedShopProfile(
                "/uploads/shops/photo-success.jpg",
                "/uploads/shops/previous-qr.jpg"
            ),
        });
        assert.equal(paymentQrSuccess.statusCode, 200);
        assert.deepEqual(paymentQrSuccess.body, {
            success: true,
            message: "Payment QR code updated",
            url: "/uploads/shops/qr-success.jpg",
            shop: expectedShopProfile(
                "/uploads/shops/photo-success.jpg",
                "/uploads/shops/qr-success.jpg"
            ),
        });
        assert.equal(missingFile.statusCode, 400);
        assert.deepEqual(missingFile.body, {
            success: false,
            message: "Select a JPG, PNG or WebP image",
        });
        assert.equal(photoMissingShop.statusCode, 404);
        assert.deepEqual(photoMissingShop.body, {
            success: false,
            message: "Create your shop profile before uploading images",
        });
        assert.equal(paymentQrMissingShop.statusCode, 404);
        assert.deepEqual(paymentQrMissingShop.body, {
            success: false,
            message: "Create your shop profile before uploading images",
        });
        assert.equal(photoBeforeCommitFailure.statusCode, 500);
        assert.deepEqual(photoBeforeCommitFailure.body, {
            success: false,
            message: "Failed to upload shop image",
        });
        assert.equal(paymentQrAmbiguousFailure.statusCode, 500);
        assert.deepEqual(paymentQrAmbiguousFailure.body, {
            success: false,
            message: "Failed to upload shop image",
        });
        assert.equal(
            shopState("photo-before-failure").shop_photo_url,
            "/uploads/shops/previous-photo.jpg"
        );
        assert.equal(
            shopState("qr-ambiguous").payment_qr_url,
            "/uploads/shops/qr-ambiguous.jpg"
        );
        assert.deepEqual(errorLogs, [
            ["Shop image upload failed."],
            ["Shop image upload failed."],
        ]);
        assert.equal(updates.length, 6);
        assert.equal(writeCount, 3);
        assert.equal(saveCount, 0);
        assert.deepEqual(deadlines, [
            5000, 5000, 5000, 5000, 5000, 5000,
        ]);
        assert.deepEqual(updates, [
            {
                filter: { owner_id: "photo-success" },
                update: {
                    $set: {
                        shop_photo_url: "/uploads/shops/photo-success.jpg",
                    },
                },
                options: { new: false, runValidators: true },
            },
            {
                filter: { owner_id: "photo-success" },
                update: {
                    $set: {
                        payment_qr_url: "/uploads/shops/qr-success.jpg",
                    },
                },
                options: { new: false, runValidators: true },
            },
            {
                filter: { owner_id: "photo-missing" },
                update: {
                    $set: {
                        shop_photo_url: "/uploads/shops/photo-missing.jpg",
                    },
                },
                options: { new: false, runValidators: true },
            },
            {
                filter: { owner_id: "qr-missing" },
                update: {
                    $set: {
                        payment_qr_url: "/uploads/shops/qr-missing.jpg",
                    },
                },
                options: { new: false, runValidators: true },
            },
            {
                filter: { owner_id: "photo-before-failure" },
                update: {
                    $set: {
                        shop_photo_url:
                            "/uploads/shops/photo-before-failure.jpg",
                    },
                },
                options: { new: false, runValidators: true },
            },
            {
                filter: { owner_id: "qr-ambiguous" },
                update: {
                    $set: {
                        payment_qr_url: "/uploads/shops/qr-ambiguous.jpg",
                    },
                },
                options: { new: false, runValidators: true },
            },
        ]);
        assert.deepEqual(unlinkedPaths, [
            path.join(process.cwd(), "uploads", "shops", "previous-photo.jpg"),
            path.join(process.cwd(), "uploads", "shops", "previous-qr.jpg"),
            path.join(
                process.cwd(),
                "uploads",
                "shops",
                "test-photo-missing-photo-missing.jpg"
            ),
            path.join(
                process.cwd(),
                "uploads",
                "shops",
                "test-qr-missing-qr-missing.jpg"
            ),
        ]);
    } finally {
        restoreConsoleError();
        restoreUnlink();
        restoreShopFindOneAndUpdate();
        restoreUserFindById();
        for (const restoreUploadParser of restoreUploadParsers.reverse()) {
            restoreUploadParser();
        }
    }
});

test("shop payment verification bounds owner-scoped queries and preserves authorization and responses", async () => {
    const ownerId = "owner-1";
    const orderId = "507f1f77bcf86cd799439011";
    const shop = { _id: { toString: () => "shop-1" } };
    const initialOrder = {
        _id: { toString: () => orderId },
        order_number: "PN-1001",
        status: "awaiting_payment",
        payment_status: "not_submitted",
        payment_rejection_reason: "previous reason",
        payment_verified_at: undefined as Date | undefined,
    };
    const shopFilters: unknown[] = [];
    const orderFilters: unknown[] = [];
    const updateFilters: unknown[] = [];
    const updates: unknown[] = [];
    const updateOptions: unknown[] = [];
    const shopDeadlines: number[] = [];
    const orderDeadlines: number[] = [];
    const updateDeadlines: number[] = [];
    const shopLookupError = new Error("shop lookup database details");
    const updateError = new Error("order update database details");
    let notificationAttempts = 0;
    const io = {
        in: (room: string) => ({
            fetchSockets: async () => {
                assert.equal(room, `order:${orderId}`);
                notificationAttempts += 1;
                return [];
            },
        }),
    };
    const shopQueryWithDeadline = (query: MockQuery) => {
        query.maxTimeMS = (milliseconds) => {
            shopDeadlines.push(milliseconds);
            return query;
        };
        return query;
    };
    const restoreUserFindById = replaceMethod(
        User,
        "findById",
        (userId: string) =>
            queryResult(
                authenticatedUser(
                    userId,
                    userId === "customer-1" ? "customer" : "shop_owner"
                )
            )
    );
    const restoreShopFindOne = replaceMethod(
        Shop,
        "findOne",
        (filter: unknown) => {
            shopFilters.push(filter);
            const callNumber = shopFilters.length;
            if (callNumber === 2) {
                return shopQueryWithDeadline(queryResult(null));
            }
            if (callNumber === 8) {
                return shopQueryWithDeadline(queryFailure(shopLookupError));
            }
            return shopQueryWithDeadline(queryResult(shop));
        }
    );
    const restoreOrderFindOne = replaceMethod(
        Order,
        "findOne",
        (filter: unknown) => {
            orderFilters.push(filter);
            const callNumber = orderFilters.length;
            const query = callNumber === 2 || callNumber === 4
                ? queryResult({
                    ...initialOrder,
                    status: "confirmed",
                    payment_status: "verified",
                })
                : queryResult(null);
            query.maxTimeMS = (milliseconds) => {
                orderDeadlines.push(milliseconds);
                return query;
            };
            return query;
        }
    );
    const restoreOrderFindOneAndUpdate = replaceMethod(
        Order,
        "findOneAndUpdate",
        (filter: unknown, update: unknown, options: unknown) => {
            updateFilters.push(filter);
            updates.push(update);
            updateOptions.push(options);
            const callNumber = updates.length;
            const query =
                callNumber === 1
                    ? queryResult({
                        ...initialOrder,
                        status: "confirmed",
                        payment_status: "verified",
                        payment_rejection_reason: "",
                        payment_verified_at: new Date(),
                    })
                    : callNumber === 4
                        ? queryFailure(updateError)
                        : queryResult(null);
            query.maxTimeMS = (milliseconds) => {
                updateDeadlines.push(milliseconds);
                return query;
            };
            return query;
        }
    );
    const errorLogs: unknown[][] = [];
    const restoreConsoleError = replaceMethod(
        console,
        "error",
        (...args: unknown[]) => {
            errorLogs.push(args);
        }
    );
    const requestUrl = `/orders/${orderId}/verify-payment`;
    const manualVerification = {
        verificationMethod: "manual_off_platform",
        evidenceReference: "merchant-ref-1001",
    };

    try {
        const successfulVerification = await dispatch(
            shopsRouter,
            "PATCH",
            requestUrl,
            { userId: ownerId, role: "shop_owner", io, body: manualVerification }
        );
        const missingShop = await dispatch(
            shopsRouter,
            "PATCH",
            requestUrl,
            { userId: ownerId, role: "shop_owner", body: manualVerification }
        );
        const missingOrder = await dispatch(
            shopsRouter,
            "PATCH",
            requestUrl,
            { userId: ownerId, role: "shop_owner", body: manualVerification }
        );
        const invalidPriorStatus = await dispatch(
            shopsRouter,
            "PATCH",
            requestUrl,
            { userId: ownerId, role: "shop_owner", body: manualVerification }
        );
        const failedUpdate = await dispatch(
            shopsRouter,
            "PATCH",
            requestUrl,
            { userId: ownerId, role: "shop_owner", body: manualVerification }
        );
        const wrongOwnership = await dispatch(
            shopsRouter,
            "PATCH",
            requestUrl,
            { userId: ownerId, role: "shop_owner", body: manualVerification }
        );
        const repeatedRequest = await dispatch(
            shopsRouter,
            "PATCH",
            requestUrl,
            { userId: ownerId, role: "shop_owner", io, body: manualVerification }
        );
        const failedShopLookup = await dispatch(
            shopsRouter,
            "PATCH",
            requestUrl,
            { userId: ownerId, role: "shop_owner", body: manualVerification }
        );
        const unauthenticated = await dispatch(
            shopsRouter,
            "PATCH",
            requestUrl
        );
        const customer = await dispatch(
            shopsRouter,
            "PATCH",
            requestUrl,
            { userId: "customer-1", role: "customer" }
        );

        assert.equal(successfulVerification.statusCode, 200);
        assert.deepEqual(successfulVerification.body, {
            success: true,
            message: "Payment verified. Order confirmed!",
            order: {
                id: orderId,
                orderNumber: "PN-1001",
                status: "confirmed",
                paymentStatus: "verified",
            },
        });
        assert.equal(notificationAttempts, 1);

        assert.equal(missingShop.statusCode, 404);
        assert.deepEqual(missingShop.body, {
            success: false,
            message: "Shop not found",
        });
        assert.equal(missingOrder.statusCode, 404);
        assert.deepEqual(missingOrder.body, {
            success: false,
            message: "Order not found",
        });
        assert.equal(invalidPriorStatus.statusCode, 409);
        assert.deepEqual(invalidPriorStatus.body, {
            success: false,
            message: "This order is not awaiting payment verification.",
        });
        assert.equal(failedUpdate.statusCode, 500);
        assert.deepEqual(failedUpdate.body, {
            success: false,
            message: "Unable to verify payment",
        });
        assert.equal(wrongOwnership.statusCode, 404);
        assert.deepEqual(wrongOwnership.body, {
            success: false,
            message: "Order not found",
        });
        assert.equal(repeatedRequest.statusCode, 409);
        assert.deepEqual(repeatedRequest.body, {
            success: false,
            message: "This order is not awaiting payment verification.",
        });
        assert.equal(failedShopLookup.statusCode, 500);
        assert.deepEqual(failedShopLookup.body, {
            success: false,
            message: "Unable to verify payment",
        });
        assert.deepEqual(errorLogs, [
            ["Shop payment decision failed."],
            ["Shop payment decision failed."],
        ]);
        assert.equal(unauthenticated.statusCode, 401);
        assert.deepEqual(unauthenticated.body, {
            success: false,
            message: "Authentication required",
        });
        assert.equal(customer.statusCode, 403);
        assert.deepEqual(customer.body, {
            success: false,
            message: "Shop owner access required",
        });

        assert.deepEqual(shopDeadlines, [
            5000, 5000, 5000, 5000, 5000, 5000, 5000, 5000,
        ]);
        assert.deepEqual(updateDeadlines, [5000, 5000, 5000, 5000, 5000, 5000]);
        assert.deepEqual(orderDeadlines, [5000, 5000, 5000, 5000]);
        assert.deepEqual(shopFilters, [
            { owner_id: ownerId },
            { owner_id: ownerId },
            { owner_id: ownerId },
            { owner_id: ownerId },
            { owner_id: ownerId },
            { owner_id: ownerId },
            { owner_id: ownerId },
            { owner_id: ownerId },
        ]);
        assert.deepEqual(orderFilters, [
            { _id: orderId, shop_id: shop._id },
            { _id: orderId, shop_id: shop._id },
            { _id: orderId, shop_id: shop._id },
            { _id: orderId, shop_id: shop._id },
        ]);
        assert.equal(updateFilters.length, 6);
        for (const filter of updateFilters) {
            assert.deepEqual(filter, {
                _id: orderId,
                shop_id: shop._id,
                status: "awaiting_payment",
                payment_status: "not_submitted",
                payment_method: { $exists: false },
                razorpay_order_id: { $in: [null, ""] },
                razorpay_payment_id: { $in: [null, ""] },
            });
        }
        assert.equal(updateOptions.length, 6);
        for (const options of updateOptions) {
            assert.deepEqual(options, {
                returnDocument: "after",
                runValidators: true,
            });
        }
        const verifiedUpdate = updates[0] as {
            $set: Record<string, unknown>;
        };
        assert.equal(verifiedUpdate.$set.status, "confirmed");
        assert.equal(verifiedUpdate.$set.payment_status, "verified");
        assert.equal(verifiedUpdate.$set.payment_rejection_reason, "");
        assert.ok(verifiedUpdate.$set.payment_verified_at instanceof Date);
        const auditEntry = (updates[0] as {
            $push: { payment_verification_audit: Record<string, unknown> };
        }).$push.payment_verification_audit;
        assert.equal(auditEntry.shop_owner_id, ownerId);
        assert.equal(auditEntry.method, "manual_off_platform");
        assert.equal(auditEntry.evidence_reference, "merchant-ref-1001");
        assert.ok(auditEntry.verified_at instanceof Date);
    } finally {
        restoreConsoleError();
        restoreOrderFindOneAndUpdate();
        restoreOrderFindOne();
        restoreShopFindOne();
        restoreUserFindById();
    }
});

test("concurrent payment verification and competing rejection transition only one winner", async () => {
    const ownerId = "owner-concurrent";
    const orderId = "507f1f77bcf86cd799439012";
    const shop = { _id: { toString: () => "shop-concurrent" } };
    let state:
        | "awaiting_payment"
        | "payment_submitted"
        | "confirmed"
        | "rejected" = "awaiting_payment";
    let paymentStatus: "not_submitted" | "pending_verification" | "verified" | "rejected" =
        "not_submitted";
    let successfulUpdates = 0;
    let notificationAttempts = 0;
    const io = {
        in: (room: string) => ({
            fetchSockets: async () => {
                assert.equal(room, `order:${orderId}`);
                notificationAttempts += 1;
                return [];
            },
        }),
    };
    const updateFilters: unknown[] = [];
    const updateDeadlines: number[] = [];

    const restoreUserFindById = replaceMethod(
        User,
        "findById",
        (userId: string) =>
            queryResult(authenticatedUser(userId, "shop_owner"))
    );
    const restoreShopFindOne = replaceMethod(
        Shop,
        "findOne",
        () => queryResult(shop)
    );
    const restoreOrderFindOne = replaceMethod(
        Order,
        "findOne",
        () => {
            const query = queryResult({
                _id: { toString: () => orderId },
                order_number: "PN-CONCURRENT",
                status: state,
                payment_status: paymentStatus,
            });
            query.maxTimeMS = () => query;
            return query;
        }
    );
    const restoreOrderFindOneAndUpdate = replaceMethod(
        Order,
        "findOneAndUpdate",
        (filter: unknown, update: unknown, options: unknown) => {
            updateFilters.push(filter);
            assert.deepEqual(options, {
                returnDocument: "after",
                runValidators: true,
            });
            const set = (update as {
                $set: Record<string, unknown>;
            }).$set;
            const query = Promise.resolve().then(() => {
                if (
                    (state === "awaiting_payment" &&
                        paymentStatus === "not_submitted") ||
                    (state === "payment_submitted" &&
                        paymentStatus === "pending_verification")
                ) {
                    state = "confirmed";
                    paymentStatus = "verified";
                    successfulUpdates += 1;
                    return {
                        _id: { toString: () => orderId },
                        order_number: "PN-CONCURRENT",
                        status: set.status,
                        payment_status: set.payment_status,
                    };
                }
                return null;
            }) as MockQuery;
            query.maxTimeMS = (milliseconds) => {
                updateDeadlines.push(milliseconds);
                return query;
            };
            query.select = () => query;
            query.sort = () => query;
            query.lean = () => query;
            return query;
        }
    );
    const requestUrl = `/orders/${orderId}/verify-payment`;
    const manualVerification = {
        verificationMethod: "manual_off_platform",
        evidenceReference: "merchant-ref-concurrent",
    };

    try {
        const [first, second] = await Promise.all([
            dispatch(shopsRouter, "PATCH", requestUrl, {
                userId: ownerId,
                role: "shop_owner",
                io,
                body: manualVerification,
            }),
            dispatch(shopsRouter, "PATCH", requestUrl, {
                userId: ownerId,
                role: "shop_owner",
                io,
                body: manualVerification,
            }),
        ]);

        assert.equal(successfulUpdates, 1);
        assert.equal(
            [first, second].filter((response) => response.statusCode === 200).length,
            1
        );
        assert.equal(notificationAttempts, 1);

        const repeated = await dispatch(shopsRouter, "PATCH", requestUrl, {
            userId: ownerId,
            role: "shop_owner",
            io,
            body: manualVerification,
        });
        assert.equal(repeated.statusCode, 409);
        assert.equal(successfulUpdates, 1);
        assert.equal(notificationAttempts, 1);

        state = "rejected";
        paymentStatus = "rejected";
        const raceLostToRejection = await dispatch(
            shopsRouter,
            "PATCH",
            requestUrl,
            {
                userId: ownerId,
                role: "shop_owner",
                io,
                body: manualVerification,
            }
        );
        assert.equal(raceLostToRejection.statusCode, 409);
        assert.equal(successfulUpdates, 1);
        assert.equal(notificationAttempts, 1);

        assert.equal(updateFilters.length, 4);
        for (const filter of updateFilters) {
            assert.deepEqual(filter, {
                _id: orderId,
                shop_id: shop._id,
                status: "awaiting_payment",
                payment_status: "not_submitted",
                payment_method: { $exists: false },
                razorpay_order_id: { $in: [null, ""] },
                razorpay_payment_id: { $in: [null, ""] },
            });
        }
        assert.deepEqual(updateDeadlines, [5000, 5000, 5000, 5000]);
    } finally {
        restoreOrderFindOneAndUpdate();
        restoreOrderFindOne();
        restoreShopFindOne();
        restoreUserFindById();
    }
});

test("shop verification requires evidence and matches submitted customer UTR", async () => {
    const ownerId = "owner-utr";
    const orderId = "507f1f77bcf86cd799439013";
    const shop = { _id: { toString: () => "shop-utr" } };
    const filters: unknown[] = [];
    const updates: unknown[] = [];
    const restoreUserFindById = replaceMethod(
        User,
        "findById",
        (userId: string) => queryResult(authenticatedUser(userId, "shop_owner"))
    );
    const restoreShopFindOne = replaceMethod(
        Shop,
        "findOne",
        () => queryResult(shop)
    );
    const restoreOrderFindOneAndUpdate = replaceMethod(
        Order,
        "findOneAndUpdate",
        (filter: unknown, update: unknown) => {
            filters.push(filter);
            updates.push(update);
            const query = queryResult({
                _id: { toString: () => orderId },
                order_number: "PN-UTR",
                status: "confirmed",
                payment_status: "verified",
            });
            return query;
        }
    );

    try {
        const missingEvidence = await dispatch(
            shopsRouter,
            "PATCH",
            `/orders/${orderId}/verify-payment`,
            { userId: ownerId, role: "shop_owner" }
        );
        assert.equal(missingEvidence.statusCode, 400);
        assert.equal(filters.length, 0);

        const verified = await dispatch(
            shopsRouter,
            "PATCH",
            `/orders/${orderId}/verify-payment`,
            {
                userId: ownerId,
                role: "shop_owner",
                body: {
                    verificationMethod: "customer_utr",
                    evidenceReference: "ABC12345678",
                },
            }
        );
        assert.equal(verified.statusCode, 200);
        assert.deepEqual(filters[0], {
            _id: orderId,
            shop_id: shop._id,
            status: { $in: ["payment_submitted", "awaiting_payment"] },
            payment_status: "pending_verification",
            payment_utr: "ABC12345678",
            $or: [
                {
                    payment_method: "upi_direct",
                    payment_claims: {
                        $elemMatch: {
                            utr: "ABC12345678",
                            status: "pending_verification",
                        },
                    },
                },
                { payment_method: { $exists: false }, status: "payment_submitted" },
            ],
        });
        assert.deepEqual(
            (updates[0] as {
                $push: { payment_verification_audit: Record<string, unknown> };
            }).$push.payment_verification_audit,
            {
                shop_owner_id: ownerId,
                method: "customer_utr",
                evidence_reference: "ABC12345678",
                verified_at: (updates[0] as {
                    $push: {
                        payment_verification_audit: { verified_at: Date };
                    };
                }).$push.payment_verification_audit.verified_at,
            }
        );
    } finally {
        restoreOrderFindOneAndUpdate();
        restoreShopFindOne();
        restoreUserFindById();
    }
});

test("protected customer endpoint rejects requests without authentication", async () => {
    let userLookups = 0;
    const restoreFindById = replaceMethod(User, "findById", () => {
        userLookups += 1;
        return queryResult(null);
    });

    try {
        const response = await dispatch(ordersRouter, "GET", "/");
        assert.equal(response.statusCode, 401);
        assert.equal(userLookups, 0);
    } finally {
        restoreFindById();
    }
});

test("customers are denied shop-owner and admin endpoints through registered routes", async () => {
    const restoreFindById = replaceMethod(User, "findById", () =>
        queryResult(authenticatedUser("customer-1", "customer"))
    );
    const restoreShopFindOne = replaceMethod(Shop, "findOne", () => {
        throw new Error("Shop lookup should not run for a customer");
    });

    try {
        const shopResponse = await dispatch(shopRouter, "GET", "/orders", {
            userId: "customer-1",
            role: "customer",
        });
        const adminResponse = await dispatch(adminRouter, "GET", "/shops", {
            userId: "customer-1",
            role: "customer",
        });

        assert.equal(shopResponse.statusCode, 403);
        assert.equal(adminResponse.statusCode, 403);
    } finally {
        restoreShopFindOne();
        restoreFindById();
    }
});

test("shop owners cannot download an order file belonging to another shop", async () => {
    const shopFilter: unknown[] = [];
    const orderFilter: unknown[] = [];
    const ownShop = { _id: "shop-owned-by-owner-1" };
    const restoreUserFindById = replaceMethod(User, "findById", () =>
        queryResult(authenticatedUser("owner-1", "shop_owner"))
    );
    const restoreShopFindOne = replaceMethod(
        Shop,
        "findOne",
        (filter: unknown) => {
            shopFilter.push(filter);
            return Promise.resolve(ownShop);
        }
    );
    const restoreOrderFindOne = replaceMethod(
        Order,
        "findOne",
        (filter: unknown) => {
            orderFilter.push(filter);
            return Promise.resolve(null);
        }
    );

    try {
        const response = await dispatch(
            shopRouter,
            "GET",
            "/orders/507f1f77bcf86cd799439011/file",
            { userId: "owner-1", role: "shop_owner" }
        );

        assert.equal(response.statusCode, 404);
        assert.equal(response.downloaded, false);
        assert.deepEqual(shopFilter, [{ owner_id: "owner-1" }]);
        assert.deepEqual(orderFilter, [
            {
                _id: "507f1f77bcf86cd799439011",
                shop_id: ownShop._id,
            },
        ]);
    } finally {
        restoreOrderFindOne();
        restoreShopFindOne();
        restoreUserFindById();
    }
});

test("path order ID and body/query claims cannot override verified ownership", async () => {
    const filters: unknown[] = [];
    const restoreUserFindById = replaceMethod(User, "findById", () =>
        queryResult(authenticatedUser("verified-customer", "customer"))
    );
    const restoreOrderFindOne = replaceMethod(
        Order,
        "findOne",
        (filter: unknown) => {
            filters.push(filter);
            return queryResult(null);
        }
    );

    try {
        const response = await dispatch(
            ordersRouter,
            "GET",
            "/507f1f77bcf86cd799439011",
            {
                userId: "verified-customer",
                role: "customer",
                body: {
                    userId: "attacker-user",
                    customer_id: "attacker-user",
                },
                query: {
                    userId: "attacker-user",
                    customer_id: "attacker-user",
                },
            }
        );

        assert.equal(response.statusCode, 404);
        assert.deepEqual(filters, [
            {
                _id: "507f1f77bcf86cd799439011",
                customer_id: "verified-customer",
            },
        ]);
    } finally {
        restoreOrderFindOne();
        restoreUserFindById();
    }
});

test("inactive and deleted users are rejected by registered protected routes", async () => {
    let lookup = 0;
    const restoreUserFindById = replaceMethod(User, "findById", () => {
        lookup += 1;
        return queryResult(
            lookup === 1
                ? authenticatedUser("inactive-user", "customer", {
                    isActive: false,
                })
                : null
        );
    });

    try {
        const inactiveResponse = await dispatch(ordersRouter, "GET", "/", {
            userId: "inactive-user",
            role: "customer",
        });
        const deletedResponse = await dispatch(ordersRouter, "GET", "/", {
            userId: "deleted-user",
            role: "customer",
        });

        assert.equal(inactiveResponse.statusCode, 401);
        assert.equal(deletedResponse.statusCode, 401);
        assert.equal(lookup, 2);
    } finally {
        restoreUserFindById();
    }
});

test("authentication and admin authorization database failures fail closed", async () => {
    let lookup = 0;
    const restoreUserFindById = replaceMethod(User, "findById", () => {
        lookup += 1;
        if (lookup === 1) {
            return queryFailure(new Error("authentication database failure"));
        }
        if (lookup === 2) {
            return queryResult(authenticatedUser("admin-1", "admin", {
                email: "admin@example.test",
            }));
        }
        return queryFailure(new Error("authorization database failure"));
    });
    const restoreConsoleError = replaceMethod(console, "error", () => { });

    try {
        const authenticationFailure = await dispatch(
            ordersRouter,
            "GET",
            "/",
            { userId: "customer-1", role: "customer" }
        );
        const authorizationFailure = await dispatch(
            adminRouter,
            "GET",
            "/shops",
            { userId: "admin-1", role: "admin" }
        );

        assert.equal(authenticationFailure.statusCode, 500);
        assert.equal(authorizationFailure.statusCode, 500);
        assert.equal(lookup, 3);
    } finally {
        restoreConsoleError();
        restoreUserFindById();
    }
});

test("every registered admin route begins with authentication and admin authorization", async () => {
    const routes = registeredRoutes(adminRouter);
    assert.ok(routes.length > 0, "Expected admin routes to be registered");

    for (const route of routes) {
        const methods = Object.keys(route.methods).filter(
            (method) => route.methods[method]
        );
        assert.ok(methods.length > 0, `Expected a method for ${route.path}`);
        assert.equal(
            route.stack[0]?.handle.name,
            "authenticate",
            `${methods.join(",")} ${route.path} must authenticate first`
        );
        assert.equal(
            route.stack[1]?.handle.name,
            "requireAdmin",
            `${methods.join(",")} ${route.path} must require admin second`
        );
    }
});
