import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";

const originalSecret = process.env.JWT_SECRET;
process.env.JWT_SECRET = randomBytes(32).toString("base64url");

const {
    authorizeCustomerOrderRoom,
    emitToAuthorizedOrderRoom,
    emitToAuthorizedShopRoom,
    joinRoomIfNotMember,
    joinCustomerOrderRoom,
} = await import("./socketAuthorization.js");

after(() => {
    if (originalSecret === undefined) {
        delete process.env.JWT_SECRET;
    } else {
        process.env.JWT_SECRET = originalSecret;
    }
});

type TestUser = { userId: string; role: string } | null;

function createRoomSocket(token: string) {
    const emissions: Array<{ event: string; payload: Record<string, unknown> }> = [];
    const leftRooms: string[] = [];
    let disconnected = false;

    return {
        socket: {
            handshake: { auth: { token } },
            emit(event: string, payload: Record<string, unknown>) {
                emissions.push({ event, payload });
            },
            leave(room: string) {
                leftRooms.push(room);
            },
            disconnect() {
                disconnected = true;
            },
        },
        emissions,
        leftRooms,
        isDisconnected: () => disconnected,
    };
}

function createRoomServer(
    sockets: Array<ReturnType<typeof createRoomSocket> | ReturnType<typeof createRoomSocket>["socket"]>
) {
    const requestedRooms: string[] = [];

    return {
        io: {
            in(room: string) {
                requestedRooms.push(room);
                return {
                    async fetchSockets() {
                        return sockets
                            .filter((candidate) => !("isDisconnected" in candidate && candidate.isDisconnected()))
                            .map((candidate) => "socket" in candidate ? candidate.socket : candidate);
                    },
                };
            },
        },
        requestedRooms,
    };
}

test("shop-room delivery revalidates current owner role and shop ownership", async () => {
    const currentOwner = createRoomSocket("current-owner-token");
    const staleOwner = createRoomSocket("stale-owner-token");
    const wrongRole = createRoomSocket("customer-token");
    const { io, requestedRooms } = createRoomServer([currentOwner, staleOwner, wrongRole]);
    const payload = { orderId: "order-1", status: "confirmed" };

    await emitToAuthorizedShopRoom(
        io,
        "shop-1",
        "order:status-updated",
        payload,
        async (token): Promise<TestUser> => {
            if (token === "current-owner-token") return { userId: "owner-1", role: "shop_owner" };
            if (token === "stale-owner-token") return null;
            return { userId: "customer-1", role: "customer" };
        },
        async (shopId, userId) => shopId === "shop-1" && userId === "owner-1"
    );

    assert.deepEqual(requestedRooms, ["shop:shop-1"]);
    assert.deepEqual(currentOwner.emissions, [{ event: "order:status-updated", payload }]);
    assert.deepEqual(staleOwner.emissions, []);
    assert.deepEqual(wrongRole.emissions, []);
    assert.equal(staleOwner.isDisconnected(), true);
    assert.equal(wrongRole.isDisconnected(), true);
});

test("shop-room delivery emits nothing to a socket disconnected during watcher outage", async () => {
    const staleOwner = createRoomSocket("owner-token");
    staleOwner.socket.disconnect();
    const { io } = createRoomServer([staleOwner]);

    await emitToAuthorizedShopRoom(
        io,
        "shop-1",
        "order:payment-claim-submitted",
        { orderId: "order-1" },
        async () => ({ userId: "owner-1", role: "shop_owner" }),
        async () => true
    );

    assert.deepEqual(staleOwner.emissions, []);
});

test("customer is authorized to join their own order room", async () => {
    const lookupFilters: Array<{ orderId: string; userId: string }> = [];
    const joinedRooms: string[] = [];
    const authorization = await joinCustomerOrderRoom(
        "customer-token",
        "order-1",
        async (roomName) => {
            joinedRooms.push(roomName);
        },
        async () => ({ userId: "customer-1", role: "customer" }),
        async (orderId, userId) => {
            lookupFilters.push({ orderId, userId });
            return orderId === "order-1" && userId === "customer-1"
                ? { orderId }
                : null;
        }
    );

    assert.deepEqual(authorization, {
        authorized: true,
        userId: "customer-1",
        roomName: "order:order-1",
    });
    assert.deepEqual(lookupFilters, [
        { orderId: "order-1", userId: "customer-1" },
    ]);
    assert.deepEqual(joinedRooms, ["order:order-1"]);
});

test("repeated authorized room joins revalidate access without joining twice", async () => {
    const rooms = new Set<string>();
    let orderLookups = 0;
    let joinCalls = 0;

    const joinRoom = (roomName: string) =>
        joinRoomIfNotMember(
            roomName,
            (candidateRoom) => rooms.has(candidateRoom),
            async (candidateRoom) => {
                joinCalls += 1;
                rooms.add(candidateRoom);
            }
        );
    const authorizeAndJoin = () =>
        joinCustomerOrderRoom(
            "customer-token",
            "order-1",
            joinRoom,
            async () => ({ userId: "customer-1", role: "customer" }),
            async (orderId, userId) => {
                orderLookups += 1;
                return orderId === "order-1" && userId === "customer-1"
                    ? { orderId }
                    : null;
            }
        );

    assert.equal((await authorizeAndJoin()).authorized, true);
    assert.equal((await authorizeAndJoin()).authorized, true);
    assert.equal(orderLookups, 2);
    assert.equal(joinCalls, 1);
    assert.deepEqual([...rooms], ["order:order-1"]);
});

test("customer cannot join another customer's order room", async () => {
    const authorization = await authorizeCustomerOrderRoom(
        "customer-token",
        "order-2",
        async () => ({ userId: "customer-1", role: "customer" }),
        async (orderId, userId) =>
            orderId === "order-2" && userId === "customer-2"
                ? { orderId }
                : null
    );

    assert.deepEqual(authorization, {
        authorized: false,
        reason: "order",
    });
});

test("shop owners cannot join customer order rooms", async () => {
    let orderLookupCalled = false;
    const authorization = await authorizeCustomerOrderRoom(
        "shop-owner-token",
        "order-1",
        async () => ({ userId: "shop-owner-1", role: "shop_owner" }),
        async () => {
            orderLookupCalled = true;
            return { orderId: "order-1" };
        }
    );

    assert.deepEqual(authorization, {
        authorized: false,
        reason: "role",
    });
    assert.equal(orderLookupCalled, false);
});

test("inactive users cannot join protected order rooms", async () => {
    let orderLookupCalled = false;
    const authorization = await authorizeCustomerOrderRoom(
        "inactive-customer-token",
        "order-1",
        async () => null,
        async () => {
            orderLookupCalled = true;
            return { orderId: "order-1" };
        }
    );

    assert.deepEqual(authorization, {
        authorized: false,
        reason: "authentication",
    });
    assert.equal(orderLookupCalled, false);
});

test("order events reach only active customers currently authorized for that order", async () => {
    const owner = createRoomSocket("owner-token");
    const otherCustomer = createRoomSocket("other-customer-token");
    const inactiveCustomer = createRoomSocket("inactive-customer-token");
    const { io, requestedRooms } = createRoomServer([
        owner.socket,
        otherCustomer.socket,
        inactiveCustomer.socket,
    ]);
    const eventPayload = {
        orderId: "order-1",
        orderNumber: "PN-1001",
        status: "confirmed",
        paymentStatus: "verified",
        finalPrice: 125,
    };

    await emitToAuthorizedOrderRoom(
        io,
        "order-1",
        "order:status-updated",
        eventPayload,
        async (token): Promise<TestUser> => {
            if (token === "owner-token") {
                return { userId: "customer-1", role: "customer" };
            }
            if (token === "other-customer-token") {
                return { userId: "customer-2", role: "customer" };
            }
            return null;
        },
        async () => ({ customerId: "customer-1" })
    );

    assert.deepEqual(requestedRooms, ["order:order-1"]);
    assert.deepEqual(owner.emissions, [
        { event: "order:status-updated", payload: eventPayload },
    ]);
    assert.deepEqual(otherCustomer.emissions, []);
    assert.deepEqual(inactiveCustomer.emissions, []);
    assert.deepEqual(otherCustomer.leftRooms, ["order:order-1"]);
    assert.deepEqual(inactiveCustomer.leftRooms, ["order:order-1"]);
    assert.equal(otherCustomer.isDisconnected(), true);
    assert.equal(inactiveCustomer.isDisconnected(), true);
});

test("order lookup failure prevents delivery to every room recipient", async () => {
    const recipient = createRoomSocket("customer-token");
    const { io } = createRoomServer([recipient.socket]);

    await assert.rejects(
        emitToAuthorizedOrderRoom(
            io,
            "order-1",
            "order:status-updated",
            { orderId: "order-1", status: "confirmed" },
            async () => ({ userId: "customer-1", role: "customer" }),
            async () => {
                throw new Error("offline order lookup failure");
            }
        ),
        /offline order lookup failure/
    );

    assert.deepEqual(recipient.emissions, []);
});

test("a token resolver failure removes only that recipient and does not block authorized recipients", async () => {
    const firstAuthorized = createRoomSocket("first-authorized-token");
    const failingRecipient = createRoomSocket("failing-token");
    const secondAuthorized = createRoomSocket("second-authorized-token");
    const { io } = createRoomServer([
        firstAuthorized.socket,
        failingRecipient.socket,
        secondAuthorized.socket,
    ]);
    const originalConsoleError = console.error;
    console.error = () => {};

    try {
        await emitToAuthorizedOrderRoom(
            io,
            "order-1",
            "order:quote-updated",
            { orderId: "order-1", finalPrice: 125 },
            async (token) => {
                if (token === "failing-token") {
                    throw new Error("offline token lookup failure");
                }
                return { userId: "customer-1", role: "customer" };
            },
            async () => ({ customerId: "customer-1" })
        );
    } finally {
        console.error = originalConsoleError;
    }

    const expectedEvent = {
        event: "order:quote-updated",
        payload: { orderId: "order-1", finalPrice: 125 },
    };
    assert.deepEqual(firstAuthorized.emissions, [expectedEvent]);
    assert.deepEqual(secondAuthorized.emissions, [expectedEvent]);
    assert.deepEqual(failingRecipient.emissions, []);
    assert.deepEqual(failingRecipient.leftRooms, ["order:order-1"]);
    assert.equal(failingRecipient.isDisconnected(), true);
});
