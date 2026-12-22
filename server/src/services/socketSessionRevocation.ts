import { User } from "../models/User.js";

type SocketServer = {
    disconnectSockets(close: boolean): void;
    in(room: string): {
        disconnectSockets(close: boolean): void;
    };
};

export type TokenVersionChange = {
    documentKey?: { _id?: { toString(): string } };
    updateDescription?: { updatedFields?: Record<string, unknown> };
};

export type TokenVersionChangeStream = {
    tryNext(): Promise<TokenVersionChange | null>;
    close(): Promise<void>;
};

export type SocketAuthorizationHealth = {
    isHealthy(): boolean;
    setHealthy(healthy: boolean): void;
};

export function createSocketAuthorizationHealth(initiallyHealthy = false): SocketAuthorizationHealth {
    let healthy = initiallyHealthy;
    return {
        isHealthy: () => healthy,
        setHealthy: (next) => { healthy = next; },
    };
}

export function socketUserRoom(userId: string): string {
    return `user:${userId}`;
}

export function disconnectUserSockets(io: SocketServer, userId: string): void {
    io.in(socketUserRoom(userId)).disconnectSockets(true);
}

export function startTokenVersionRevocation(
    io: SocketServer,
    health: SocketAuthorizationHealth = createSocketAuthorizationHealth(),
    options: {
        createStream?: () => TokenVersionChangeStream;
        retryDelayMs?: number;
    } = {}
): () => Promise<void> {
    let stopping = false;
    let activeStream: TokenVersionChangeStream | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryResolve: (() => void) | undefined;
    const retryDelayMs = options.retryDelayMs ?? 1000;
    const createStream = options.createStream ?? (() => User.collection.watch([
        {
            $match: {
                operationType: "update",
                "updateDescription.updatedFields.tokenVersion": { $exists: true },
            },
        },
    ], { fullDocument: "updateLookup" }) as unknown as TokenVersionChangeStream);

    const markUnhealthy = () => {
        const wasHealthy = health.isHealthy();
        health.setHealthy(false);
        if (wasHealthy) io.disconnectSockets(true);
    };

    const run = async (): Promise<void> => {
        while (!stopping) {
            try {
                const stream = createStream();
                activeStream = stream;
                while (!stopping) {
                    const change = await stream.tryNext();
                    if (stopping) break;
                    // A successful cursor read confirms this instance has a live watch.
                    health.setHealthy(true);
                    const userId = change?.documentKey?._id?.toString();
                    if (userId && change?.updateDescription?.updatedFields?.tokenVersion !== undefined) {
                        disconnectUserSockets(io, userId);
                    }
                }
            } catch {
                if (stopping) break;
                markUnhealthy();
                console.error("Socket session revocation stream interrupted; protected sockets disconnected while retrying.");
                await new Promise<void>((resolve) => {
                    retryResolve = resolve;
                    retryTimer = setTimeout(resolve, retryDelayMs);
                });
                retryTimer = undefined;
                retryResolve = undefined;
            } finally {
                const stream = activeStream;
                activeStream = undefined;
                if (stream) await stream.close().catch(() => undefined);
            }
        }
    };

    markUnhealthy();
    void run().catch(() => {
        markUnhealthy();
        console.error("Socket session revocation worker stopped; protected sockets remain disabled.");
    });
    return async () => {
        stopping = true;
        markUnhealthy();
        if (retryTimer) clearTimeout(retryTimer);
        retryResolve?.();
        retryResolve = undefined;
        if (activeStream) await activeStream.close();
    };
}
