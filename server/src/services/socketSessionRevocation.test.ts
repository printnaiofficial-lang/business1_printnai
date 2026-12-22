import assert from "node:assert/strict";
import { test } from "node:test";
import {
    createSocketAuthorizationHealth,
    startTokenVersionRevocation,
    type TokenVersionChangeStream,
} from "./socketSessionRevocation.js";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

async function until(predicate: () => boolean): Promise<void> {
    const deadline = Date.now() + 2000;
    while (!predicate()) {
        if (Date.now() >= deadline) throw new Error("Condition did not become true.");
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
}

class ControlledStream implements TokenVersionChangeStream {
    private first = true;
    private pending = deferred<null>();
    private firstRead = deferred<null>();
    closed = false;

    constructor(readyImmediately = true) {
        if (readyImmediately) this.firstRead.resolve(null);
    }

    async tryNext() {
        if (this.first) {
            this.first = false;
            return this.firstRead.promise;
        }
        return this.pending.promise;
    }

    ready(): void {
        this.firstRead.resolve(null);
    }

    interrupt(): void {
        this.pending.reject(new Error("injected change-stream interruption"));
    }

    async close(): Promise<void> {
        if (this.closed) return;
        this.closed = true;
        this.pending.resolve(null);
    }
}

test("change-stream interruption disconnects this instance, blocks handshakes, and recovery never restores stale sockets", async () => {
    const connected = new Set<{ connected: boolean }>();
    let globalDisconnects = 0;
    const io = {
        disconnectSockets() {
            globalDisconnects += 1;
            for (const socket of connected) socket.connected = false;
            connected.clear();
        },
        in() {
            return {
                disconnectSockets() {
                    for (const socket of connected) socket.connected = false;
                    connected.clear();
                },
            };
        },
    };
    const health = createSocketAuthorizationHealth();
    const streams = [new ControlledStream(), new ControlledStream(false)];
    let streamIndex = 0;
    const stop = startTokenVersionRevocation(io, health, {
        createStream: () => streams[streamIndex++]!,
        retryDelayMs: 0,
    });
    const oldSocket = { connected: true };
    connected.add(oldSocket);

    try {
        await until(() => health.isHealthy());
        assert.equal(health.isHealthy(), true);

        streams[0]!.interrupt();
        await until(() => !health.isHealthy());
        assert.equal(oldSocket.connected, false);
        assert.equal(connected.size, 0);
        assert.equal(globalDisconnects, 1);
        assert.equal(health.isHealthy(), false, "handshakes are blocked while the watcher is unhealthy");

        streams[1]!.ready();
        await until(() => health.isHealthy());
        assert.equal(oldSocket.connected, false, "recovery must not revive disconnected sockets");
        assert.equal(health.isHealthy(), true, "new sockets may reconnect after a successful watch read");
        const reconnectedSocket = { connected: true };
        connected.add(reconnectedSocket);
        assert.equal(health.isHealthy(), true);
    } finally {
        await stop();
    }
    assert.equal(health.isHealthy(), false);
});

test("one instance's watcher failure only disconnects that instance's sockets", async () => {
    const makeIo = () => {
        const connected = new Set<{ connected: boolean }>();
        return {
            connected,
            io: {
                disconnectSockets() {
                    for (const socket of connected) socket.connected = false;
                    connected.clear();
                },
                in() {
                    return { disconnectSockets() { connected.clear(); } };
                },
            },
        };
    };
    const first = makeIo();
    const second = makeIo();
    const firstHealth = createSocketAuthorizationHealth();
    const secondHealth = createSocketAuthorizationHealth();
    const firstStream = new ControlledStream();
    const secondStream = new ControlledStream();
    const stopFirst = startTokenVersionRevocation(first.io, firstHealth, {
        createStream: () => firstStream,
        retryDelayMs: 60_000,
    });
    const stopSecond = startTokenVersionRevocation(second.io, secondHealth, {
        createStream: () => secondStream,
        retryDelayMs: 60_000,
    });
    const firstSocket = { connected: true };
    const secondSocket = { connected: true };
    first.connected.add(firstSocket);
    second.connected.add(secondSocket);

    try {
        await Promise.all([until(() => firstHealth.isHealthy()), until(() => secondHealth.isHealthy())]);
        firstStream.interrupt();
        await until(() => !firstHealth.isHealthy());
        assert.equal(firstSocket.connected, false);
        assert.equal(secondSocket.connected, true);
        assert.equal(secondHealth.isHealthy(), true);
    } finally {
        await Promise.all([stopFirst(), stopSecond()]);
    }
});
