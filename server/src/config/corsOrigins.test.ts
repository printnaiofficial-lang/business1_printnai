import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { createConnection } from "node:net";
import test from "node:test";
import cors from "cors";
import express from "express";
import { Server as SocketServer } from "socket.io";
import {
    createExpressCorsOptions,
    createExpressOriginGuard,
    createSocketOriginOptions,
    isAllowedRequestOrigin,
    parseCorsAllowedOrigins,
} from "./corsOrigins.js";

const localOrigin = "http://localhost:5173";
const stagingOrigin = "https://staging.example.test";
const productionOrigin = "https://production.example.test";
const allowedOrigins = [localOrigin, stagingOrigin, productionOrigin];

function listen(server: ReturnType<typeof createServer>): Promise<number> {
    return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            if (!address || typeof address === "string") {
                reject(new Error("Expected an IP socket address"));
                return;
            }
            resolve(address.port);
        });
    });
}

function closeServer(server: ReturnType<typeof createServer>): Promise<void> {
    return new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
    });
}

async function withExpressServer(
    origins: readonly string[],
    run: (baseUrl: string) => Promise<void>
): Promise<void> {
    const app = express();
    app.use(createExpressOriginGuard(origins));
    app.use(cors(createExpressCorsOptions(origins)));
    app.get("/resource", (_req, res) => res.json({ success: true }));

    const server = createServer(app);
    const port = await listen(server);
    try {
        await run(`http://127.0.0.1:${port}`);
    } finally {
        await closeServer(server);
    }
}

async function withSocketServer(
    origins: readonly string[],
    run: (port: number) => Promise<void>
): Promise<void> {
    const server = createServer();
    const io = new SocketServer(server, createSocketOriginOptions(origins));
    const port = await listen(server);
    try {
        await run(port);
    } finally {
        await new Promise<void>((resolve) => io.close(() => resolve()));
    }
}

function websocketHandshakeStatus(
    port: number,
    origin?: string
): Promise<number> {
    return new Promise((resolve, reject) => {
        const socket = createConnection(port, "127.0.0.1");
        let response = "";
        let settled = false;
        const finish = (status: number) => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolve(status);
        };

        socket.setTimeout(3_000, () => {
            socket.destroy(new Error("WebSocket handshake timed out"));
        });
        socket.once("connect", () => {
            const headers = [
                "GET /socket.io/?EIO=4&transport=websocket HTTP/1.1",
                `Host: 127.0.0.1:${port}`,
                "Connection: Upgrade",
                "Upgrade: websocket",
                "Sec-WebSocket-Version: 13",
                `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`,
                ...(origin ? [`Origin: ${origin}`] : []),
                "",
                "",
            ];
            socket.write(headers.join("\r\n"));
        });
        socket.on("data", (chunk) => {
            response += chunk.toString("utf8");
            const firstLine = response.match(/^HTTP\/1\.1 (\d{3})/m);
            if (firstLine) finish(Number(firstLine[1]));
        });
        socket.once("error", (error) => {
            if (settled) return;
            settled = true;
            reject(error);
        });
    });
}

test("origin parsing accepts exact local HTTP and deployed HTTPS origins", () => {
    assert.deepEqual(parseCorsAllowedOrigins(localOrigin, "development"), [
        localOrigin,
    ]);
    assert.deepEqual(
        parseCorsAllowedOrigins(stagingOrigin, "staging"),
        [stagingOrigin]
    );
    assert.deepEqual(parseCorsAllowedOrigins(productionOrigin, "production"), [
        productionOrigin,
    ]);
});

test("origin parsing trims and deduplicates a comma-separated list", () => {
    assert.deepEqual(
        parseCorsAllowedOrigins(`${localOrigin}, ${localOrigin}, ${stagingOrigin}`, "development"),
        [localOrigin, stagingOrigin]
    );
});

test("empty configuration allows no browser origin", () => {
    const origins = parseCorsAllowedOrigins("  , ", "development");
    assert.deepEqual(origins, []);
    assert.equal(isAllowedRequestOrigin(undefined, origins), true);
    assert.equal(isAllowedRequestOrigin(localOrigin, origins), false);
});

test("origin parsing rejects wildcard, non-origin URLs, and invalid protocols", () => {
    for (const value of [
        "*",
        "https://*.example.test",
        "https://example.test/path",
        "ftp://example.test",
        "not-an-origin",
    ]) {
        assert.throws(() => parseCorsAllowedOrigins(value, "development"));
    }
});

test("staging and production reject insecure HTTP origins", () => {
    assert.throws(() => parseCorsAllowedOrigins(localOrigin, "staging"));
    assert.throws(() => parseCorsAllowedOrigins(localOrigin, "production"));
    assert.deepEqual(parseCorsAllowedOrigins(localOrigin, "development"), [
        localOrigin,
    ]);
});

test("Express allows configured origins and omits credential permission", async () => {
    await withExpressServer(allowedOrigins, async (baseUrl) => {
        for (const origin of allowedOrigins) {
            const response = await fetch(`${baseUrl}/resource`, {
                headers: { Origin: origin },
            });
            assert.equal(response.status, 200);
            assert.equal(
                response.headers.get("access-control-allow-origin"),
                origin
            );
            assert.equal(
                response.headers.get("access-control-allow-credentials"),
                null
            );
        }

        const preflight = await fetch(`${baseUrl}/resource`, {
            method: "OPTIONS",
            headers: {
                Origin: productionOrigin,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers":
                    "authorization,content-type,idempotency-key",
            },
        });
        assert.equal(preflight.status, 204);
        assert.equal(
            preflight.headers.get("access-control-allow-origin"),
            productionOrigin
        );
        assert.equal(
            preflight.headers.get("access-control-allow-credentials"),
            null
        );
        assert.match(
            preflight.headers.get("access-control-allow-headers") ?? "",
            /Idempotency-Key/i
        );
    });
});

test("Express rejects unknown and empty-list origins but permits origin-less clients", async () => {
    await withExpressServer(allowedOrigins, async (baseUrl) => {
        const rejected = await fetch(`${baseUrl}/resource`, {
            headers: { Origin: "https://unknown.example.test" },
        });
        assert.equal(rejected.status, 403);
        assert.equal(
            rejected.headers.get("access-control-allow-origin"),
            null
        );

        const originless = await fetch(`${baseUrl}/resource`);
        assert.equal(originless.status, 200);
        assert.equal(
            originless.headers.get("access-control-allow-origin"),
            null
        );
    });

    await withExpressServer([], async (baseUrl) => {
        const rejected = await fetch(`${baseUrl}/resource`, {
            headers: { Origin: localOrigin },
        });
        assert.equal(rejected.status, 403);
    });
});

test("Socket.IO polling handshake shares the allowlist and denies other origins", async () => {
    await withSocketServer(allowedOrigins, async (port) => {
        for (const origin of allowedOrigins) {
            const allowed = await fetch(
                `http://127.0.0.1:${port}/socket.io/?EIO=4&transport=polling&t=phase3`,
                { headers: { Origin: origin } }
            );
            assert.equal(allowed.status, 200);
            assert.equal(
                allowed.headers.get("access-control-allow-origin"),
                origin
            );
            assert.equal(
                allowed.headers.get("access-control-allow-credentials"),
                null
            );
            await allowed.text();
        }

        const rejected = await fetch(
            `http://127.0.0.1:${port}/socket.io/?EIO=4&transport=polling&t=phase3-denied`,
            { headers: { Origin: "https://unknown.example.test" } }
        );
        assert.equal(rejected.status, 403);
        await rejected.text();

        const originless = await fetch(
            `http://127.0.0.1:${port}/socket.io/?EIO=4&transport=polling&t=phase3-originless`
        );
        assert.equal(originless.status, 200);
        assert.equal(
            originless.headers.get("access-control-allow-origin"),
            null
        );
        await originless.text();
    });
});

test("Socket.IO WebSocket handshake rejects unknown Origin values", async () => {
    await withSocketServer(allowedOrigins, async (port) => {
        assert.equal(await websocketHandshakeStatus(port, localOrigin), 101);
        assert.equal(
            await websocketHandshakeStatus(
                port,
                "https://unknown.example.test"
            ),
            400
        );
        assert.equal(await websocketHandshakeStatus(port), 101);
    });
});
