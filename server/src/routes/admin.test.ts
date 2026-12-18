import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import mongoose from "mongoose";
import type {
    NextFunction,
    Request,
    RequestHandler,
    Response,
} from "express";
import { AdminActivityLog } from "../models/AdminActivityLog.js";
import { ORDER_STATUSES, Order } from "../models/Order.js";
import { Shop } from "../models/Shop.js";
import { User } from "../models/User.js";

const originalJwtSecret = process.env.JWT_SECRET;
process.env.JWT_SECRET = randomBytes(32).toString("base64url");

const { default: router } = await import("./admin.js");
const { authenticate, requireAdmin } = await import("../middleware/auth.js");

after(() => {
    if (originalJwtSecret === undefined) {
        delete process.env.JWT_SECRET;
    } else {
        process.env.JWT_SECRET = originalJwtSecret;
    }
});

type MockResponseShape = {
    statusCode: number;
    body: unknown;
    headers: Map<string, string>;
    set(name: string, value: string): MockResponseShape;
    status(code: number): MockResponseShape;
    json(body: unknown): MockResponseShape;
};

class MockResponse implements MockResponseShape {
    statusCode = 0;
    body: unknown;
    headers = new Map<string, string>();

    set(name: string, value: string): this {
        this.headers.set(name.toLowerCase(), value);
        return this;
    }

    status(code: number): this {
        this.statusCode = code;
        return this;
    }

    json(body: unknown): this {
        this.body = body;
        return this;
    }
}

type RegisteredRoute = {
    path: string;
    stack: Array<{ handle: RequestHandler }>;
};

type RouterStack = {
    stack: Array<{ route?: RegisteredRoute }>;
};

function getRouteStack(path: string): RequestHandler[] {
    const stack = (router as unknown as RouterStack).stack;
    const route = stack.find((layer) => layer.route?.path === path)?.route;
    assert.ok(route, `Expected route ${path} to be registered`);
    return route.stack.map((layer) => layer.handle);
}

function getHandler(path: string): RequestHandler {
    const lastLayer = getRouteStack(path).at(-1);
    assert.ok(lastLayer, `Expected route ${path} to have a handler`);
    return lastLayer;
}

test("admin search routes order authentication before the shared rate limiter", () => {
    const existingLimiter = getRouteStack("/shops")[2];
    assert.ok(existingLimiter);

    for (const path of [
        "/shops",
        "/orders",
        "/customers",
        "/activity-logs",
    ]) {
        const middleware = getRouteStack(path);
        assert.deepEqual(middleware.slice(0, 2), [
            authenticate,
            requireAdmin,
        ]);
        assert.equal(middleware[2], existingLimiter);
        assert.equal(middleware.length, 4);
    }
});

function beginRequest(
    path: string,
    query: Record<string, unknown> = {}
): { response: MockResponse; completion: Promise<unknown> } {
    const response = new MockResponse();
    const request = { query } as unknown as Request;
    const handler = getHandler(path);
    const completion = Promise.resolve(
        handler(
            request,
            response as unknown as Response,
            (() => undefined) as NextFunction
        )
    );
    return { response, completion };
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

function withMethods<T>(
    methods: Array<{ target: object; key: string; value: unknown }>,
    action: () => Promise<T>
): Promise<T> {
    const restore = methods.map(({ target, key, value }) =>
        replaceMethod(target, key, value)
    );

    return action().finally(() => {
        for (const restoreMethod of restore.reverse()) {
            restoreMethod();
        }
    });
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
}

function aggregateResult(
    promise: Promise<unknown>,
    timeouts: number[]
): unknown {
    const aggregate = Object.assign(promise, {
        allowDiskUse: () => aggregate,
        option: (options: { maxTimeMS?: number }) => {
            if (options.maxTimeMS !== undefined) {
                timeouts.push(options.maxTimeMS);
            }
            return aggregate;
        },
    });
    return aggregate;
}

function findQuery(
    promise: Promise<unknown>,
    timeouts: number[],
    skips: number[] = [],
    populateOptions: unknown[] = []
): unknown {
    const query = {
        select: () => query,
        populate: (options: unknown) => {
            populateOptions.push(options);
            return query;
        },
        sort: () => query,
        skip: (value: number) => {
            skips.push(value);
            return query;
        },
        limit: () => query,
        maxTimeMS: (milliseconds: number) => {
            timeouts.push(milliseconds);
            return query;
        },
        lean: () => promise,
    };
    return query;
}

function getOrderSearchSkip(pipeline: unknown): unknown {
    if (!Array.isArray(pipeline)) return undefined;
    const facetStage = pipeline.find(
        (stage) =>
            typeof stage === "object" &&
            stage !== null &&
            "$facet" in stage
    );
    if (
        typeof facetStage !== "object" ||
        facetStage === null ||
        !("$facet" in facetStage)
    ) {
        return undefined;
    }

    const facet = facetStage.$facet;
    if (typeof facet !== "object" || facet === null || !("results" in facet)) {
        return undefined;
    }

    const results = facet.results;
    if (!Array.isArray(results)) return undefined;
    const skipStage = results.find(
        (stage) =>
            typeof stage === "object" &&
            stage !== null &&
            "$skip" in stage
    );
    return typeof skipStage === "object" && skipStage !== null && "$skip" in skipStage
        ? skipStage.$skip
        : undefined;
}

test("admin search handlers use the approved admission weights", () => {
    const source = readFileSync(
        new URL("./admin.ts", import.meta.url),
        "utf8"
    );
    const cases = [
        [
            "/* GET: Admin shop directory */",
            "/* GET: Admin customer directory */",
            1,
        ],
        [
            "/* GET: Admin customer directory */",
            "/* GET: Admin order directory */",
            2,
        ],
        [
            "/* GET: Admin order directory */",
            "/* GET: Admin analytics */",
            1,
        ],
        [
            "/* GET: Admin activity log */",
            "/* GET: Platform settings */",
            2,
        ],
    ] as const;

    for (const [startMarker, endMarker, weight] of cases) {
        const start = source.indexOf(startMarker);
        const end = source.indexOf(endMarker, start + startMarker.length);
        assert.notEqual(start, -1);
        assert.notEqual(end, -1);
        const handler = source.slice(start, end);
        assert.match(
            handler,
            new RegExp(`tryAcquire\\(${weight}\\)[\\s\\S]*?maxTimeMS`)
        );
    }
});

test("admin search success responses retain their existing JSON shapes", async () => {
    const aggregateTimeouts: number[] = [];
    const queryTimeouts: number[] = [];
    const result = { totalRecords: [{ count: 0 }], results: [] };
    const aggregate = () =>
        aggregateResult(Promise.resolve([result]), aggregateTimeouts);
    const listQuery = () => findQuery(Promise.resolve([]), queryTimeouts);
    const countQuery = () => ({
        maxTimeMS: (milliseconds: number) => {
            queryTimeouts.push(milliseconds);
            return Promise.resolve(0);
        },
    });

    await withMethods(
        [
            { target: Shop, key: "aggregate", value: aggregate },
            { target: Order, key: "aggregate", value: aggregate },
            { target: User, key: "find", value: listQuery },
            { target: User, key: "countDocuments", value: countQuery },
            { target: AdminActivityLog, key: "find", value: listQuery },
            {
                target: AdminActivityLog,
                key: "countDocuments",
                value: countQuery,
            },
        ],
        async () => {
            const shops = beginRequest("/shops");
            await shops.completion;
            assert.equal(shops.response.statusCode, 200);
            assert.deepEqual(shops.response.body, {
                success: true,
                count: 0,
                shops: [],
                pagination: {
                    totalRecords: 0,
                    currentPage: 1,
                    pageSize: 20,
                    totalPages: 0,
                },
            });

            const orders = beginRequest("/orders");
            await orders.completion;
            assert.equal(orders.response.statusCode, 200);
            assert.deepEqual(orders.response.body, {
                success: true,
                orders: [],
                pagination: {
                    totalRecords: 0,
                    currentPage: 1,
                    pageSize: 20,
                    totalPages: 0,
                },
            });

            const customers = beginRequest("/customers");
            await customers.completion;
            assert.equal(customers.response.statusCode, 200);
            assert.deepEqual(customers.response.body, {
                success: true,
                customers: [],
                pagination: {
                    totalRecords: 0,
                    currentPage: 1,
                    pageSize: 20,
                    totalPages: 0,
                },
            });

            const activityLogs = beginRequest("/activity-logs");
            await activityLogs.completion;
            assert.equal(activityLogs.response.statusCode, 200);
            assert.deepEqual(activityLogs.response.body, {
                success: true,
                activityLogs: [],
                pagination: {
                    totalRecords: 0,
                    currentPage: 1,
                    pageSize: 25,
                    totalPages: 0,
                },
            });

            assert.deepEqual(aggregateTimeouts, [5000, 5000]);
            assert.deepEqual(queryTimeouts, [5000, 5000, 5000, 5000]);
        }
    );
});

test("shop routes accept the maximum offset and preserve response formats", async () => {
    const shopDirectorySkips: unknown[] = [];
    const pendingShopSkips: number[] = [];
    const shop = { _id: "shop-1", name: "Shop" };
    const pendingShop = { _id: "pending-shop-1", name: "Pending shop" };

    await withMethods(
        [
            {
                target: Shop,
                key: "aggregate",
                value: (pipeline: unknown) => {
                    shopDirectorySkips.push(getOrderSearchSkip(pipeline));
                    return aggregateResult(
                        Promise.resolve([
                            {
                                totalRecords: [{ count: 1 }],
                                results: [shop],
                            },
                        ]),
                        []
                    );
                },
            },
            {
                target: Shop,
                key: "find",
                value: () =>
                    findQuery(
                        Promise.resolve([pendingShop]),
                        [],
                        pendingShopSkips
                    ),
            },
            {
                target: Shop,
                key: "countDocuments",
                value: () => ({
                    maxTimeMS: () => Promise.resolve(1),
                }),
            },
        ],
        async () => {
            const directory = beginRequest("/shops", {
                page: "101",
                limit: "100",
            });
            await directory.completion;
            assert.equal(directory.response.statusCode, 200);
            assert.deepEqual(directory.response.body, {
                success: true,
                count: 1,
                shops: [shop],
                pagination: {
                    totalRecords: 1,
                    currentPage: 101,
                    pageSize: 100,
                    totalPages: 1,
                },
            });

            const pending = beginRequest("/shops/pending", {
                page: "101",
                limit: "100",
            });
            await pending.completion;
            assert.equal(pending.response.statusCode, 200);
            assert.deepEqual(pending.response.body, {
                success: true,
                count: 1,
                shops: [pendingShop],
                pagination: {
                    totalRecords: 1,
                    currentPage: 101,
                    pageSize: 100,
                    totalPages: 1,
                },
            });

            assert.deepEqual(shopDirectorySkips, [10_000]);
            assert.deepEqual(pendingShopSkips, [10_000]);
        }
    );
});

test("shop routes reject offsets above 10000 before database access", async () => {
    let databaseCalls = 0;
    const failIfCalled = () => {
        databaseCalls += 1;
        throw new Error("Database method should not be called");
    };

    await withMethods(
        [
            { target: Shop, key: "aggregate", value: failIfCalled },
            { target: Shop, key: "find", value: failIfCalled },
            {
                target: Shop,
                key: "countDocuments",
                value: failIfCalled,
            },
        ],
        async () => {
            const directory = beginRequest("/shops", {
                page: "102",
                limit: "100",
            });
            await directory.completion;
            assert.equal(directory.response.statusCode, 400);
            assert.deepEqual(directory.response.body, {
                success: false,
                message: "Invalid shop pagination",
            });

            const pending = beginRequest("/shops/pending", {
                page: "102",
                limit: "100",
            });
            await pending.completion;
            assert.equal(pending.response.statusCode, 400);
            assert.deepEqual(pending.response.body, {
                success: false,
                message: "Invalid pending shop pagination",
            });

            assert.equal(databaseCalls, 0);
        }
    );
});

test("pending-shop MongoDB execution timeout returns a generic 503", async () => {
    const timeout = Object.assign(
        new Error("private MongoDB query details"),
        { codeName: "MaxTimeMSExpired" }
    );
    await withMethods(
        [
            {
                target: Shop,
                key: "find",
                value: () => findQuery(Promise.reject(timeout), []),
            },
            {
                target: Shop,
                key: "countDocuments",
                value: () => ({
                    maxTimeMS: () => Promise.resolve(0),
                }),
            },
        ],
        async () => {
            const pending = beginRequest("/shops/pending");
            await pending.completion;

            assert.equal(pending.response.statusCode, 503);
            assert.equal(pending.response.headers.get("retry-after"), "2");
            assert.deepEqual(pending.response.body, {
                message:
                    "Admin search capacity is temporarily unavailable. Please retry shortly.",
            });
        }
    );
});

test("admin directory searches accept the maximum offset and preserve pagination", async () => {
    const skips: number[] = [];
    const orderSkips: unknown[] = [];
    const result = { totalRecords: [{ count: 0 }], results: [] };
    const findMethod = () => findQuery(Promise.resolve([]), [], skips);
    const countMethod = () => ({
        maxTimeMS: () => Promise.resolve(0),
    });

    await withMethods(
        [
            { target: User, key: "find", value: findMethod },
            { target: User, key: "countDocuments", value: countMethod },
            {
                target: AdminActivityLog,
                key: "find",
                value: findMethod,
            },
            {
                target: AdminActivityLog,
                key: "countDocuments",
                value: countMethod,
            },
            {
                target: Order,
                key: "aggregate",
                value: (pipeline: unknown) => {
                    orderSkips.push(getOrderSearchSkip(pipeline));
                    return aggregateResult(Promise.resolve([result]), []);
                },
            },
        ],
        async () => {
            for (const path of ["/customers", "/orders", "/activity-logs"]) {
                const response = beginRequest(path, {
                    page: "101",
                    limit: "100",
                });
                await response.completion;

                assert.equal(response.response.statusCode, 200);
                const pagination = (response.response.body as {
                    pagination: {
                        currentPage: number;
                        pageSize: number;
                    };
                }).pagination;
                assert.equal(pagination.currentPage, 101);
                assert.equal(pagination.pageSize, 100);
            }

            assert.deepEqual(skips, [10_000, 10_000]);
            assert.deepEqual(orderSkips, [10_000]);
        }
    );
});

test("admin directory searches reject invalid and over-limit pagination before database access", async () => {
    let databaseCalls = 0;
    const failIfCalled = () => {
        databaseCalls += 1;
        throw new Error("Database method should not be called");
    };

    await withMethods(
        [
            { target: User, key: "find", value: failIfCalled },
            { target: User, key: "countDocuments", value: failIfCalled },
            { target: Order, key: "aggregate", value: failIfCalled },
            {
                target: AdminActivityLog,
                key: "find",
                value: failIfCalled,
            },
            {
                target: AdminActivityLog,
                key: "countDocuments",
                value: failIfCalled,
            },
        ],
        async () => {
            const invalidPages: unknown[] = [
                "0",
                "-1",
                "1.5",
                "not-a-page",
                "1000000000",
                ["2"],
                2,
            ];
            for (const path of ["/customers", "/orders", "/activity-logs"]) {
                for (const page of invalidPages) {
                    const response = beginRequest(path, { page });
                    await response.completion;
                    assert.equal(response.response.statusCode, 400);
                }

                const beyondMaxOffset = beginRequest(path, {
                    page: "102",
                    limit: "100",
                });
                await beyondMaxOffset.completion;
                assert.equal(beyondMaxOffset.response.statusCode, 400);

                const invalidLimit = beginRequest(path, {
                    page: "1",
                    limit: "101",
                });
                await invalidLimit.completion;
                assert.equal(invalidLimit.response.statusCode, 400);
            }

            assert.equal(databaseCalls, 0);
        }
    );
});

test("pending-shop and dashboard database queries use 5000 ms deadlines", async () => {
    const pendingShopDeadlines: number[] = [];
    const populateOptions: unknown[] = [];
    const dashboardDeadlines: number[] = [];
    let shopCountCalls = 0;
    const deadlineCountQuery = (deadlines: number[]) => ({
        maxTimeMS: (milliseconds: number) => {
            deadlines.push(milliseconds);
            return Promise.resolve(0);
        },
    });
    const shopCountQuery = () => ({
        maxTimeMS: (milliseconds: number) => {
            const deadlines =
                shopCountCalls === 0
                    ? pendingShopDeadlines
                    : dashboardDeadlines;
            deadlines.push(milliseconds);
            shopCountCalls += 1;
            return Promise.resolve(0);
        },
    });

    await withMethods(
        [
            {
                target: Shop,
                key: "find",
                value: () =>
                    findQuery(
                        Promise.resolve([]),
                        pendingShopDeadlines,
                        [],
                        populateOptions
                    ),
            },
            {
                target: Shop,
                key: "countDocuments",
                value: shopCountQuery,
            },
            {
                target: User,
                key: "countDocuments",
                value: () => deadlineCountQuery(dashboardDeadlines),
            },
            {
                target: Order,
                key: "countDocuments",
                value: () => deadlineCountQuery(dashboardDeadlines),
            },
        ],
        async () => {
            const pendingShops = beginRequest("/shops/pending");
            await pendingShops.completion;
            assert.equal(pendingShops.response.statusCode, 200);
            assert.deepEqual(pendingShopDeadlines, [5000, 5000]);
            assert.deepEqual(populateOptions, [
                {
                    path: "owner_id",
                    select: "name email phone",
                    options: { maxTimeMS: 5000 },
                },
            ]);

            const dashboard = beginRequest("/dashboard/stats");
            await dashboard.completion;
            assert.equal(dashboard.response.statusCode, 200);
            assert.deepEqual(dashboardDeadlines, [5000, 5000, 5000, 5000]);
        }
    );
});

test("full capacity rejects all searches before invoking database methods", async () => {
    const pendingCustomers = deferred<unknown>();
    const pendingCount = deferred<unknown>();
    let userFindCalls = 0;
    let userCountCalls = 0;
    let shopAggregateCalls = 0;
    let orderAggregateCalls = 0;
    let activityFindCalls = 0;
    let activityCountCalls = 0;
    const pendingList = () => {
        userFindCalls += 1;
        return findQuery(pendingCustomers.promise, []);
    };
    const pendingUserCount = () => {
        userCountCalls += 1;
        return { maxTimeMS: () => pendingCount.promise };
    };

    await withMethods(
        [
            { target: User, key: "find", value: pendingList },
            { target: User, key: "countDocuments", value: pendingUserCount },
            {
                target: Shop,
                key: "aggregate",
                value: () => {
                    shopAggregateCalls += 1;
                    return Promise.resolve([]);
                },
            },
            {
                target: Order,
                key: "aggregate",
                value: () => {
                    orderAggregateCalls += 1;
                    return Promise.resolve([]);
                },
            },
            {
                target: AdminActivityLog,
                key: "find",
                value: () => {
                    activityFindCalls += 1;
                    return findQuery(Promise.resolve([]), []);
                },
            },
            {
                target: AdminActivityLog,
                key: "countDocuments",
                value: () => {
                    activityCountCalls += 1;
                    return { maxTimeMS: () => Promise.resolve(0) };
                },
            },
        ],
        async () => {
            const first = beginRequest("/customers");
            const second = beginRequest("/customers");
            assert.equal(userFindCalls, 2);
            assert.equal(userCountCalls, 2);

            for (const path of [
                "/shops",
                "/orders",
                "/customers",
                "/activity-logs",
            ]) {
                const rejected = beginRequest(path);
                await rejected.completion;
                assert.equal(rejected.response.statusCode, 503);
                assert.equal(
                    rejected.response.headers.get("retry-after"),
                    "2"
                );
                assert.deepEqual(rejected.response.body, {
                    message:
                        "Admin search capacity is temporarily unavailable. Please retry shortly.",
                });
            }

            assert.equal(shopAggregateCalls, 0);
            assert.equal(orderAggregateCalls, 0);
            assert.equal(userFindCalls, 2);
            assert.equal(userCountCalls, 2);
            assert.equal(activityFindCalls, 0);
            assert.equal(activityCountCalls, 0);

            pendingCustomers.resolve([]);
            pendingCount.resolve(0);
            await Promise.all([first.completion, second.completion]);
        }
    );
});

test("parallel customer and activity queries settle before permits release", async () => {
    for (const path of ["/customers", "/activity-logs"]) {
        const pendingList = deferred<unknown>();
        const pendingCount = deferred<unknown>();
        const shopGates: Array<ReturnType<typeof deferred<unknown>>> = [];
        const queryTimeouts: number[] = [];
        const findMethod = () => findQuery(pendingList.promise, queryTimeouts);
        const countMethod = () => ({
            maxTimeMS: () => pendingCount.promise,
        });

        await withMethods(
            [
                {
                    target: User,
                    key: "find",
                    value:
                        path === "/customers"
                            ? findMethod
                            : () => findQuery(Promise.resolve([]), []),
                },
                {
                    target: User,
                    key: "countDocuments",
                    value:
                        path === "/customers"
                            ? countMethod
                            : () => ({
                                maxTimeMS: () => Promise.resolve(0),
                            }),
                },
                {
                    target: AdminActivityLog,
                    key: "find",
                    value:
                        path === "/activity-logs"
                            ? findMethod
                            : () => findQuery(Promise.resolve([]), []),
                },
                {
                    target: AdminActivityLog,
                    key: "countDocuments",
                    value:
                        path === "/activity-logs"
                            ? countMethod
                            : () => ({
                                maxTimeMS: () => Promise.resolve(0),
                            }),
                },
                {
                    target: Shop,
                    key: "aggregate",
                    value: () => {
                        const gate = deferred<unknown>();
                        shopGates.push(gate);
                        return aggregateResult(gate.promise, []);
                    },
                },
                {
                    target: console,
                    key: "error",
                    value: () => undefined,
                },
            ],
            async () => {
                const target = beginRequest(path);
                const firstShop = beginRequest("/shops");
                const secondShop = beginRequest("/shops");

                pendingList.reject(new Error("offline query failure"));
                await new Promise<void>((resolve) => setImmediate(resolve));

                const rejectedShop = beginRequest("/shops");
                await rejectedShop.completion;
                assert.equal(rejectedShop.response.statusCode, 503);
                assert.equal(shopGates.length, 2);

                pendingCount.resolve(path === "/customers" ? 0 : []);
                for (const gate of shopGates) {
                    gate.resolve([
                        { totalRecords: [{ count: 0 }], results: [] },
                    ]);
                }
                await Promise.all([
                    target.completion,
                    firstShop.completion,
                    secondShop.completion,
                ]);
                assert.equal(target.response.statusCode, 500);
            }
        );
    }
});

test("MongoDB execution timeouts return a generic 503 and release permits", async () => {
    let aggregateCalls = 0;
    const timeouts: number[] = [];
    await withMethods(
        [
            {
                target: Shop,
                key: "aggregate",
                value: () => {
                    aggregateCalls += 1;
                    return aggregateResult(
                        Promise.reject({
                            ...(aggregateCalls === 1
                                ? { code: 50 }
                                : { codeName: "MaxTimeMSExpired" }),
                            message: "private query details",
                        }),
                        timeouts
                    );
                },
            },
        ],
        async () => {
            for (let index = 0; index < 5; index += 1) {
                const response = beginRequest("/shops");
                await response.completion;
                assert.equal(response.response.statusCode, 503);
                assert.equal(response.response.headers.get("retry-after"), "2");
                assert.deepEqual(response.response.body, {
                    message:
                        "Admin search capacity is temporarily unavailable. Please retry shortly.",
                });
            }
            assert.equal(aggregateCalls, 5);
        }
    );
});

test("admin order filters accept canonical statuses and keep All unfiltered", async () => {
    const pipelines: unknown[] = [];
    await withMethods(
        [
            {
                target: Order,
                key: "aggregate",
                value: (pipeline: unknown) => {
                    pipelines.push(pipeline);
                    return aggregateResult(
                        Promise.resolve([
                            { totalRecords: [{ count: 0 }], results: [] },
                        ]),
                        []
                    );
                },
            },
        ],
        async () => {
            for (const status of ["rejected", "failed", "placed"]) {
                const response = beginRequest("/orders", { status });
                await response.completion;
                assert.equal(response.response.statusCode, 200);
            }

            const all = beginRequest("/orders", { status: "all" });
            await all.completion;
            assert.equal(all.response.statusCode, 200);
        }
    );

    assert.equal(pipelines.length, 4);
    for (const [index, status] of ["rejected", "failed", "placed"].entries()) {
        const stages = pipelines[index] as Array<Record<string, unknown>>;
        assert.deepEqual(stages[0], { $match: { status } });
    }
    const allStages = pipelines[3] as Array<Record<string, unknown>>;
    assert.ok("$facet" in allStages[0]);
    assert.equal(ORDER_STATUSES.length, 12);
});

test("admin analytics distributes every canonical status without changing summary or revenue semantics", async () => {
    const statusCounts = new Map(
        ORDER_STATUSES.map((status, index) => [status, index + 1])
    );
    const expectedTotal = [...statusCounts.values()].reduce(
        (sum, count) => sum + count,
        0
    );
    const pipelines: unknown[] = [];
    const response = await withAnalyticsMocks(
        pipelines,
        ORDER_STATUSES.map((status) => ({
            _id: status,
            count: statusCounts.get(status)!,
        }))
    );

    assert.equal(response.response.statusCode, 200);
    const body = response.response.body as {
        summary: {
            totalOrders: number;
            completedOrders: number;
            cancelledOrders: number;
            pendingOrders: number;
            verifiedRevenue: number;
            verifiedPaidOrders: number;
            averageOrderValue: number;
        };
        range: { start: string; end: string; interval: string };
        ordersTrend: unknown[];
        statusDistribution: Array<{ status: string; count: number }>;
    };
    assert.equal(body.summary.totalOrders, expectedTotal);
    assert.equal(body.summary.completedOrders, statusCounts.get("collected"));
    assert.equal(body.summary.cancelledOrders, statusCounts.get("cancelled"));
    assert.equal(
        body.summary.pendingOrders,
        [
            "pending",
            "placed",
            "accepted",
            "awaiting_payment",
            "payment_submitted",
            "confirmed",
            "printing",
            "ready",
        ].reduce(
            (sum, status) =>
                sum + statusCounts.get(status as (typeof ORDER_STATUSES)[number])!,
            0
        )
    );
    assert.equal(body.summary.verifiedRevenue, 123);
    assert.equal(body.summary.verifiedPaidOrders, 3);
    assert.equal(body.summary.averageOrderValue, 41);
    assert.equal(body.range.interval, "day");
    assert.equal(body.ordersTrend.length, 7);
    assert.deepEqual(
        body.statusDistribution,
        ORDER_STATUSES.map((status) => ({
            status,
            count: statusCounts.get(status),
        }))
    );
    assert.equal(
        body.statusDistribution.reduce((sum, item) => sum + item.count, 0),
        body.summary.totalOrders
    );

    const aggregatePipelines = pipelines as Array<
        Array<Record<string, unknown>>
    >;
    const dateRangeMatch = aggregatePipelines[0][0].$match as Record<
        string,
        unknown
    >;
    assert.ok(dateRangeMatch._id);
    const dateBounds = dateRangeMatch._id as Record<string, unknown>;
    assert.ok(dateBounds.$gte instanceof mongoose.Types.ObjectId);
    assert.ok(dateBounds.$lt instanceof mongoose.Types.ObjectId);
    const revenueMatch = aggregatePipelines.find((pipeline) =>
        pipeline.some((stage) => {
            const match = stage.$match as Record<string, unknown> | undefined;
            return match?.payment_status === "verified";
        })
    );
    assert.ok(revenueMatch);
    const revenueCriteria = revenueMatch[0].$match as Record<string, unknown>;
    assert.deepEqual(revenueCriteria.status, {
        $nin: ["cancelled", "rejected", "failed"],
    });
    assert.deepEqual(revenueCriteria.payment_verified_at, {
        $gte: new Date(body.range.start),
        $lt: new Date(body.range.end),
    });
    assert.deepEqual(revenueCriteria.final_price, { $type: "number" });
});

test("admin analytics returns zero counts and total for an empty dataset", async () => {
    const response = await withAnalyticsMocks([], []);
    assert.equal(response.response.statusCode, 200);
    const body = response.response.body as {
        summary: { totalOrders: number; verifiedRevenue: number };
        statusDistribution: Array<{ status: string; count: number }>;
    };
    assert.equal(body.summary.totalOrders, 0);
    assert.equal(body.summary.verifiedRevenue, 0);
    assert.deepEqual(
        body.statusDistribution,
        ORDER_STATUSES.map((status) => ({ status, count: 0 }))
    );
});

async function withAnalyticsMocks(
    pipelines: unknown[],
    statusRows: Array<{ _id: string; count: number }>
): Promise<{ response: MockResponse; completion: Promise<unknown> }> {
    const orderAggregate = (pipeline: unknown) => {
        pipelines.push(pipeline);
        const stages = pipeline as Array<Record<string, unknown>>;
        const group = stages.find((stage) => "$group" in stage)?.$group as
            | Record<string, unknown>
            | undefined;
        if (!group) return Promise.resolve([]);
        if (group._id === "$status") return Promise.resolve(statusRows);
        if (group.revenue) {
            return Promise.resolve(
                statusRows.length === 0
                    ? []
                    : [{ _id: null, revenue: 123, paidOrderCount: 3 }]
            );
        }
        if (group.totalOrders) {
            const totalOrders = statusRows.reduce(
                (sum, row) => sum + row.count,
                0
            );
            return Promise.resolve(
                totalOrders === 0
                    ? []
                    : [
                          {
                              totalOrders,
                              completedOrders:
                                  statusRows.find((row) => row._id === "collected")
                                      ?.count ?? 0,
                              cancelledOrders:
                                  statusRows.find((row) => row._id === "cancelled")
                                      ?.count ?? 0,
                              pendingOrders: statusRows
                                  .filter((row) =>
                                      [
                                          "pending",
                                          "placed",
                                          "accepted",
                                          "awaiting_payment",
                                          "payment_submitted",
                                          "confirmed",
                                          "printing",
                                          "ready",
                                      ].includes(row._id)
                                  )
                                  .reduce((sum, row) => sum + row.count, 0),
                          },
                      ]
            );
        }
        return Promise.resolve([]);
    };
    const shopAggregate = () =>
        Promise.resolve([{ totalApprovedShops: 0, activeShops: 0 }]);
    const countCustomers = () => Promise.resolve(0);
    return withMethods(
        [
            { target: Order, key: "aggregate", value: orderAggregate },
            { target: Shop, key: "aggregate", value: shopAggregate },
            { target: User, key: "countDocuments", value: countCustomers },
        ],
        async () => {
            const request = beginRequest("/analytics", { period: "7days" });
            await request.completion;
            return request;
        }
    );
}
