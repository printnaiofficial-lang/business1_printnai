import assert from "node:assert/strict";
import { test } from "node:test";
import {
    manageSocketReconnection,
    type ManagedSocket,
    type SocketRetryScheduler,
} from "../src/socketReconnect.ts";
import { joinCustomerOrderRooms } from "../src/orderSynchronization.ts";

class FakeScheduler implements SocketRetryScheduler {
    private nextId = 0;
    private tasks = new Map<number, { callback: () => void; delay: number }>();
    delays: number[] = [];

    setTimeout(callback: () => void, delayMs: number): unknown {
        const id = ++this.nextId;
        this.tasks.set(id, { callback, delay: delayMs });
        this.delays.push(delayMs);
        return id;
    }

    clearTimeout(handle: unknown): void {
        this.tasks.delete(Number(handle));
    }

    fireNext(): void {
        const entry = this.tasks.entries().next().value as [number, { callback: () => void; delay: number }] | undefined;
        if (!entry) throw new Error("No scheduled retry.");
        this.tasks.delete(entry[0]);
        entry[1].callback();
    }

    get pending(): number { return this.tasks.size; }
}

class FakeSocket implements ManagedSocket {
    auth: unknown;
    connected = false;
    connectCalls = 0;
    disconnectCalls = 0;
    connectionTokens: string[] = [];
    listeners = new Map<string, Set<(...args: any[]) => void>>();

    on(event: string, listener: (...args: any[]) => void): void {
        const listeners = this.listeners.get(event) ?? new Set();
        listeners.add(listener);
        this.listeners.set(event, listeners);
    }

    off(event: string, listener: (...args: any[]) => void): void {
        this.listeners.get(event)?.delete(listener);
    }

    connect(): void {
        this.connectCalls += 1;
        const auth = this.auth as (callback: (data: { token: string }) => void) => void;
        auth(({ token }) => this.connectionTokens.push(token));
    }

    disconnect(): void {
        this.disconnectCalls += 1;
        this.connected = false;
    }

    fire(event: string, ...args: any[]): void {
        for (const listener of this.listeners.get(event) ?? []) listener(...args);
    }
}

test("Customer reconnects after a temporary outage with the latest token and bounded backoff", () => {
    const scheduler = new FakeScheduler();
    const socket = new FakeSocket();
    let token = "customer-token-old";
    const stop = manageSocketReconnection(socket, () => token, {
        scheduler,
        baseDelayMs: 100,
        maxDelayMs: 400,
    });

    socket.fire("disconnect", "io server disconnect");
    assert.deepEqual(scheduler.delays, [100]);
    token = "customer-token-current";
    scheduler.fireNext();
    assert.equal(socket.connectCalls, 1);
    assert.deepEqual(socket.connectionTokens, ["customer-token-current"]);

    socket.fire("connect_error", new Error("Socket authorization is temporarily unavailable."));
    assert.deepEqual(scheduler.delays, [100, 200]);
    scheduler.fireNext();
    assert.equal(socket.connectCalls, 2);
    socket.fire("connect");
    assert.equal(scheduler.pending, 0);
    socket.fire("disconnect", "transport close");
    socket.fire("connect_error", new Error("temporary network failure"));
    assert.equal(scheduler.pending, 1, "only one retry timer is active");
    assert.deepEqual(scheduler.delays.slice(-1), [100]);
    stop();
});

test("Customer does not retry a revoked token or reconnect after intentional logout", () => {
    const scheduler = new FakeScheduler();
    const socket = new FakeSocket();
    let logoutCalls = 0;
    const stop = manageSocketReconnection(socket, () => "revoked-customer-token", {
        scheduler,
        onAuthenticationRejected: () => { logoutCalls += 1; },
    });

    socket.fire("connect_error", new Error("Invalid or expired token"));
    assert.equal(scheduler.pending, 0);
    assert.equal(logoutCalls, 1);
    socket.fire("disconnect", "io server disconnect");
    assert.equal(scheduler.pending, 0);

    socket.fire("connect_error", new Error("temporary outage"));
    assert.equal(scheduler.pending, 0, "the rejected token is not retried");
    stop();

    const logoutScheduler = new FakeScheduler();
    const logoutSocket = new FakeSocket();
    const stopAfterLogout = manageSocketReconnection(logoutSocket, () => "customer-token", { scheduler: logoutScheduler });
    logoutSocket.fire("disconnect", "io server disconnect");
    stopAfterLogout();
    assert.equal(logoutScheduler.pending, 0);
    assert.equal(logoutSocket.disconnectCalls, 1);
    assert.equal(logoutSocket.connectCalls, 0);
});

test("Customer retries with capped delay and does not duplicate lifecycle listeners", () => {
    const scheduler = new FakeScheduler();
    const socket = new FakeSocket();
    const stop = manageSocketReconnection(socket, () => "customer-token", {
        scheduler,
        baseDelayMs: 100,
        maxDelayMs: 400,
    });

    assert.equal(socket.listeners.get("disconnect")?.size, 1);
    for (let attempt = 0; attempt < 4; attempt += 1) {
        socket.fire("connect_error", new Error("temporary backend error"));
        scheduler.fireNext();
    }
    assert.deepEqual(scheduler.delays, [100, 200, 400, 400]);
    assert.equal(socket.connectCalls, 4);
    stop();
    assert.equal(socket.listeners.get("disconnect")?.size, 0);
});

test("Customer order rooms are joined once per connection generation", () => {
    const emitted: Array<[string, string]> = [];
    const socket = { emit: (event: string, orderId: string) => { emitted.push([event, orderId]); } };
    const joined = new Set<string>();

    joinCustomerOrderRooms(socket, ["order-1", "order-2"], joined);
    joinCustomerOrderRooms(socket, ["order-1", "order-2"], joined);
    assert.deepEqual(emitted, [["join:order", "order-1"], ["join:order", "order-2"]]);

    joined.clear();
    joinCustomerOrderRooms(socket, ["order-1"], joined);
    assert.deepEqual(emitted.at(-1), ["join:order", "order-1"]);
});
