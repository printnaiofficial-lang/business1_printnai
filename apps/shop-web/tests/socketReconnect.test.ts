import assert from "node:assert/strict";
import { test } from "node:test";
import {
    bindShopRealtimeSocket,
    manageSocketReconnection,
    type ManagedSocket,
    type SocketRetryScheduler,
} from "../src/socketReconnect.ts";

class FakeScheduler implements SocketRetryScheduler {
    private nextId = 0;
    private tasks = new Map<number, () => void>();
    delays: number[] = [];

    setTimeout(callback: () => void, delayMs: number): unknown {
        const id = ++this.nextId;
        this.tasks.set(id, callback);
        this.delays.push(delayMs);
        return id;
    }

    clearTimeout(handle: unknown): void { this.tasks.delete(Number(handle)); }

    fireNext(): void {
        const entry = this.tasks.entries().next().value as [number, () => void] | undefined;
        if (!entry) throw new Error("No scheduled retry.");
        this.tasks.delete(entry[0]);
        entry[1]();
    }

    get pending(): number { return this.tasks.size; }
}

class FakeSocket implements ManagedSocket {
    auth: unknown;
    connectCalls = 0;
    disconnectCalls = 0;
    connectionTokens: string[] = [];
    listeners = new Map<string, Set<(...args: any[]) => void>>();
    emitted: Array<[string, ...unknown[]]> = [];

    on(event: string, listener: (...args: any[]) => void): void {
        const listeners = this.listeners.get(event) ?? new Set();
        listeners.add(listener);
        this.listeners.set(event, listeners);
    }

    off(event: string, listener: (...args: any[]) => void): void { this.listeners.get(event)?.delete(listener); }

    emit(event: string, ...args: unknown[]): void { this.emitted.push([event, ...args]); }

    connect(): void {
        this.connectCalls += 1;
        const auth = this.auth as (callback: (data: { token: string }) => void) => void;
        auth(({ token }) => this.connectionTokens.push(token));
    }

    disconnect(): void { this.disconnectCalls += 1; }

    fire(event: string, ...args: any[]): void {
        for (const listener of this.listeners.get(event) ?? []) listener(...args);
    }
}

test("Shop reconnects after a temporary outage using the current token", () => {
    const scheduler = new FakeScheduler();
    const socket = new FakeSocket();
    let token = "shop-token-before-outage";
    const stop = manageSocketReconnection(socket, () => token, {
        scheduler,
        baseDelayMs: 100,
        maxDelayMs: 400,
    });

    socket.fire("disconnect", "io server disconnect");
    token = "shop-token-current";
    scheduler.fireNext();
    assert.equal(socket.connectCalls, 1);
    assert.deepEqual(socket.connectionTokens, ["shop-token-current"]);
    socket.fire("connect_error", new Error("Socket authorization is temporarily unavailable."));
    assert.deepEqual(scheduler.delays, [100, 200]);
    scheduler.fireNext();
    socket.fire("connect");
    assert.equal(scheduler.pending, 0);
    stop();
});

test("Shop stops retrying a revoked token and intentionally logged-out sockets stay closed", () => {
    const scheduler = new FakeScheduler();
    const socket = new FakeSocket();
    let logoutCalls = 0;
    const stop = manageSocketReconnection(socket, () => "revoked-shop-token", {
        scheduler,
        onAuthenticationRejected: () => { logoutCalls += 1; },
    });

    socket.fire("connect_error", new Error("Invalid or expired token"));
    assert.equal(logoutCalls, 1);
    assert.equal(scheduler.pending, 0);
    socket.fire("disconnect", "io server disconnect");
    assert.equal(scheduler.pending, 0);
    stop();

    const logoutScheduler = new FakeScheduler();
    const logoutSocket = new FakeSocket();
    const cleanup = manageSocketReconnection(logoutSocket, () => "shop-token", { scheduler: logoutScheduler });
    logoutSocket.fire("disconnect", "io server disconnect");
    cleanup();
    assert.equal(logoutScheduler.pending, 0);
    assert.equal(logoutSocket.connectCalls, 0);
    assert.equal(logoutSocket.disconnectCalls, 1);
});

test("Shop retries temporary errors with capped backoff and keeps one lifecycle listener", () => {
    const scheduler = new FakeScheduler();
    const socket = new FakeSocket();
    const stop = manageSocketReconnection(socket, () => "shop-token", {
        scheduler,
        baseDelayMs: 100,
        maxDelayMs: 400,
    });

    assert.equal(socket.listeners.get("disconnect")?.size, 1);
    for (let attempt = 0; attempt < 4; attempt += 1) {
        socket.fire("connect_error", new Error("temporary server failure"));
        scheduler.fireNext();
    }
    assert.deepEqual(scheduler.delays, [100, 200, 400, 400]);
    assert.equal(socket.connectCalls, 4);
    stop();
    assert.equal(socket.listeners.get("disconnect")?.size, 0);
});

test("Shop binds one room join per successful connection and removes event listeners on cleanup", () => {
    const socket = new FakeSocket();
    let refreshes = 0;
    const cleanup = bindShopRealtimeSocket(socket, () => { refreshes += 1; });

    socket.fire("connect");
    socket.fire("connect");
    socket.fire("order:status-updated");
    socket.fire("order:payment-claim-submitted");
    assert.equal(socket.emitted.filter(([event]) => event === "join:shop").length, 2);
    assert.equal(refreshes, 2);
    assert.equal(socket.listeners.get("connect")?.size, 1);

    cleanup();
    socket.fire("order:status-updated");
    assert.equal(refreshes, 2);
    assert.equal(socket.listeners.get("connect")?.size, 0);
});
