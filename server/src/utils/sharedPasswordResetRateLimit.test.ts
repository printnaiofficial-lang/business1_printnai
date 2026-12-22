import assert from "node:assert/strict";
import { test } from "node:test";
import { SharedRateLimit } from "../models/SharedRateLimit.js";
import { createSharedPasswordResetRateLimit } from "./sharedPasswordResetRateLimit.js";

function setMethod(target: object, name: string, value: unknown): () => void {
    const original = Object.getOwnPropertyDescriptor(target, name);
    Object.defineProperty(target, name, { configurable: true, writable: true, value });
    return () => original ? Object.defineProperty(target, name, original) : Reflect.deleteProperty(target, name);
}

async function invoke(middleware: ReturnType<typeof createSharedPasswordResetRateLimit>): Promise<number> {
    let status = 200;
    let responseBody: unknown;
    let complete: (() => void) | undefined;
    const res = {
        status(value: number) { status = value; return this; },
        set() { return this; },
        json(value: unknown) { responseBody = value; complete?.(); return this; },
    };
    await new Promise<void>((resolve) => { complete = resolve; middleware({ body: {}, ip: "192.0.2.1", headers: {} } as never, res as never, () => resolve()); });
    if (status === 200) assert.equal(responseBody, undefined);
    return status;
}

test("separate middleware instances share atomic counters and expire together", async () => {
    const originalNow = Date.now;
    const buckets = new Map<string, { count: number; expiresAt: Date }>();
    const restore = setMethod(SharedRateLimit, "findOneAndUpdate", (filter: { key: string }, update: { $inc: { count: number }; $setOnInsert: { expiresAt: Date } }) => {
        const current = buckets.get(filter.key) ?? { count: 0, expiresAt: update.$setOnInsert.expiresAt };
        current.count += update.$inc.count;
        buckets.set(filter.key, current);
        const result = { count: current.count };
        const query = {
            select() { return query; },
            maxTimeMS() { return query; },
            then(resolve: (value: typeof result) => unknown, reject: (reason: unknown) => unknown) {
                return Promise.resolve(result).then(resolve, reject);
            },
        };
        return query;
    });
    try {
        let now = 1_700_000_000_000;
        Date.now = () => now;
        const rules = [{ limit: 2, windowMs: 60_000, key: () => "same-account" }];
        const instanceA = createSharedPasswordResetRateLimit(rules);
        const instanceB = createSharedPasswordResetRateLimit(rules);
        assert.deepEqual(await Promise.all([invoke(instanceA), invoke(instanceB), invoke(instanceA)]), [200, 200, 429]);
        now += 60_000;
        assert.equal(await invoke(instanceB), 200);
    } finally {
        Date.now = originalNow;
        restore();
    }
});
