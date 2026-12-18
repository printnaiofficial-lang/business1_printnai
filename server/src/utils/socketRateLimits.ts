import {
    clientIpKey,
    FixedWindowRateLimitStore,
    MAX_RATE_LIMIT_KEYS,
} from "./rateLimit.js";

const MINUTE_MS = 60 * 1000;

export class ActiveSocketRegistry {
    private readonly activeByUser = new Map<string, number>();

    constructor(
        private readonly maxSocketsPerUser = 10,
        private readonly maxUsers = MAX_RATE_LIMIT_KEYS
    ) {}

    reserve(userId: string): (() => void) | null {
        if (!userId) {
            return null;
        }

        const activeCount = this.activeByUser.get(userId) ?? 0;
        if (activeCount >= this.maxSocketsPerUser) {
            return null;
        }
        if (
            activeCount === 0 &&
            this.activeByUser.size >= this.maxUsers
        ) {
            return null;
        }

        this.activeByUser.set(userId, activeCount + 1);
        let released = false;

        return () => {
            if (released) {
                return;
            }
            released = true;

            const currentCount = this.activeByUser.get(userId);
            if (currentCount === undefined || currentCount <= 1) {
                this.activeByUser.delete(userId);
            } else {
                this.activeByUser.set(userId, currentCount - 1);
            }
        };
    }
}

interface DisconnectAwareSocket {
    once(event: "disconnect", listener: () => void): unknown;
}

export function reserveSocketConnection(
    registry: ActiveSocketRegistry,
    userId: string,
    socket: DisconnectAwareSocket
): (() => void) | null {
    const release = registry.reserve(userId);
    if (!release) {
        return null;
    }

    try {
        socket.once("disconnect", release);
    } catch (error) {
        release();
        throw error;
    }

    return release;
}

export class SocketAbuseProtection {
    private readonly connectionAttempts: FixedWindowRateLimitStore;
    private readonly joinsBySocket: FixedWindowRateLimitStore;
    private readonly joinsByUser: FixedWindowRateLimitStore;
    readonly activeSockets: ActiveSocketRegistry;

    constructor(
        private readonly now: () => number = Date.now,
        maxKeys = MAX_RATE_LIMIT_KEYS
    ) {
        this.connectionAttempts = new FixedWindowRateLimitStore(
            30,
            MINUTE_MS,
            maxKeys
        );
        this.joinsBySocket = new FixedWindowRateLimitStore(
            60,
            MINUTE_MS,
            maxKeys
        );
        this.joinsByUser = new FixedWindowRateLimitStore(
            120,
            MINUTE_MS,
            maxKeys
        );
        this.activeSockets = new ActiveSocketRegistry(10, maxKeys);
    }

    allowConnection(address: unknown): boolean {
        return this.connectionAttempts.consume(
            clientIpKey(address),
            this.now()
        );
    }

    allowOrderRoomJoin(socketId: string, userId: string): boolean {
        if (!socketId || !userId) {
            return false;
        }

        const currentTime = this.now();
        const socketKey = `socket:${socketId}`;
        const userKey = `user:${userId}`;
        const socketCheck = this.joinsBySocket.check(socketKey, currentTime);
        const userCheck = this.joinsByUser.check(userKey, currentTime);
        if (!socketCheck.allowed || !userCheck.allowed) {
            return false;
        }

        return (
            this.joinsBySocket.consume(socketKey, currentTime) &&
            this.joinsByUser.consume(userKey, currentTime)
        );
    }
}
