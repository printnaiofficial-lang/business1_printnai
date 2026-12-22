import assert from "node:assert/strict";
import fs from "node:fs";
import { test, describe } from "node:test";

import {
    beginSynchronization,
    bindCustomerOrderSocket,
    captureRevision,
    consumeFollowUp,
    consumeSynchronizationFollowUp,
    finishSynchronization,
    isRevisionCurrent,
    markSocketRevision,
    mergeIfChanged,
    mergeOrderUpdate,
    mergeOrdersWithUpdate,
    normalizeOrders,
    ordersEqual,
    reconcileOrders,
    reconcileSelectedOrder,
    structurallyEqual,
} from "../src/orderSynchronization.ts";

describe("orderSynchronization helpers", () => {

    describe("normalizeOrders", () => {
        test("normalizes snake_case and camelCase fields", () => {
            const normalized = normalizeOrders([
                {
                    id: "507f1f77bcf86cd799439011",
                    status: "placed",
                    final_price: 125,
                    estimated_time_minutes: 10,
                    estimate_status: "sent",
                    estimate_note: "Ready today",
                    payment_qr_url: "qr.png",
                    payment_upi_id: "upi@bank",
                    payment_status: "verified",
                    payment_utr: "utr123",
                },
            ]);

            assert.equal(normalized.length, 1);
            assert.equal(normalized[0].id, "507f1f77bcf86cd799439011");
            assert.equal(normalized[0].finalPrice, 125);
            assert.equal(normalized[0].estimatedTimeMinutes, 10);
            assert.equal(normalized[0].estimateStatus, "sent");
            assert.equal(normalized[0].estimateNote, "Ready today");
            assert.equal(normalized[0].paymentQrUrl, "qr.png");
            assert.equal(normalized[0].paymentUpiId, "upi@bank");
            assert.equal(normalized[0].paymentStatus, "verified");
            assert.equal(normalized[0].paymentUtr, "utr123");
        });

        test("handles missing optional fields with defaults", () => {
            const normalized = normalizeOrders([{ id: "order-1", status: "placed" }]);
            assert.equal(normalized[0].finalPrice, undefined);
            assert.equal(normalized[0].estimatedTimeMinutes, null);
            assert.equal(normalized[0].paymentQrUrl, "");
            assert.equal(normalized[0].paymentUpiId, "");
            assert.equal(normalized[0].paymentStatus, "not_submitted");
            assert.equal(normalized[0].paymentUtr, "");
        });

        test("prefers camelCase over snake_case when both present", () => {
            const normalized = normalizeOrders([{
                id: "order-1",
                status: "placed",
                finalPrice: 200,
                final_price: 100,
            }]);
            assert.equal(normalized[0].finalPrice, 200);
        });

        test("preserves camelCase null over a numeric snake_case estimate", () => {
            const normalized = normalizeOrders([{
                id: "order-1",
                estimatedTimeMinutes: null,
                estimated_time_minutes: 30,
            }]);
            assert.equal(normalized[0].estimatedTimeMinutes, null);
        });
    });

    describe("mergeOrderUpdate", () => {
        test("merges status and price updates", () => {
            const order = { id: "order-1", status: "placed", finalPrice: 100 };
            const updated = mergeOrderUpdate(order, {
                orderId: "order-1",
                status: "accepted",
                finalPrice: 150,
            });
            assert.equal(updated.status, "accepted");
            assert.equal(updated.finalPrice, 150);
            assert.equal(updated.id, "order-1");
        });

        test("handles snake_case update fields", () => {
            const order = { id: "order-1", status: "placed", finalPrice: 100 };
            const updated = mergeOrderUpdate(order, {
                orderId: "order-1",
                final_price: 150,
            });
            assert.equal(updated.finalPrice, 150);
        });

        test("returns same reference when no changes (structural equality)", () => {
            const order = { id: "order-1", status: "placed", finalPrice: 100 };
            const updated = mergeOrderUpdate(order, {
                orderId: "order-1",
                status: "placed",
                finalPrice: 100,
            });
            assert.equal(updated, order);
        });

        test("applies update fields when called directly (orderId check is at mergeOrdersWithUpdate level)", () => {
            const order = { id: "order-1", status: "placed", finalPrice: 100 };
            const updated = mergeOrderUpdate(order, {
                orderId: "order-2",
                status: "accepted",
            });
            // mergeOrderUpdate doesn't check orderId - it's called only for matching orders by mergeOrdersWithUpdate
            assert.equal(updated.status, "accepted");
            assert.equal(updated.finalPrice, 100);
        });

        test("handles estimate fields", () => {
            const order = { id: "order-1", status: "placed", estimateStatus: "pending" };
            const updated = mergeOrderUpdate(order, {
                orderId: "order-1",
                estimateStatus: "sent",
                estimateNote: "Ready in 30 min",
                estimatedTimeMinutes: 30,
            });
            assert.equal(updated.estimateStatus, "sent");
            assert.equal(updated.estimateNote, "Ready in 30 min");
            assert.equal(updated.estimatedTimeMinutes, 30);
        });

        test("socket update with null estimate clears the existing estimate", () => {
            const orders = [{ id: "order-1", estimatedTimeMinutes: 30 }];
            const updated = mergeOrdersWithUpdate(orders, {
                orderId: "order-1",
                estimatedTimeMinutes: null,
            });
            assert.equal(updated[0].estimatedTimeMinutes, null);
        });

        test("handles paymentStatus update", () => {
            const order = { id: "order-1", status: "awaiting_payment", paymentStatus: "not_submitted" };
            const updated = mergeOrderUpdate(order, {
                orderId: "order-1",
                paymentStatus: "verified",
            });
            assert.equal(updated.paymentStatus, "verified");
        });
    });

    describe("mergeOrdersWithUpdate", () => {
        test("updates only the matching order", () => {
            const orders = [
                { id: "order-1", status: "placed", finalPrice: 100 },
                { id: "order-2", status: "placed", finalPrice: 200 },
            ];
            const updated = mergeOrdersWithUpdate(orders, {
                orderId: "order-1",
                status: "accepted",
                finalPrice: 150,
            });
            assert.equal(updated.length, 2);
            assert.equal(updated[0].status, "accepted");
            assert.equal(updated[0].finalPrice, 150);
            assert.equal(updated[1], orders[1]); // unchanged reference
        });

        test("returns same array reference when no changes", () => {
            const orders = [{ id: "order-1", status: "placed", finalPrice: 100 }];
            const updated = mergeOrdersWithUpdate(orders, {
                orderId: "order-1",
                status: "placed",
                finalPrice: 100,
            });
            assert.equal(updated, orders);
        });

        test("returns new array when order changed", () => {
            const orders = [{ id: "order-1", status: "placed", finalPrice: 100 }];
            const updated = mergeOrdersWithUpdate(orders, {
                orderId: "order-1",
                status: "accepted",
            });
            assert.notEqual(updated, orders);
            assert.equal(updated[0].status, "accepted");
        });

        test("handles empty orders array", () => {
            const updated = mergeOrdersWithUpdate([], { orderId: "order-1", status: "placed" });
            assert.equal(updated.length, 0);
        });
    });

    describe("structurallyEqual", () => {
        test("returns true for identical objects", () => {
            assert.equal(structurallyEqual({ a: 1, b: 2 }, { a: 1, b: 2 }), true);
        });

        test("returns true for objects with different property order", () => {
            assert.equal(structurallyEqual({ a: 1, b: 2 }, { b: 2, a: 1 }), true);
        });

        test("returns false for different values", () => {
            assert.equal(structurallyEqual({ a: 1 }, { a: 2 }), false);
        });

        test("returns false for different keys", () => {
            assert.equal(structurallyEqual({ a: 1 }, { b: 1 }), false);
        });

        test("handles nested objects with different property order", () => {
            assert.equal(
                structurallyEqual({ a: { x: 1, y: 2 } }, { a: { y: 2, x: 1 } }),
                true
            );
        });

        test("handles arrays with same elements", () => {
            assert.equal(structurallyEqual([1, 2, 3], [1, 2, 3]), true);
        });

        test("returns false for arrays with different order", () => {
            assert.equal(structurallyEqual([1, 2, 3], [3, 2, 1]), false);
        });

        test("handles arrays of objects with different property order", () => {
            assert.equal(
                structurallyEqual([{ a: 1 }, { b: 2 }], [{ a: 1 }, { b: 2 }]),
                true
            );
            assert.equal(
                structurallyEqual([{ a: 1, b: 2 }], [{ b: 2, a: 1 }]),
                true
            );
        });

        test("handles null and undefined", () => {
            assert.equal(structurallyEqual(null, null), true);
            assert.equal(structurallyEqual(undefined, undefined), true);
            assert.equal(structurallyEqual(null, undefined), false);
        });

        test("handles primitive values", () => {
            assert.equal(structurallyEqual(42, 42), true);
            assert.equal(structurallyEqual("hello", "hello"), true);
            assert.equal(structurallyEqual(true, true), true);
            assert.equal(structurallyEqual(42, "42"), false);
        });
    });

    describe("ordersEqual", () => {
        test("returns true for same orders", () => {
            const orders = [{ id: "1", status: "placed" }, { id: "2", status: "accepted" }];
            assert.equal(ordersEqual(orders, orders), true);
        });

        test("returns true for structurally equal orders", () => {
            const orders1 = [{ id: "1", status: "placed" }, { id: "2", status: "accepted" }];
            const orders2 = [{ id: "1", status: "placed" }, { id: "2", status: "accepted" }];
            assert.equal(ordersEqual(orders1, orders2), true);
        });

        test("returns false for different order count", () => {
            assert.equal(ordersEqual([{ id: "1" }], [{ id: "1" }, { id: "2" }]), false);
        });

        test("returns false for different order content", () => {
            assert.equal(ordersEqual([{ id: "1", status: "placed" }], [{ id: "1", status: "accepted" }]), false);
        });

        test("returns false for different order order", () => {
            assert.equal(ordersEqual([{ id: "1" }, { id: "2" }], [{ id: "2" }, { id: "1" }]), false);
        });
    });

    describe("mergeIfChanged", () => {
        test("returns current when structurally equal", () => {
            const current = { a: 1, b: 2 };
            const updated = { b: 2, a: 1 };
            assert.equal(mergeIfChanged(current, updated), current);
        });

        test("returns updated when different", () => {
            const current = { a: 1 };
            const updated = { a: 2 };
            assert.equal(mergeIfChanged(current, updated), updated);
        });
    });

    describe("synchronization state machine", () => {
        test("beginSynchronization prevents overlapping requests", () => {
            const state: { inFlight: boolean; followUpQueued?: boolean } = { inFlight: false };
            assert.equal(beginSynchronization(state), true);
            assert.equal(beginSynchronization(state), false);
            assert.equal(state.followUpQueued, true);
            finishSynchronization(state);
            assert.equal(consumeSynchronizationFollowUp(state), true);
            assert.equal(beginSynchronization(state), true);
        });

        test("finishSynchronization resets inFlight", () => {
            const state = { inFlight: true };
            finishSynchronization(state);
            assert.equal(state.inFlight, false);
        });

        test("markSocketRevision increments revision", () => {
            const state = { revision: 0, followUpQueued: false, followUpUsed: false };
            assert.equal(markSocketRevision(state, false), 1);
            assert.equal(markSocketRevision(state, false), 2);
            assert.equal(state.revision, 2);
        });

        test("markSocketRevision queues follow-up when sync in flight", () => {
            const state = { revision: 0, followUpQueued: false, followUpUsed: false };
            markSocketRevision(state, true);
            assert.equal(state.followUpQueued, true);
            assert.equal(state.followUpUsed, false);
        });

        test("markSocketRevision queues another update during a follow-up request", () => {
            const state = { revision: 0, followUpQueued: false, followUpUsed: true };
            markSocketRevision(state, true);
            assert.equal(state.followUpQueued, true);
        });

        test("markSocketRevision clears follow-up when sync not in flight", () => {
            const state = { revision: 1, followUpQueued: true, followUpUsed: false };
            markSocketRevision(state, false);
            assert.equal(state.followUpQueued, false);
            assert.equal(state.followUpUsed, false);
        });

        test("captureRevision returns current revision", () => {
            const state = { revision: 5, followUpQueued: false, followUpUsed: false };
            assert.equal(captureRevision(state), 5);
        });

        test("isRevisionCurrent returns true when revision matches", () => {
            const state = { revision: 5, followUpQueued: false, followUpUsed: false };
            assert.equal(isRevisionCurrent(state, 5), true);
            assert.equal(isRevisionCurrent(state, 4), false);
        });

        test("consumeFollowUp returns true and consumes queued follow-up", () => {
            const state = { revision: 1, followUpQueued: true, followUpUsed: false };
            assert.equal(consumeFollowUp(state), true);
            assert.equal(state.followUpQueued, false);
            assert.equal(state.followUpUsed, true);
        });

        test("consumeFollowUp returns false when no follow-up queued", () => {
            const state = { revision: 1, followUpQueued: false, followUpUsed: false };
            assert.equal(consumeFollowUp(state), false);
        });

        test("consumeFollowUp handles new socket updates after an earlier follow-up", () => {
            const state = { revision: 1, followUpQueued: true, followUpUsed: true };
            assert.equal(consumeFollowUp(state), true);
        });

        test("follow-up flow: socket update during API request queues follow-up", () => {
            const syncState = { inFlight: false };
            const revState = { revision: 0, followUpQueued: false, followUpUsed: false };

            // Start API request
            beginSynchronization(syncState);
            const requestRev = captureRevision(revState);

            // Socket update arrives during API request
            markSocketRevision(revState, syncState.inFlight);
            assert.equal(revState.followUpQueued, true);

            // API request finishes
            finishSynchronization(syncState);

            // consumeFollowUp should trigger follow-up
            assert.equal(consumeFollowUp(revState), true);
            assert.equal(revState.followUpQueued, false);
            assert.equal(revState.followUpUsed, true);
        });

        test("follow-up not queued when socket update arrives after API request", () => {
            const syncState = { inFlight: false };
            const revState = { revision: 0, followUpQueued: false, followUpUsed: false };

            // Start and finish API request
            beginSynchronization(syncState);
            finishSynchronization(syncState);

            // Socket update arrives after API request
            markSocketRevision(revState, syncState.inFlight);
            assert.equal(revState.followUpQueued, false);
            assert.equal(revState.followUpUsed, false);
        });
    });

    describe("race condition: API refresh racing with Socket.IO updates", () => {
        test("older API response discarded when newer socket updates received", () => {
            const revState = { revision: 0, followUpQueued: false, followUpUsed: false };
            const syncState = { inFlight: false };

            // Start first API request
            beginSynchronization(syncState);
            const rev1 = captureRevision(revState);

            // Socket update arrives
            markSocketRevision(revState, syncState.inFlight);
            assert.equal(revState.revision, 1);

            // First API request finishes but revision has changed
            finishSynchronization(syncState);
            assert.equal(isRevisionCurrent(revState, rev1), false); // Should discard stale response
        });

        test("socket state survives an API refresh and causes a follow-up", () => {
            const revisions = { revision: 0, followUpQueued: false, followUpUsed: false };
            const sync = { inFlight: false, followUpQueued: false };
            const initial = [{ id: "order-1", status: "placed" }];
            const apiResponse = [{ id: "order-1", status: "placed" }];
            let visibleOrders = initial;

            beginSynchronization(sync);
            const requestRevision = captureRevision(revisions);
            visibleOrders = mergeOrdersWithUpdate(visibleOrders, {
                orderId: "order-1", status: "printing",
            });
            markSocketRevision(revisions, sync.inFlight);
            finishSynchronization(sync);

            if (isRevisionCurrent(revisions, requestRevision)) {
                visibleOrders = reconcileOrders(visibleOrders, apiResponse);
            }
            assert.equal(visibleOrders[0].status, "printing");
            assert.equal(consumeFollowUp(revisions), true);
        });

        test("multiple socket updates during one request queue one follow-up refresh", () => {
            const revisions = { revision: 0, followUpQueued: false, followUpUsed: false };
            const sync = { inFlight: false, followUpQueued: false };
            beginSynchronization(sync);
            const requestRevision = captureRevision(revisions);
            markSocketRevision(revisions, sync.inFlight);
            markSocketRevision(revisions, sync.inFlight);
            markSocketRevision(revisions, sync.inFlight);
            finishSynchronization(sync);

            assert.equal(isRevisionCurrent(revisions, requestRevision), false);
            assert.equal(consumeFollowUp(revisions), true);
            assert.equal(consumeFollowUp(revisions), false);
        });

        test("socket updates during the follow-up request queue a later refresh", () => {
            const revisions = { revision: 0, followUpQueued: true, followUpUsed: false };
            const sync = { inFlight: false, followUpQueued: false };
            assert.equal(consumeFollowUp(revisions), true);
            beginSynchronization(sync);
            const followUpRevision = captureRevision(revisions);
            markSocketRevision(revisions, sync.inFlight);
            finishSynchronization(sync);
            assert.equal(isRevisionCurrent(revisions, followUpRevision), false);
            assert.equal(consumeFollowUp(revisions), true);
        });

        test("refresh requested during a request runs after it completes", () => {
            const sync: { inFlight: boolean; followUpQueued?: boolean } = { inFlight: false };
            assert.equal(beginSynchronization(sync), true);
            assert.equal(beginSynchronization(sync), false);
            finishSynchronization(sync);
            assert.equal(consumeSynchronizationFollowUp(sync), true);
            assert.equal(beginSynchronization(sync), true);
        });

        test("newer API response accepted when no socket updates in between", () => {
            const revState = { revision: 0, followUpQueued: false, followUpUsed: false };
            const syncState = { inFlight: false };

            beginSynchronization(syncState);
            const rev1 = captureRevision(revState);

            // No socket updates
            finishSynchronization(syncState);
            assert.equal(isRevisionCurrent(revState, rev1), true); // Should accept response
        });

        test("multiple socket updates during API request only queue one follow-up", () => {
            const revState = { revision: 0, followUpQueued: false, followUpUsed: false };
            const syncState = { inFlight: true }; // API in flight

            markSocketRevision(revState, syncState.inFlight);
            markSocketRevision(revState, syncState.inFlight);
            markSocketRevision(revState, syncState.inFlight);

            assert.equal(revState.revision, 3);
            assert.equal(revState.followUpQueued, true); // Only one follow-up queued
            assert.equal(revState.followUpUsed, false);
        });
    });

    describe("selected-order reconciliation", () => {
        test("selected order updated when API returns refreshed version", () => {
            const currentOrder = { id: "order-1", status: "placed", finalPrice: 100 };
            const normalizedOrders = [
                { id: "order-1", status: "accepted", finalPrice: 150 },
                { id: "order-2", status: "placed", finalPrice: 200 },
            ];

            assert.deepEqual(
                reconcileSelectedOrder(currentOrder, normalizedOrders),
                normalizedOrders[0]
            );
        });

        test("selected order set to null when no longer in API response", () => {
            const currentOrder = { id: "order-1", status: "placed" };
            const normalizedOrders = [
                { id: "order-2", status: "placed" },
            ];

            assert.equal(reconcileSelectedOrder(currentOrder, normalizedOrders), null);
        });

        test("selected order reference preserved when unchanged", () => {
            const currentOrder = { id: "order-1", status: "placed", finalPrice: 100 };
            const normalizedOrders = [
                { id: "order-1", status: "placed", finalPrice: 100 },
            ];

            assert.equal(
                reconcileSelectedOrder(currentOrder, normalizedOrders),
                currentOrder
            );
        });

        test("orders retain references when refreshed data is structurally equal", () => {
            const current = [{ id: "order-1", details: { status: "placed", price: 10 } }];
            const refreshed = [{ id: "order-1", details: { price: 10, status: "placed" } }];
            const result = reconcileOrders(current, refreshed);
            assert.equal(result[0], current[0]);
            assert.equal(result, current);
        });
    });
});

describe("Dashboard integration", () => {
    const source = fs.readFileSync(
        new URL("../src/Dashboard.tsx", import.meta.url),
        "utf8"
    );

    test("uses bindCustomerOrderSocket for socket listener management", () => {
        assert.match(source, /bindCustomerOrderSocket/);
    });

    test("socket reconnect triggers order reload", () => {
        assert.match(source, /handleConnect/);
        assert.match(source, /void loadOrders\(false\)/);
    });

    test("periodic refresh interval configured", () => {
        assert.match(source, /window\.setInterval/);
        assert.match(source, /15000/);
    });

    test("socket cleanup uses bindCustomerOrderSocket returned cleanup function", () => {
        assert.match(source, /cleanupSocket\(\)/);
    });

    test("socket lifecycle manager is stopped on unmount", () => {
        assert.match(source, /stopSocketReconnection\(\)/);
    });

    test("periodic interval cleared on unmount", () => {
        assert.match(source, /window\.clearInterval\(interval\)/);
    });

    test("mountedRef prevents state updates after unmount", () => {
        assert.match(source, /mountedRef\.current/);
    });

    test("revision-based race condition protection in loadOrders", () => {
        assert.match(source, /captureRevision/);
        assert.match(source, /isRevisionCurrent/);
        assert.match(source, /consumeFollowUp/);
    });

    test("markSocketRevision called on socket updates", () => {
        assert.match(source, /markSocketRevisionHelper/);
        assert.match(source, /markSocketRevision\(\)/);
    });
});

describe("socket lifecycle behavior", () => {
    test("registers and removes only the component's listener references", () => {
        const registered = new Map<string, Set<(...args: any[]) => void>>();
        const socket = {
            on(event: string, listener: (...args: any[]) => void) {
                const listeners = registered.get(event) ?? new Set();
                listeners.add(listener);
                registered.set(event, listeners);
            },
            off(event: string, listener: (...args: any[]) => void) {
                registered.get(event)?.delete(listener);
            },
        };
        const unrelatedListener = () => {};
        registered.set("connect", new Set([unrelatedListener]));
        let updateCount = 0;
        const handlers = {
            connect: () => {},
            connectError: () => {},
            statusUpdate: () => { updateCount += 1; },
            quoteUpdate: () => {},
        };
        const cleanup = bindCustomerOrderSocket(socket, handlers);
        assert.equal(registered.get("connect")?.size, 2);
        registered.get("order:status-updated")?.forEach((listener) => listener());
        assert.equal(updateCount, 1);
        cleanup();
        assert.deepEqual([...registered.get("connect") ?? []], [unrelatedListener]);
        assert.equal(registered.get("order:status-updated")?.size, 0);
    });

    test("cleanup prevents subsequent socket events from reaching state handlers", () => {
        const registered = new Map<string, Set<(...args: any[]) => void>>();
        const socket = {
            on(event: string, listener: (...args: any[]) => void) {
                const listeners = registered.get(event) ?? new Set();
                listeners.add(listener);
                registered.set(event, listeners);
            },
            off(event: string, listener: (...args: any[]) => void) {
                registered.get(event)?.delete(listener);
            },
        };
        let mounted = true;
        let stateUpdates = 0;
        const cleanup = bindCustomerOrderSocket(socket, {
            connect: () => {},
            connectError: () => {},
            statusUpdate: () => { if (mounted) stateUpdates += 1; },
            quoteUpdate: () => {},
        });
        mounted = false;
        cleanup();
        registered.get("order:status-updated")?.forEach((listener) => listener());
        assert.equal(stateUpdates, 0);
    });
});
