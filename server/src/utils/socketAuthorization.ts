import { resolveAuthenticatedToken } from "../middleware/auth.js";
import { Order } from "../models/Order.js";
import { Shop } from "../models/Shop.js";

interface SocketIdentity {
    userId: string;
    role: string;
}

interface RoomSocket {
    handshake: {
        auth?: {
            token?: unknown;
        };
    };
    emit(eventName: string, payload: Record<string, unknown>): unknown;
    leave(room: string): Promise<void> | void;
    disconnect(close?: boolean): void;
}

interface SocketRoomServer {
    in(room: string): {
        fetchSockets(): Promise<RoomSocket[]>;
    };
}

interface ShopRoomSocketServer {
    in(room: string): {
        fetchSockets(): Promise<RoomSocket[]>;
    };
}

type TokenResolver = (token: string) => Promise<SocketIdentity | null>;
type OwnedOrderLookup = (
    orderId: string,
    userId: string
) => Promise<{ orderId: string } | null>;
type CustomerLookup = (
    orderId: string
) => Promise<{ customerId: string } | null>;
type RoomJoiner = (roomName: string) => Promise<void> | void;

export async function joinRoomIfNotMember(
    roomName: string,
    isMember: (roomName: string) => boolean,
    joinRoom: RoomJoiner
): Promise<void> {
    if (!isMember(roomName)) {
        await joinRoom(roomName);
    }
}

async function findOrderOwnedByCustomer(
    orderId: string,
    userId: string
): Promise<{ orderId: string } | null> {
    const order = await Order.findOne({
        _id: orderId,
        customer_id: userId,
    }).select("_id");

    return order ? { orderId: order._id.toString() } : null;
}

async function findCurrentOrderCustomer(
    orderId: string
): Promise<{ customerId: string } | null> {
    const order = await Order.findById(orderId).select("customer_id");

    return order
        ? { customerId: order.customer_id.toString() }
        : null;
}

async function isCurrentShopOwner(shopId: string, userId: string): Promise<boolean> {
    return Boolean(await Shop.findOne({ _id: shopId, owner_id: userId }).select("_id").maxTimeMS(5000));
}

export async function emitToAuthorizedShopRoom(
    io: ShopRoomSocketServer,
    shopId: string,
    eventName: string,
    payload: Record<string, unknown>,
    resolveToken: TokenResolver = resolveAuthenticatedToken,
    ownsShop: (shopId: string, userId: string) => Promise<boolean> = isCurrentShopOwner
): Promise<void> {
    const roomName = `shop:${shopId}`;
    const sockets = await io.in(roomName).fetchSockets();
    for (const socket of sockets) {
        try {
            const token = socket.handshake.auth?.token;
            const user = typeof token === "string" ? await resolveToken(token) : null;
            if (!user || user.role !== "shop_owner" || !(await ownsShop(shopId, user.userId))) {
                await socket.leave(roomName);
                socket.disconnect(true);
                continue;
            }
            socket.emit(eventName, payload);
        } catch (error) {
            console.error("Shop room authorization error:", error);
            await socket.leave(roomName);
            socket.disconnect(true);
        }
    }
}

export async function authorizeCustomerOrderRoom(
    token: unknown,
    orderId: string,
    resolveToken: TokenResolver = resolveAuthenticatedToken,
    findOwnedOrder: OwnedOrderLookup = findOrderOwnedByCustomer
): Promise<
    | { authorized: true; userId: string; roomName: string }
    | { authorized: false; reason: "authentication" | "role" | "order" }
> {
    if (typeof token !== "string" || !token) {
        return { authorized: false, reason: "authentication" };
    }

    const user = await resolveToken(token);
    if (!user) {
        return { authorized: false, reason: "authentication" };
    }
    if (user.role !== "customer") {
        return { authorized: false, reason: "role" };
    }

    const order = await findOwnedOrder(orderId, user.userId);
    if (!order) {
        return { authorized: false, reason: "order" };
    }

    return {
        authorized: true,
        userId: user.userId,
        roomName: `order:${order.orderId}`,
    };
}

export async function joinCustomerOrderRoom(
    token: unknown,
    orderId: string,
    joinRoom: RoomJoiner,
    resolveToken: TokenResolver = resolveAuthenticatedToken,
    findOwnedOrder: OwnedOrderLookup = findOrderOwnedByCustomer
) {
    const authorization = await authorizeCustomerOrderRoom(
        token,
        orderId,
        resolveToken,
        findOwnedOrder
    );

    if (authorization.authorized) {
        await joinRoom(authorization.roomName);
    }

    return authorization;
}

export async function emitToAuthorizedOrderRoom(
    io: SocketRoomServer,
    orderId: string,
    eventName: string,
    payload: Record<string, unknown>,
    resolveToken: TokenResolver = resolveAuthenticatedToken,
    findCustomer: CustomerLookup = findCurrentOrderCustomer
): Promise<void> {
    const roomName = `order:${orderId}`;
    const sockets = await io.in(roomName).fetchSockets();
    if (sockets.length === 0) {
        return;
    }

    const order = await findCustomer(orderId);
    if (!order) {
        for (const socket of sockets) {
            await socket.leave(roomName);
            socket.disconnect(true);
        }
        return;
    }

    for (const socket of sockets) {
        try {
            const token = socket.handshake.auth?.token;
            const user =
                typeof token === "string"
                    ? await resolveToken(token)
                    : null;

            if (
                !user ||
                user.role !== "customer" ||
                user.userId !== order.customerId
            ) {
                await socket.leave(roomName);
                socket.disconnect(true);
                continue;
            }

            socket.emit(eventName, payload);
        } catch (error) {
            console.error("Order room authorization error:", error);
            await socket.leave(roomName);
            socket.disconnect(true);
        }
    }
}
