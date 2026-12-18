import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import type { Response } from "express";
import type { AuthRequest } from "../middleware/auth.js";
import {
    findFileOwnedByUser,
    findOrderInOwnedShop,
    findShopOwnedByUser,
    isShopOwner,
} from "./fileAuthorization.js";

test("file lookup is scoped to the authenticated owner", async () => {
    const file = { _id: "file-1", user_id: "user-1" };
    const lookupFilters: unknown[] = [];
    const findOne = async (filter: { _id: string; user_id: string }) => {
        lookupFilters.push(filter);
        return filter._id === file._id && filter.user_id === file.user_id ? file : null;
    };

    assert.equal(await findFileOwnedByUser("file-1", "user-1", findOne), file);
    assert.equal(await findFileOwnedByUser("file-1", "user-2", findOne), null);
    assert.deepEqual(lookupFilters, [
        { _id: "file-1", user_id: "user-1" },
        { _id: "file-1", user_id: "user-2" },
    ]);
});

test("shop lookup is scoped to the authenticated owner", async () => {
    const shop = { _id: "shop-1", owner_id: "owner-1" };
    const findOne = async (filter: { owner_id: string }) =>
        filter.owner_id === shop.owner_id ? shop : null;

    assert.equal(await findShopOwnedByUser("owner-1", findOne), shop);
    assert.equal(await findShopOwnedByUser("owner-2", findOne), null);
});

test("shop order lookup requires the order to belong to the owner's shop", async () => {
    const shop = { _id: "shop-1", owner_id: "owner-1" };
    const otherShop = { _id: "shop-2", owner_id: "owner-2" };
    const order = { _id: "order-1", shop_id: "shop-1" };
    const otherOrder = { _id: "order-2", shop_id: "shop-2" };
    const orderFilters: unknown[] = [];
    const findShop = async (filter: { owner_id: string }) =>
        filter.owner_id === shop.owner_id
            ? shop
            : filter.owner_id === otherShop.owner_id
                ? otherShop
                : null;
    const findOrder = async (filter: { _id: string; shop_id: string }) => {
        orderFilters.push(filter);
        return [order, otherOrder].find(
            (candidate) =>
                filter._id === candidate._id && filter.shop_id === candidate.shop_id,
        ) ?? null;
    };

    assert.deepEqual(
        await findOrderInOwnedShop("owner-1", "order-1", findShop, findOrder),
        { shop, order },
    );
    assert.deepEqual(await findOrderInOwnedShop("owner-2", "order-1", findShop, findOrder), {
        reason: "order_not_found",
    });
    assert.deepEqual(
        await findOrderInOwnedShop("owner-1", "order-2", findShop, findOrder),
        { reason: "order_not_found" },
    );
    assert.deepEqual(orderFilters, [
        { _id: "order-1", shop_id: "shop-1" },
        { _id: "order-1", shop_id: "shop-2" },
        { _id: "order-2", shop_id: "shop-1" },
    ]);
});

test("shop staff do not pass the owner-only file access role check", () => {
    assert.equal(isShopOwner("shop_owner"), true);
    assert.equal(isShopOwner("shop_staff"), false);
    assert.equal(isShopOwner("customer"), false);
});

test("authentication middleware rejects requests without a bearer token", async () => {
    const originalSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = randomBytes(32).toString("base64url");
    try {
        const { authenticate } = await import("../middleware/auth.js");
        let responseStatus: number | undefined;
        let responseBody: unknown;
        let nextCalled = false;
        const response = {
            status(status: number) {
                responseStatus = status;
                return this;
            },
            json(body: unknown) {
                responseBody = body;
                return this;
            },
        } as unknown as Response;

        authenticate(
            { headers: {} } as AuthRequest,
            response,
            () => {
                nextCalled = true;
            },
        );

        assert.equal(responseStatus, 401);
        assert.deepEqual(responseBody, {
            success: false,
            message: "Authentication required",
        });
        assert.equal(nextCalled, false);
    } finally {
        if (originalSecret === undefined) {
            delete process.env.JWT_SECRET;
        } else {
            process.env.JWT_SECRET = originalSecret;
        }
    }
});
