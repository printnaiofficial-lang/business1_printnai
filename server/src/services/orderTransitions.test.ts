import assert from "node:assert/strict";
import { test } from "node:test";
import { Order, ORDER_STATUSES } from "../models/Order.js";
import {
    isShopFulfillmentTransition,
    isShopFulfillmentTarget,
    requiresVerifiedPaymentForFulfillment,
    SHOP_FULFILLMENT_TRANSITIONS,
} from "./orderTransitions.js";

test("Mongoose status enum matches the TypeScript status type and keeps legacy statuses readable", () => {
    assert.deepEqual(Order.schema.path("status").options.enum, ORDER_STATUSES);
    for (const status of ["pending", "payment_submitted", "cancelled", "rejected", "failed"]) {
        assert.ok(ORDER_STATUSES.includes(status as (typeof ORDER_STATUSES)[number]));
    }
});

test("shop transition matrix includes only approved fulfillment edges", () => {
    assert.deepEqual(SHOP_FULFILLMENT_TRANSITIONS, {
        placed: ["rejected"],
        pending: ["rejected"],
        confirmed: ["accepted"],
        accepted: ["printing", "failed"],
        printing: ["ready", "failed"],
        ready: ["collected"],
    });
    assert.equal(isShopFulfillmentTransition("confirmed", "rejected"), false);
    assert.equal(isShopFulfillmentTarget("accepted"), true);
    assert.equal(isShopFulfillmentTarget("cancelled"), false);
    assert.equal(requiresVerifiedPaymentForFulfillment("accepted"), true);
    assert.equal(requiresVerifiedPaymentForFulfillment("printing"), true);
    assert.equal(requiresVerifiedPaymentForFulfillment("ready"), true);
    assert.equal(requiresVerifiedPaymentForFulfillment("collected"), true);
    assert.equal(requiresVerifiedPaymentForFulfillment("rejected"), false);
});
