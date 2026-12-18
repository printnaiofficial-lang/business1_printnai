import assert from "node:assert/strict";
import test from "node:test";
import { connectDatabase } from "./database.js";

const LOCAL_MONGODB_URI = "mongodb://127.0.0.1:27017/printnai";
const TEST_MONGODB_URI =
    "mongodb://127.0.0.1:27018/printnai_security_test";

function createMockConnector() {
    const calls: Array<{
        uri: string;
        options?: { autoIndex?: boolean; tls?: boolean };
    }> = [];
    const connect = async (
        uri: string,
        options?: { autoIndex?: boolean; tls?: boolean }
    ): Promise<void> => {
        calls.push({ uri, options });
    };
    return { calls, connect };
}

test("development uses the existing local fallback when MONGODB_URI is missing", async () => {
    const mock = createMockConnector();

    await connectDatabase({
        env: { NODE_ENV: "development" },
        connect: mock.connect
    });

    assert.deepEqual(mock.calls, [{
        uri: LOCAL_MONGODB_URI,
        options: undefined
    }]);
});

test("development uses a supplied MONGODB_URI", async () => {
    const mock = createMockConnector();
    const uri = "mongodb://127.0.0.1:27018/printnai_development";

    await connectDatabase({
        env: { NODE_ENV: "development", MONGODB_URI: uri },
        connect: mock.connect
    });

    assert.deepEqual(mock.calls, [{ uri, options: undefined }]);
});

test("missing NODE_ENV is rejected before connecting", async () => {
    const mock = createMockConnector();

    await assert.rejects(
        connectDatabase({
            env: {},
            connect: mock.connect
        }),
        {
            message:
                "NODE_ENV must be explicitly set to development, staging, or production."
        }
    );

    assert.equal(mock.calls.length, 0);
});

test("empty and whitespace-only NODE_ENV values are rejected", async () => {
    for (const NODE_ENV of ["", " \t\r\n "]) {
        const mock = createMockConnector();

        await assert.rejects(
            connectDatabase({
                env: { NODE_ENV },
                connect: mock.connect
            }),
            {
                message:
                    "NODE_ENV must be explicitly set to development, staging, or production."
            }
        );

        assert.equal(mock.calls.length, 0);
    }
});

test("staging fails before connecting when MONGODB_URI is missing", async () => {
    const mock = createMockConnector();

    await assert.rejects(
        connectDatabase({
            env: { NODE_ENV: "staging" },
            connect: mock.connect
        }),
        { message: "MONGODB_URI is required when NODE_ENV is staging." }
    );

    assert.equal(mock.calls.length, 0);
});

test("production fails before connecting when MONGODB_URI is missing", async () => {
    const mock = createMockConnector();

    await assert.rejects(
        connectDatabase({
            env: { NODE_ENV: "production" },
            connect: mock.connect
        }),
        { message: "MONGODB_URI is required when NODE_ENV is production." }
    );

    assert.equal(mock.calls.length, 0);
});

test("NODE_ENV=stagng is rejected before connecting, even with a URI", async () => {
    const mock = createMockConnector();

    await assert.rejects(
        connectDatabase({
            env: {
                NODE_ENV: "stagng",
                MONGODB_URI: "mongodb://staging.example/printnai_stage"
            },
            connect: mock.connect
        }),
        {
            message: "Unsupported NODE_ENV for database configuration; expected development, staging, or production."
        }
    );

    assert.equal(mock.calls.length, 0);
});

test("an unknown NODE_ENV is rejected before connecting, even with a URI", async () => {
    const mock = createMockConnector();

    await assert.rejects(
        connectDatabase({
            env: {
                NODE_ENV: "unknown",
                MONGODB_URI: "mongodb://staging.example/printnai_stage"
            },
            connect: mock.connect
        }),
        {
            message: "Unsupported NODE_ENV for database configuration; expected development, staging, or production."
        }
    );

    assert.equal(mock.calls.length, 0);
});

test("staging enables TLS for MongoDB connections", async () => {
    const mock = createMockConnector();
    const uri = "mongodb://staging.example/printnai_stage";

    await connectDatabase({
        env: { NODE_ENV: "staging", MONGODB_URI: uri },
        connect: mock.connect
    });

    assert.deepEqual(mock.calls, [{ uri, options: { tls: true } }]);
});

test("production enables TLS for MongoDB connections", async () => {
    const mock = createMockConnector();
    const uri = "mongodb://production.example/printnai";

    await connectDatabase({
        env: { NODE_ENV: "production", MONGODB_URI: uri },
        connect: mock.connect
    });

    assert.deepEqual(mock.calls, [{ uri, options: { tls: true } }]);
});

test("staging rejects TLS=false before connecting without exposing the URI", async () => {
    const mock = createMockConnector();
    const uri = "mongodb://staging.example/printnai_stage?tls=false";

    await assert.rejects(
        connectDatabase({
            env: { NODE_ENV: "staging", MONGODB_URI: uri },
            connect: mock.connect
        }),
        error => {
            assert.equal(
                (error as Error).message,
                "MONGODB_URI must not disable TLS in staging or production."
            );
            assert.equal((error as Error).message.includes(uri), false);
            return true;
        }
    );

    assert.equal(mock.calls.length, 0);
});

test("production rejects ssl=false before connecting", async () => {
    const mock = createMockConnector();

    await assert.rejects(
        connectDatabase({
            env: {
                NODE_ENV: "production",
                MONGODB_URI: "mongodb://production.example/printnai?ssl=false"
            },
            connect: mock.connect
        }),
        {
            message: "MONGODB_URI must not disable TLS in staging or production."
        }
    );

    assert.equal(mock.calls.length, 0);
});

test("TLS option names and boolean values are case-insensitive", async () => {
    const mock = createMockConnector();

    await assert.rejects(
        connectDatabase({
            env: {
                NODE_ENV: "staging",
                MONGODB_URI:
                    "mongodb://staging.example/printnai_stage?TLS=FaLsE"
            },
            connect: mock.connect
        }),
        {
            message: "MONGODB_URI must not disable TLS in staging or production."
        }
    );

    assert.equal(mock.calls.length, 0);
});

test("conflicting TLS and SSL options are rejected before connecting", async () => {
    const mock = createMockConnector();

    await assert.rejects(
        connectDatabase({
            env: {
                NODE_ENV: "production",
                MONGODB_URI:
                    "mongodb://production.example/printnai?tls=true&SSL=FALSE"
            },
            connect: mock.connect
        }),
        {
            message:
                "MongoDB TLS and SSL options must not conflict in staging or production."
        }
    );

    assert.equal(mock.calls.length, 0);
});

test("tls=invalid is rejected before connecting", async () => {
    const mock = createMockConnector();
    const uri = "mongodb://staging.example/printnai_stage?tls=invalid";

    await assert.rejects(
        connectDatabase({
            env: { NODE_ENV: "staging", MONGODB_URI: uri },
            connect: mock.connect
        }),
        error => {
            assert.equal(
                (error as Error).message,
                "MongoDB TLS and SSL options must be true or false in staging or production."
            );
            assert.equal((error as Error).message.includes(uri), false);
            return true;
        }
    );

    assert.equal(mock.calls.length, 0);
});

test("ssl= is rejected before connecting", async () => {
    const mock = createMockConnector();

    await assert.rejects(
        connectDatabase({
            env: {
                NODE_ENV: "production",
                MONGODB_URI: "mongodb://production.example/printnai?ssl="
            },
            connect: mock.connect
        }),
        {
            message:
                "MongoDB TLS and SSL options must be true or false in staging or production."
        }
    );

    assert.equal(mock.calls.length, 0);
});

test("TLS=maybe is rejected case-insensitively", async () => {
    const mock = createMockConnector();

    await assert.rejects(
        connectDatabase({
            env: {
                NODE_ENV: "staging",
                MONGODB_URI:
                    "mongodb://staging.example/printnai_stage?TLS=maybe"
            },
            connect: mock.connect
        }),
        {
            message:
                "MongoDB TLS and SSL options must be true or false in staging or production."
        }
    );

    assert.equal(mock.calls.length, 0);
});

test("tls=true and ssl=true are accepted", async () => {
    const mock = createMockConnector();
    const uri =
        "mongodb://production.example/printnai?tls=true&ssl=true";

    await connectDatabase({
        env: { NODE_ENV: "production", MONGODB_URI: uri },
        connect: mock.connect
    });

    assert.deepEqual(mock.calls, [{ uri, options: { tls: true } }]);
});

test("a valid Atlas SRV URI is accepted with TLS enabled", async () => {
    const mock = createMockConnector();
    const uri = "mongodb+srv://cluster.example/printnai_stage";

    await connectDatabase({
        env: { NODE_ENV: "staging", MONGODB_URI: uri },
        connect: mock.connect
    });

    assert.deepEqual(mock.calls, [{ uri, options: { tls: true } }]);
});

test("security-test mode accepts its exact isolated configuration", async () => {
    const mock = createMockConnector();

    await connectDatabase({
        env: {
            SECURITY_TEST_ENABLED: "true",
            NODE_ENV: "test",
            MONGODB_URI: TEST_MONGODB_URI,
            HOST: "127.0.0.1",
            PORT: "4101"
        },
        connect: mock.connect
    });

    assert.deepEqual(mock.calls, [{
        uri: TEST_MONGODB_URI,
        options: { autoIndex: false }
    }]);
});

test("security-test mode rejects a non-isolated MongoDB URI", async () => {
    const mock = createMockConnector();

    await assert.rejects(
        connectDatabase({
            env: {
                SECURITY_TEST_ENABLED: "true",
                NODE_ENV: "test",
                MONGODB_URI: "mongodb://127.0.0.1:27017/printnai",
                HOST: "127.0.0.1",
                PORT: "4101"
            },
            connect: mock.connect
        }),
        {
            message:
                "Security-test database access requires the exact isolated MongoDB URI."
        }
    );

    assert.equal(mock.calls.length, 0);
});

test("a whitespace-only URI is rejected without connecting or exposing it", async () => {
    const mock = createMockConnector();
    const whitespaceUri = " \t\r\n ";

    await assert.rejects(
        connectDatabase({
            env: { NODE_ENV: "development", MONGODB_URI: whitespaceUri },
            connect: mock.connect
        }),
        error => {
            assert.equal((error as Error).message, "MONGODB_URI must not be blank.");
            assert.equal((error as Error).message.includes(whitespaceUri), false);
            return true;
        }
    );

    assert.equal(mock.calls.length, 0);
});
