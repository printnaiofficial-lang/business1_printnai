import assert from "node:assert/strict";
import { test } from "node:test";
import type { NextFunction, Request, Response } from "express";
import { securityHeaders } from "./securityHeaders.js";

function applyHeaders(path: string): Map<string, string> {
    const headers = new Map<string, string>();
    let nextCalled = false;
    securityHeaders(
        { path } as Request,
        {
            setHeader(name: string, value: string) {
                headers.set(name, value);
                return this;
            },
        } as unknown as Response,
        (() => {
            nextCalled = true;
        }) as NextFunction,
    );
    assert.equal(nextCalled, true);
    return headers;
}

test("security headers protect API responses and disable API caching", () => {
    const headers = applyHeaders("/api/orders");
    assert.equal(headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(headers.get("X-Frame-Options"), "DENY");
    assert.equal(
        headers.get("Referrer-Policy"),
        "strict-origin-when-cross-origin",
    );
    assert.equal(headers.get("Cache-Control"), "no-store");
});

test("security headers do not override public static-asset caching", () => {
    const headers = applyHeaders("/uploads/shops/logo.png");
    assert.equal(headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(headers.get("X-Frame-Options"), "DENY");
    assert.equal(headers.has("Cache-Control"), false);
});
