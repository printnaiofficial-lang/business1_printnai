import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import mongoose from "mongoose";
import { test } from "node:test";
import {
    buildAdminOrderSearchPipeline,
    buildAdminShopSearchPipeline,
    type AdminSearchFacet,
} from "./adminSearchPipelines.js";

const TEST_MONGODB_URI =
    "mongodb://127.0.0.1:27018/printnai_security_test";
const FORBIDDEN_ENVIRONMENT_VARIABLES = [
    "MONGODB_URI",
    "DATABASE_URL",
    "DB_URI",
    "DB_URL",
    "MONGO_URL",
    "MONGO_URI",
    "MONGODB_URL",
    "MONGO_CONNECTION_STRING",
    "DOTENV_CONFIG_PATH",
    "NODE_OPTIONS",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "RAZORPAY_KEY_ID",
    "RAZORPAY_KEY_SECRET",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "JWT_SECRET",
    "NODE_PATH",
];

interface FixtureDocument {
    _id: mongoose.Types.ObjectId;
    __fix12cRunId: string;
    [key: string]: unknown;
}

interface ShopResult {
    _id: mongoose.Types.ObjectId;
    owner_id: { _id: mongoose.Types.ObjectId; name: string } | null;
}

interface OrderResult {
    _id: mongoose.Types.ObjectId;
    customer_id:
        | {
              _id: mongoose.Types.ObjectId;
              name: string;
              email: string;
          }
        | null;
    shop_id:
        | {
              _id: mongoose.Types.ObjectId;
              name: string;
              city: string;
          }
        | null;
}

const objectIdTimestamp = Math.floor(Date.now() / 1000)
    .toString(16)
    .padStart(8, "0")
    .slice(-8);

function createObjectId(runId: string, ordinal: number): mongoose.Types.ObjectId {
    const uniqueRunPrefix = runId
        .slice("fix12c-".length)
        .replace(/-/g, "")
        .slice(0, 10);
    const sequence = ordinal.toString(16).padStart(6, "0");

    return new mongoose.Types.ObjectId(
        `${objectIdTimestamp}${uniqueRunPrefix}${sequence}`
    );
}

function resultIds<T extends { _id: mongoose.Types.ObjectId }>(
    facet: AdminSearchFacet<T>
): string[] {
    return facet.results.map((result) => result._id.toHexString());
}

function expectedIds(ids: mongoose.Types.ObjectId[]): string[] {
    return ids.map((id) => id.toHexString());
}

function assertFacet<T extends { _id: mongoose.Types.ObjectId }>(
    facet: AdminSearchFacet<T>,
    expected: mongoose.Types.ObjectId[]
): void {
    assert.equal(facet.totalRecords[0]?.count ?? 0, expected.length);
    assert.deepEqual(resultIds(facet), expectedIds(expected));
}

function assertPage<T extends { _id: mongoose.Types.ObjectId }>(
    facet: AdminSearchFacet<T>,
    expectedPage: mongoose.Types.ObjectId[],
    totalRecords: number
): void {
    assert.equal(facet.totalRecords[0]?.count, totalRecords);
    assert.deepEqual(resultIds(facet), expectedIds(expectedPage));
}

test(
    "admin shop and order search pipelines execute against isolated MongoDB fixtures",
    { timeout: 60_000 },
    async (t) => {
        const testConfig = readFileSync(
            new URL("../../../security-tests/test-config.env", import.meta.url),
            "utf8"
        )
            .trim()
            .split(/\r?\n/)
            .sort();
        assert.deepEqual(
            testConfig,
            [
                "MONGODB_URI=mongodb://127.0.0.1:27018/printnai_security_test",
                "SECURITY_TEST_ENABLED=true",
            ].sort()
        );
        assert.equal(TEST_MONGODB_URI, "mongodb://127.0.0.1:27018/printnai_security_test");
        for (const name of FORBIDDEN_ENVIRONMENT_VARIABLES) {
            assert.equal(
                process.env[name],
                undefined,
                `Inherited variable ${name} must be unset before MongoDB access.`
            );
        }
        assert.ok(
            !process.env.NODE_ENV || process.env.NODE_ENV === "test",
            "NODE_ENV must be unset or test before MongoDB access."
        );

        const runId = `fix12c-${randomUUID()}`;
        const runSuffix = runId.replace(/-/g, "");
        const collectionNames = {
            users: `fix12c_${runSuffix}_users`,
            shops: `fix12c_${runSuffix}_shops`,
            orders: `fix12c_${runSuffix}_orders`,
        };
        const fixtureSchema = new mongoose.Schema({}, {
            collection: collectionNames.users,
            strict: false,
            versionKey: false,
        });
        const UserFixture = mongoose.model(
            `Fix12CUser_${runSuffix}`,
            fixtureSchema,
            collectionNames.users
        );
        const ShopFixture = mongoose.model(
            `Fix12CShop_${runSuffix}`,
            new mongoose.Schema({}, {
                collection: collectionNames.shops,
                strict: false,
                versionKey: false,
            }),
            collectionNames.shops
        );
        const OrderFixture = mongoose.model(
            `Fix12COrder_${runSuffix}`,
            new mongoose.Schema({}, {
                collection: collectionNames.orders,
                strict: false,
                versionKey: false,
            }),
            collectionNames.orders
        );

        const createdAt = new Date("2026-01-01T00:00:00.000Z");
        const ownerName = `${runId}-OwnerNeedle-Unique`;
        const deletedOwnerName = `${runId}-DeletedOwner-Unique`;
        const customerName = `Customer${runId}NameToken`;
        const customerEmail = `${runSuffix}.customer@example.test`;
        const customerPhone = `${runId}-CustomerPhone-unique`;
        const roleName = `${runId}-SharedRoleName`;
        const shopNameTerm = `${runId}-ShopNameToken`;
        const shopOwnerTerm = `${runId}-ownerneedle`;
        const shopPhoneTerm = `${runId}-ShopPhone-unique`;
        const shopCityTerm = `${runId}-ShopCity-unique`;
        const shopPageTerm = `${runId}-ShopPage`;
        const orderNumberTerm = `${runId}-OrderNumber-unique`;
        const orderPageTerm = `${runId}-OrderPage`;
        const orphanOrderTerm = `${runId}-OrphanOrder-`;
        const regexTerm = "A.*(b)";

        const userIds = {
            owner: createObjectId(runId, 101),
            secondOwner: createObjectId(runId, 102),
            deletedOwner: createObjectId(runId, 103),
            customer: createObjectId(runId, 104),
            roleCustomer: createObjectId(runId, 105),
            roleShopOwner: createObjectId(runId, 106),
            deletedCustomer: createObjectId(runId, 107),
        };
        const users: FixtureDocument[] = [
            {
                _id: userIds.owner,
                __fix12cRunId: runId,
                name: ownerName,
                email: `${runSuffix}.owner@example.test`,
                role: "shop_owner",
            },
            {
                _id: userIds.secondOwner,
                __fix12cRunId: runId,
                name: `${runId}-SecondOwner`,
                email: `${runSuffix}.second-owner@example.test`,
                role: "shop_owner",
            },
            {
                _id: userIds.deletedOwner,
                __fix12cRunId: runId,
                name: deletedOwnerName,
                email: `${runSuffix}.deleted-owner@example.test`,
                role: "shop_owner",
            },
            {
                _id: userIds.customer,
                __fix12cRunId: runId,
                name: customerName,
                email: customerEmail,
                phone: customerPhone,
                role: "customer",
            },
            {
                _id: userIds.roleCustomer,
                __fix12cRunId: runId,
                name: roleName,
                email: `${runSuffix}.role-customer@example.test`,
                role: "customer",
            },
            {
                _id: userIds.roleShopOwner,
                __fix12cRunId: runId,
                name: roleName,
                email: `${runSuffix}.role-shop-owner@example.test`,
                role: "shop_owner",
            },
            {
                _id: userIds.deletedCustomer,
                __fix12cRunId: runId,
                name: `${runId}-DeletedCustomer-Unique`,
                email: `${runSuffix}.deleted-customer@example.test`,
                phone: `${runId}-DeletedCustomerPhone`,
                role: "customer",
            },
        ];

        const shopIds = {
            literal: createObjectId(runId, 201),
            regexDecoy: createObjectId(runId, 202),
            deletedOwner: createObjectId(runId, 203),
            missingOwner: createObjectId(runId, 204),
            approvedTail: createObjectId(runId, 205),
            deletedShop: createObjectId(runId, 206),
        };
        const shops: FixtureDocument[] = [
            {
                _id: shopIds.literal,
                __fix12cRunId: runId,
                name: `${runId} ${shopNameTerm} ${shopPageTerm} a.*(B)`,
                address: `${runId} address one`,
                owner_id: userIds.owner,
                owner_name: `${runId} cached owner`,
                phone: shopPhoneTerm,
                city: shopCityTerm,
                approvalStatus: "approved",
                is_open: true,
                createdAt,
            },
            {
                _id: shopIds.regexDecoy,
                __fix12cRunId: runId,
                name: `${runId} ${shopPageTerm} AxyzB`,
                address: `${runId} address two`,
                owner_id: userIds.secondOwner,
                owner_name: `${runId} second cached owner`,
                phone: `${runId}-ShopPhone-decoy`,
                city: `${runId}-ShopCity-decoy`,
                approvalStatus: "pending",
                is_open: false,
                createdAt,
            },
            {
                _id: shopIds.deletedOwner,
                __fix12cRunId: runId,
                name: `${runId} ${shopPageTerm} deleted owner shop`,
                address: `${runId} address three`,
                owner_id: userIds.deletedOwner,
                owner_name: `${runId} deleted owner snapshot`,
                phone: `${runId}-ShopPhone-deleted-owner`,
                city: `${runId}-ShopCity-deleted-owner`,
                approvalStatus: "approved",
                is_open: true,
                createdAt,
            },
            {
                _id: shopIds.missingOwner,
                __fix12cRunId: runId,
                name: `${runId} ${shopPageTerm} missing owner shop`,
                address: `${runId} address four`,
                owner_id: createObjectId(runId, 901),
                owner_name: `${runId} absent owner snapshot`,
                phone: `${runId}-ShopPhone-missing-owner`,
                city: `${runId}-ShopCity-missing-owner`,
                approvalStatus: "rejected",
                is_open: false,
                createdAt,
            },
            {
                _id: shopIds.approvedTail,
                __fix12cRunId: runId,
                name: `${runId} ${shopPageTerm} approved tail`,
                address: `${runId} address five`,
                owner_id: userIds.secondOwner,
                owner_name: `${runId} second cached owner`,
                phone: `${runId}-ShopPhone-approved-tail`,
                city: `${runId}-ShopCity-approved-tail`,
                approvalStatus: "approved",
                is_open: true,
                createdAt,
            },
            {
                _id: shopIds.deletedShop,
                __fix12cRunId: runId,
                name: `${runId}-DeletedShop-Unique`,
                address: `${runId} address six`,
                owner_id: userIds.secondOwner,
                owner_name: `${runId} second cached owner`,
                phone: `${runId}-ShopPhone-deleted-shop`,
                city: `${runId}-ShopCity-deleted-shop`,
                approvalStatus: "rejected",
                is_open: false,
                createdAt,
            },
        ];

        const orderIds = {
            number: createObjectId(runId, 301),
            customer: createObjectId(runId, 302),
            shop: createObjectId(runId, 303),
            roleCustomer: createObjectId(runId, 304),
            roleShopOwner: createObjectId(runId, 305),
            deletedReferences: createObjectId(runId, 306),
            missingReferences: createObjectId(runId, 307),
        };
        const order = (
            id: mongoose.Types.ObjectId,
            ordinal: number,
            orderNumber: string,
            customerId: mongoose.Types.ObjectId,
            shopId: mongoose.Types.ObjectId
        ): FixtureDocument => ({
            _id: id,
            __fix12cRunId: runId,
            order_number: `${runId}-${orderPageTerm}-${ordinal}-${orderNumber}`,
            customer_id: customerId,
            shop_id: shopId,
            status: "placed",
            price_estimate: ordinal,
            file_name: `${runId}-file-${ordinal}.pdf`,
            file_type: "application/pdf",
            file_size: 100 + ordinal,
            total_pages: 1,
            copies: 1,
            paper_size: "A4",
            sides: "single",
            color_mode: "bw",
            estimate_status: "pending",
        });
        const orders: FixtureDocument[] = [
            order(
                orderIds.number,
                1,
                `${orderNumberTerm} ${regexTerm}`,
                userIds.customer,
                shopIds.literal
            ),
            order(
                orderIds.customer,
                2,
                "customer-fields",
                userIds.customer,
                shopIds.regexDecoy
            ),
            order(
                orderIds.shop,
                3,
                "shop-fields",
                userIds.customer,
                shopIds.literal
            ),
            order(
                orderIds.roleCustomer,
                4,
                "customer-role",
                userIds.roleCustomer,
                shopIds.approvedTail
            ),
            order(
                orderIds.roleShopOwner,
                5,
                "noncustomer-role",
                userIds.roleShopOwner,
                shopIds.approvedTail
            ),
            order(
                orderIds.deletedReferences,
                6,
                `${runId}-OrphanOrder-deleted-references`,
                userIds.deletedCustomer,
                shopIds.deletedShop
            ),
            order(
                orderIds.missingReferences,
                7,
                `${runId}-OrphanOrder-missing-references`,
                createObjectId(runId, 902),
                createObjectId(runId, 903)
            ),
        ];

        const deleteFixtureDocuments = async (
            model: (typeof UserFixture) | (typeof ShopFixture) | (typeof OrderFixture),
            documents: FixtureDocument[]
        ): Promise<number> => {
            const ids = documents.map((document) => document._id);
            const deleted = await model.collection.deleteMany({
                _id: { $in: ids },
                __fix12cRunId: runId,
            });
            const remaining = await model.collection.countDocuments({
                _id: { $in: ids },
            });
            assert.equal(remaining, 0, "Synthetic fixture identifiers remain after cleanup.");
            return deleted.deletedCount;
        };

        await mongoose.connect(TEST_MONGODB_URI, {
            autoIndex: false,
            serverSelectionTimeoutMS: 5_000,
        });

        try {
            assert.deepEqual(
                [
                    UserFixture.collection.name,
                    ShopFixture.collection.name,
                    OrderFixture.collection.name,
                ],
                [
                    collectionNames.users,
                    collectionNames.shops,
                    collectionNames.orders,
                ]
            );

            await UserFixture.collection.insertMany(users);
            await ShopFixture.collection.insertMany(shops);
            await OrderFixture.collection.insertMany(orders);

            await UserFixture.collection.deleteOne({
                _id: userIds.deletedOwner,
                __fix12cRunId: runId,
            });
            await UserFixture.collection.deleteOne({
                _id: userIds.deletedCustomer,
                __fix12cRunId: runId,
            });
            await ShopFixture.collection.deleteOne({
                _id: shopIds.deletedShop,
                __fix12cRunId: runId,
            });

            const getShopFacet = async (
                search: string,
                options: { status?: string; skip?: number; limit?: number } = {}
            ): Promise<AdminSearchFacet<ShopResult>> => {
                const result = await ShopFixture.aggregate<
                    AdminSearchFacet<ShopResult>
                >(
                    buildAdminShopSearchPipeline({
                        search,
                        status: options.status,
                        skip: options.skip ?? 0,
                        limit: options.limit ?? 100,
                        userCollection: UserFixture.collection.name,
                    })
                ).exec();
                assert.equal(result.length, 1);
                return result[0]!;
            };

            const getOrderFacet = async (
                search: string,
                options: { status?: string; skip?: number; limit?: number } = {}
            ): Promise<AdminSearchFacet<OrderResult>> => {
                const result = await OrderFixture.aggregate<
                    AdminSearchFacet<OrderResult>
                >(
                    buildAdminOrderSearchPipeline({
                        search,
                        status: options.status,
                        skip: options.skip ?? 0,
                        limit: options.limit ?? 100,
                        userCollection: UserFixture.collection.name,
                        shopCollection: ShopFixture.collection.name,
                    })
                ).exec();
                assert.equal(result.length, 1);
                return result[0]!;
            };

            await t.test("shop search matches shop name", async () => {
                assertFacet(
                    await getShopFacet(shopNameTerm),
                    [shopIds.literal]
                );
            });

            await t.test("shop search matches the referenced owner name", async () => {
                const facet = await getShopFacet(shopOwnerTerm);
                assertFacet(facet, [shopIds.literal]);
                assert.deepEqual(facet.results[0]?.owner_id, {
                    _id: userIds.owner,
                    name: ownerName,
                });
            });

            await t.test("shop search matches phone", async () => {
                assertFacet(
                    await getShopFacet(shopPhoneTerm),
                    [shopIds.literal]
                );
            });

            await t.test("shop approval status filters the exact fixture set", async () => {
                assertFacet(
                    await getShopFacet("", { status: "approved" }),
                    [
                        shopIds.approvedTail,
                        shopIds.deletedOwner,
                        shopIds.literal,
                    ]
                );
            });

            await t.test("order search matches order number", async () => {
                assertFacet(
                    await getOrderFacet(orderNumberTerm),
                    [orderIds.number]
                );
            });

            await t.test("order search matches customer name", async () => {
                assertFacet(
                    await getOrderFacet(customerName.toLowerCase()),
                    [orderIds.shop, orderIds.customer, orderIds.number]
                );
            });

            await t.test("order search matches customer email", async () => {
                assertFacet(
                    await getOrderFacet(customerEmail.toUpperCase()),
                    [orderIds.shop, orderIds.customer, orderIds.number]
                );
            });

            await t.test("order search matches customer phone", async () => {
                assertFacet(
                    await getOrderFacet(customerPhone.toUpperCase()),
                    [orderIds.shop, orderIds.customer, orderIds.number]
                );
            });

            await t.test("order search matches shop name", async () => {
                assertFacet(
                    await getOrderFacet(shopNameTerm),
                    [orderIds.shop, orderIds.number]
                );
            });

            await t.test("order search matches shop city", async () => {
                assertFacet(
                    await getOrderFacet(shopCityTerm),
                    [orderIds.shop, orderIds.number]
                );
            });

            await t.test("order search matches shop phone", async () => {
                assertFacet(
                    await getOrderFacet(shopPhoneTerm),
                    [orderIds.shop, orderIds.number]
                );
            });

            await t.test("order search matches a valid ObjectId exactly", async () => {
                assertFacet(
                    await getOrderFacet(orderIds.number.toHexString()),
                    [orderIds.number]
                );
            });

            await t.test("invalid ObjectId search returns no matching records", async () => {
                assertFacet(
                    await getOrderFacet(`${runId}-not-an-object-id`),
                    []
                );
            });

            await t.test("customer lookup excludes matching non-customer roles", async () => {
                assertFacet(await getOrderFacet(roleName), [
                    orderIds.roleCustomer,
                ]);
            });

            await t.test("deleted and missing references do not match or populate", async () => {
                assertFacet(await getShopFacet(deletedOwnerName), []);
                assertFacet(
                    await getOrderFacet(`${runId}-DeletedCustomer-Unique`),
                    []
                );
                assertFacet(
                    await getOrderFacet(`${runId}-DeletedShop-Unique`),
                    []
                );

                const shopFacet = await getShopFacet(shopPageTerm);
                const shopById = new Map(
                    shopFacet.results.map((shop) => [
                        shop._id.toHexString(),
                        shop,
                    ])
                );
                assert.equal(
                    shopById.get(shopIds.deletedOwner.toHexString())?.owner_id,
                    null
                );
                assert.equal(
                    shopById.get(shopIds.missingOwner.toHexString())?.owner_id,
                    null
                );

                const orderFacet = await getOrderFacet(
                    orphanOrderTerm
                );
                assertFacet(orderFacet, [
                    orderIds.missingReferences,
                    orderIds.deletedReferences,
                ]);
                for (const result of orderFacet.results) {
                    assert.equal(result.customer_id, null);
                    assert.equal(result.shop_id, null);
                }
            });

            await t.test("counts and pagination honor exact shop boundaries", async () => {
                const first = await getShopFacet(shopPageTerm, {
                    skip: 0,
                    limit: 2,
                });
                assertPage(
                    first,
                    [shopIds.approvedTail, shopIds.missingOwner],
                    5
                );

                const middle = await getShopFacet(shopPageTerm, {
                    skip: 2,
                    limit: 2,
                });
                assertPage(
                    middle,
                    [shopIds.deletedOwner, shopIds.regexDecoy],
                    5
                );

                const last = await getShopFacet(shopPageTerm, {
                    skip: 4,
                    limit: 2,
                });
                assertPage(last, [shopIds.literal], 5);

                const beyond = await getShopFacet(shopPageTerm, {
                    skip: 5,
                    limit: 2,
                });
                assert.equal(beyond.totalRecords[0]?.count, 5);
                assert.deepEqual(beyond.results, []);
            });

            await t.test("counts and pagination honor exact order boundaries", async () => {
                const first = await getOrderFacet(orderPageTerm, {
                    skip: 0,
                    limit: 3,
                });
                assertPage(
                    first,
                    [
                        orderIds.missingReferences,
                        orderIds.deletedReferences,
                        orderIds.roleShopOwner,
                    ],
                    7
                );

                const middle = await getOrderFacet(orderPageTerm, {
                    skip: 3,
                    limit: 3,
                });
                assertPage(
                    middle,
                    [
                        orderIds.roleCustomer,
                        orderIds.shop,
                        orderIds.customer,
                    ],
                    7
                );

                const last = await getOrderFacet(orderPageTerm, {
                    skip: 6,
                    limit: 3,
                });
                assertPage(last, [orderIds.number], 7);

                const beyond = await getOrderFacet(orderPageTerm, {
                    skip: 7,
                    limit: 3,
                });
                assert.equal(beyond.totalRecords[0]?.count, 7);
                assert.deepEqual(beyond.results, []);
            });

            await t.test("both pipelines sort stably with deterministic tie breakers", async () => {
                const expectedShops = [
                    shopIds.approvedTail,
                    shopIds.missingOwner,
                    shopIds.deletedOwner,
                    shopIds.regexDecoy,
                    shopIds.literal,
                ];
                const expectedOrders = [
                    orderIds.missingReferences,
                    orderIds.deletedReferences,
                    orderIds.roleShopOwner,
                    orderIds.roleCustomer,
                    orderIds.shop,
                    orderIds.customer,
                    orderIds.number,
                ];
                const shopsFirst = await getShopFacet("");
                const shopsSecond = await getShopFacet("");
                assertFacet(shopsFirst, expectedShops);
                assert.deepEqual(resultIds(shopsSecond), resultIds(shopsFirst));

                const ordersFirst = await getOrderFacet("");
                const ordersSecond = await getOrderFacet("");
                assertFacet(ordersFirst, expectedOrders);
                assert.deepEqual(resultIds(ordersSecond), resultIds(ordersFirst));
            });

            await t.test("search is case-insensitive and matches literal substrings", async () => {
                assertFacet(
                    await getShopFacet(shopNameTerm.toUpperCase()),
                    [shopIds.literal]
                );
                assertFacet(
                    await getOrderFacet(customerName.toUpperCase()),
                    [orderIds.shop, orderIds.customer, orderIds.number]
                );
            });

            await t.test("regex metacharacters are treated as literal text", async () => {
                assertFacet(
                    await getShopFacet(regexTerm),
                    [shopIds.literal]
                );
                assertFacet(
                    await getOrderFacet(regexTerm),
                    [orderIds.shop, orderIds.number]
                );
            });

            await t.test("empty search returns all remaining synthetic records", async () => {
                assertFacet(await getShopFacet(""), [
                    shopIds.approvedTail,
                    shopIds.missingOwner,
                    shopIds.deletedOwner,
                    shopIds.regexDecoy,
                    shopIds.literal,
                ]);
                assertFacet(await getOrderFacet(""), [
                    orderIds.missingReferences,
                    orderIds.deletedReferences,
                    orderIds.roleShopOwner,
                    orderIds.roleCustomer,
                    orderIds.shop,
                    orderIds.customer,
                    orderIds.number,
                ]);
            });
        } finally {
            try {
                const cleanupResults = await Promise.allSettled([
                    deleteFixtureDocuments(UserFixture, users),
                    deleteFixtureDocuments(ShopFixture, shops),
                    deleteFixtureDocuments(OrderFixture, orders),
                ]);
                const failedCleanups = cleanupResults.filter(
                    (result) => result.status === "rejected"
                );
                assert.equal(failedCleanups.length, 0, "Fixture cleanup failed.");
                const expectedUserDeletes = users.length - 2;
                const expectedShopDeletes = shops.length - 1;
                const userDeleteCount =
                    cleanupResults[0].status === "fulfilled"
                        ? cleanupResults[0].value
                        : -1;
                const shopDeleteCount =
                    cleanupResults[1].status === "fulfilled"
                        ? cleanupResults[1].value
                        : -1;
                const orderDeleteCount =
                    cleanupResults[2].status === "fulfilled"
                        ? cleanupResults[2].value
                        : -1;
                assert.equal(userDeleteCount, expectedUserDeletes);
                assert.equal(shopDeleteCount, expectedShopDeletes);
                assert.equal(orderDeleteCount, orders.length);
            } finally {
                await mongoose.disconnect();
            }
        }
    }
);
