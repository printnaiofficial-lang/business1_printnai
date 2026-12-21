import assert from "node:assert/strict";
import { test } from "node:test";
import {
    checkSavedSession,
    requireCustomerToken,
} from "../src/api.ts";

test("customer auth response accepts a customer token and rejects Shop-owner credentials", () => {
    assert.equal(
        requireCustomerToken({
            token: "customer-token",
            user: { role: "customer" },
        }),
        "customer-token"
    );
    assert.throws(
        () =>
            requireCustomerToken({
                token: "shop-token",
                user: { role: "shop_owner" },
            }),
        /cannot sign in to Customer Web/
    );
});

test("saved session check sends its bearer token to the current-user endpoint", async () => {
    let requestUrl = "";
    let authorization = "";

    const status = await checkSavedSession(
        "session-token",
        async (input, init) => {
            requestUrl = String(input);
            authorization = new Headers(init?.headers).get("Authorization") ?? "";
            return Response.json({
                success: true,
                user: { role: "customer" },
            });
        }
    );

    assert.match(requestUrl, /\/api\/auth\/me$/);
    assert.equal(authorization, "Bearer session-token");
    assert.equal(status, "valid");
});

test("saved session check invalidates only definitive authentication failures", async () => {
    for (const responseStatus of [401, 404]) {
        const status = await checkSavedSession(
            "session-token",
            async () => new Response(null, { status: responseStatus })
        );
        assert.equal(status, "invalid");
    }

    const wrongRole = await checkSavedSession(
        "session-token",
        async () =>
            Response.json({
                success: true,
                user: { role: "shop_owner" },
            })
    );
    assert.equal(wrongRole, "invalid");
});

test("saved session check preserves the token on server, network, and malformed-response failures", async () => {
    for (const responseStatus of [500, 503]) {
        const status = await checkSavedSession(
            "session-token",
            async () => new Response(null, { status: responseStatus })
        );
        assert.equal(status, "unavailable");
    }

    const unavailableNetwork = await checkSavedSession(
        "session-token",
        async () => {
            throw new TypeError("fetch failed");
        }
    );
    const malformedJson = await checkSavedSession(
        "session-token",
        async () => new Response("not-json", { status: 200 })
    );
    const malformedShape = await checkSavedSession(
        "session-token",
        async () =>
            Response.json({
                success: true,
                user: {},
            })
    );
    const unsuccessfulResponse = await checkSavedSession(
        "session-token",
        async () =>
            Response.json({
                success: false,
                user: { role: "customer" },
            })
    );

    assert.equal(unavailableNetwork, "unavailable");
    assert.equal(malformedJson, "unavailable");
    assert.equal(malformedShape, "unavailable");
    assert.equal(unsuccessfulResponse, "unavailable");
});
