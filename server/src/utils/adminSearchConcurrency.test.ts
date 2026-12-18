import assert from "node:assert/strict";
import { test } from "node:test";
import { AdminSearchConcurrencyLimiter } from "./adminSearchConcurrency.js";

test("acquires and releases one permit", () => {
    const limiter = new AdminSearchConcurrencyLimiter();
    const release = limiter.tryAcquire(1);

    assert.equal(typeof release, "function");
    assert.equal(limiter.activePermits, 1);

    release?.();
    assert.equal(limiter.activePermits, 0);
});

test("acquires and releases two permits", () => {
    const limiter = new AdminSearchConcurrencyLimiter();
    const release = limiter.tryAcquire(2);

    assert.equal(typeof release, "function");
    assert.equal(limiter.activePermits, 2);

    release?.();
    assert.equal(limiter.activePermits, 0);
});

test("allows exact capacity and rejects acquisitions beyond it", () => {
    const limiter = new AdminSearchConcurrencyLimiter();
    const first = limiter.tryAcquire(2);
    const second = limiter.tryAcquire(2);

    assert.equal(typeof first, "function");
    assert.equal(typeof second, "function");
    assert.equal(limiter.activePermits, 4);
    assert.equal(limiter.tryAcquire(1), null);

    first?.();
    second?.();
    assert.equal(limiter.activePermits, 0);
});

test("does not queue rejected acquisitions", () => {
    const limiter = new AdminSearchConcurrencyLimiter();
    const release = limiter.tryAcquire(4);

    assert.equal(limiter.tryAcquire(1), null);
    release?.();
    assert.equal(limiter.activePermits, 0);

    const next = limiter.tryAcquire(1);
    assert.equal(typeof next, "function");
    assert.equal(limiter.activePermits, 1);
    next?.();
});

test("makes capacity available after release and releases idempotently", () => {
    const limiter = new AdminSearchConcurrencyLimiter();
    const release = limiter.tryAcquire(3);

    assert.equal(limiter.tryAcquire(2), null);
    release?.();
    release?.();
    assert.equal(limiter.activePermits, 0);

    const next = limiter.tryAcquire(4);
    assert.equal(typeof next, "function");
    assert.equal(limiter.activePermits, 4);
    next?.();
});

test("rejects invalid weights", () => {
    const limiter = new AdminSearchConcurrencyLimiter();

    for (const weight of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 5]) {
        assert.throws(() => limiter.tryAcquire(weight), RangeError);
    }

    assert.equal(limiter.activePermits, 0);
});

test("limiter instances have independent capacity", () => {
    const first = new AdminSearchConcurrencyLimiter();
    const second = new AdminSearchConcurrencyLimiter();
    const release = first.tryAcquire(4);
    const releaseSecond = second.tryAcquire(4);

    assert.equal(first.activePermits, 4);
    assert.equal(typeof releaseSecond, "function");
    assert.equal(second.activePermits, 4);

    release?.();
    assert.equal(first.activePermits, 0);
    assert.equal(second.activePermits, 4);
    releaseSecond?.();
});

test("repeated acquisition and release cycles do not leak permits", () => {
    const limiter = new AdminSearchConcurrencyLimiter();

    for (let cycle = 0; cycle < 100; cycle += 1) {
        const releases = Array.from({ length: 4 }, () =>
            limiter.tryAcquire(1)
        );

        assert.equal(limiter.activePermits, 4);
        assert.equal(limiter.tryAcquire(1), null);

        for (const release of releases) {
            release?.();
        }

        assert.equal(limiter.activePermits, 0);
    }
});
