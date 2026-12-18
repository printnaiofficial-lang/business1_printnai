import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import {
    ActiveSocketRegistry,
    reserveSocketConnection,
    SocketAbuseProtection,
} from "./socketRateLimits.js";

test("connection attempts are limited per IP and the window resets", () => {
    let now = 0;
    const protection = new SocketAbuseProtection(() => now);

    for (let attempt = 0; attempt < 30; attempt += 1) {
        assert.equal(protection.allowConnection("192.0.2.1"), true);
    }
    assert.equal(protection.allowConnection("192.0.2.1"), false);
    assert.equal(protection.allowConnection("192.0.2.2"), true);

    now = 60_000;
    assert.equal(protection.allowConnection("192.0.2.1"), true);
});

test("missing and malformed socket addresses share the fallback IP bucket", () => {
    const protection = new SocketAbuseProtection(() => 0);

    for (let attempt = 0; attempt < 30; attempt += 1) {
        assert.equal(protection.allowConnection("malformed-address"), true);
    }
    assert.equal(protection.allowConnection(undefined), false);
});

test("room joins are limited per socket and per authenticated user", () => {
    let now = 0;
    const protection = new SocketAbuseProtection(() => now);

    for (let attempt = 0; attempt < 60; attempt += 1) {
        assert.equal(
            protection.allowOrderRoomJoin("socket-1", "user-1"),
            true
        );
    }
    assert.equal(
        protection.allowOrderRoomJoin("socket-1", "user-1"),
        false
    );

    for (let attempt = 0; attempt < 60; attempt += 1) {
        assert.equal(
            protection.allowOrderRoomJoin("socket-2", "user-1"),
            true
        );
    }
    assert.equal(
        protection.allowOrderRoomJoin("socket-3", "user-1"),
        false
    );
    assert.equal(
        protection.allowOrderRoomJoin("socket-3", "user-2"),
        true
    );

    now = 60_000;
    assert.equal(
        protection.allowOrderRoomJoin("socket-1", "user-1"),
        true
    );
});

test("room-join store capacity fails closed", () => {
    const protection = new SocketAbuseProtection(() => 0, 1);

    assert.equal(protection.allowOrderRoomJoin("socket-1", "user-1"), true);
    assert.equal(protection.allowOrderRoomJoin("socket-2", "user-2"), false);
});

test("active socket reservations enforce the per-user cap and release exactly once", () => {
    const registry = new ActiveSocketRegistry(10, 2);
    const releases: Array<() => void> = [];

    for (let count = 0; count < 10; count += 1) {
        const release = registry.reserve("user-1");
        assert.ok(release);
        releases.push(release);
    }
    assert.equal(registry.reserve("user-1"), null);
    assert.ok(registry.reserve("user-2"));
    assert.equal(registry.reserve("user-3"), null);

    releases[0]();
    releases[0]();
    assert.ok(registry.reserve("user-1"));

    for (const release of releases.slice(1)) {
        release();
    }
});

test("active socket count entries are removed after the last disconnect", () => {
    const registry = new ActiveSocketRegistry(1, 1);
    const release = registry.reserve("user-1");
    assert.ok(release);

    release();
    assert.ok(registry.reserve("user-2"));
});

test("disconnect releases the active socket reservation", () => {
    const registry = new ActiveSocketRegistry(1, 1);
    const socket = new EventEmitter();

    assert.ok(reserveSocketConnection(registry, "user-1", socket));
    assert.equal(registry.reserve("user-1"), null);

    socket.emit("disconnect");
    assert.ok(registry.reserve("user-2"));
});
