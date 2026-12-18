import assert from "node:assert/strict";
import test from "node:test";
import {
    normalizePolicy,
    parseMongoUri,
    runVerification,
    validateSeedHosts
} from "./verify-staging-mongo.mjs";

const policyInput = {
    deploymentId: "stage-printnai-01",
    databaseName: "printnai_stage",
    replicaSetName: "printnai-stage-rs",
    replicaSetMembers: ["mongo-a.stage.example:27017"],
    stagingHosts: ["cluster.stage.example", "mongo-a.stage.example"],
    productionHosts: ["mongo.prod.example"],
    approvedMongoPorts: [27017],
    stagingCidrs: ["10.40.0.0/16"],
    productionCidrs: ["10.10.0.0/16"],
    readOnlyUsername: "printnai-readonly",
    authDatabase: "admin"
};

function makePolicy(overrides = {}) {
    return normalizePolicy({ ...policyInput, ...overrides });
}

function makeEnv(uri = "mongodb+srv://printnai-readonly:secret@cluster.stage.example/printnai_stage?authSource=admin") {
    return {
        STAGING_DEPLOYMENT_ID: policyInput.deploymentId,
        STAGING_MONGODB_URI: uri,
        APPROVED_STAGING_POLICY_JSON: JSON.stringify(policyInput)
    };
}

function dnsFor(targetIp = "10.40.2.3") {
    const calls = [];
    return {
        calls,
        async resolveSrv(name) {
            calls.push(["srv", name]);
            return [{
                name: "mongo-a.stage.example.",
                port: 27017,
                priority: 0,
                weight: 0
            }];
        },
        async resolve4(host) {
            calls.push(["a", host]);
            if (host === "cluster.stage.example") {
                const error = new Error("seed A lookup must not be required");
                error.code = "ENODATA";
                throw error;
            }
            return [targetIp];
        },
        async resolve6(host) {
            calls.push(["aaaa", host]);
            const error = new Error("no AAAA record");
            error.code = "ENODATA";
            throw error;
        }
    };
}

function mockClient({
    replicaSetName = policyInput.replicaSetName,
    connectError,
    authenticatedUsers = [{
        user: policyInput.readOnlyUsername,
        db: policyInput.authDatabase
    }],
    authenticatedUserRoles = [{
        role: "read",
        db: policyInput.databaseName
    }],
    members = ["mongo-a.stage.example:27017"],
    collectionNamespace
} = {}) {
    let closed = false;
    let connected = false;
    const client = {
        async connect() {
            if (connectError) throw connectError;
            connected = true;
        },
        async close() {
            closed = true;
        },
        db(name) {
            return {
                async command(command) {
                    if (command.connectionStatus === 1) {
                        return {
                            authInfo: {
                                authenticatedUsers,
                                authenticatedUserRoles
                            }
                        };
                    }
                    if (command.hello === 1) {
                        return {
                            setName: replicaSetName,
                            me: members[0],
                            primary: members[0],
                            hosts: members
                        };
                    }
                    if (command.listCollections === 1) {
                        return {
                            cursor: {
                                ns: collectionNamespace ?? `${name}.$cmd.listCollections`
                            }
                        };
                    }
                    throw new Error("Unexpected mocked command");
                }
            };
        },
        get closed() {
            return closed;
        },
        get connected() {
            return connected;
        }
    };
    return client;
}

test("valid SRV seed needs no A or AAAA record and validates every SRV target", async () => {
    const policy = makePolicy();
    const dns = dnsFor();
    const parsed = parseMongoUri(
        "mongodb+srv://printnai-readonly:secret@cluster.stage.example/printnai_stage?authSource=admin",
        policy
    );

    const hosts = await validateSeedHosts(parsed, policy, dns);

    assert.deepEqual(hosts, ["cluster.stage.example", "mongo-a.stage.example"]);
    assert.equal(dns.calls.some(([, host]) => host === "cluster.stage.example"), false);
    assert.equal(dns.calls.some(([kind]) => kind === "srv"), true);
});

test("rejects an unapproved SRV target", async () => {
    const policy = makePolicy();
    const dns = dnsFor();
    dns.resolveSrv = async () => [{
        name: "unknown.stage.example.",
        port: 27017
    }];

    await assert.rejects(
        validateSeedHosts(
            parseMongoUri(
                "mongodb+srv://printnai-readonly:secret@cluster.stage.example/printnai_stage?authSource=admin",
                policy
            ),
            policy,
            dns
        )
    );
});

test("aborts when DNS validation is incomplete", async () => {
    const policy = makePolicy();
    const dns = dnsFor();
    dns.resolve6 = async () => {
        const error = new Error("DNS timeout");
        error.code = "ETIMEOUT";
        throw error;
    };

    await assert.rejects(
        validateSeedHosts(
            parseMongoUri(
                "mongodb+srv://printnai-readonly:secret@cluster.stage.example/printnai_stage?authSource=admin",
                policy
            ),
            policy,
            dns
        )
    );
});

test("rejects duplicate security-sensitive URI parameters, including case variants", () => {
    const policy = makePolicy();
    const parameters = [
        "authSource",
        "replicaSet",
        "directConnection",
        "loadBalanced",
        "tls",
        "tlsInsecure",
        "tlsAllowInvalidCertificates",
        "tlsAllowInvalidHostnames"
    ];

    for (const parameter of parameters) {
        const uri =
            "mongodb://printnai-readonly:secret@mongo-a.stage.example/printnai_stage" +
            `?${parameter}=false&${parameter.toUpperCase()}=false`;
        assert.throws(() => parseMongoUri(uri, policy), parameter);
    }

    assert.throws(() => parseMongoUri(
        "mongodb://printnai-readonly:secret@mongo-a.stage.example/printnai_stage?authSource=admin&tls=true&ssl=true",
        policy
    ));
    assert.throws(() => parseMongoUri(
        "mongodb://printnai-readonly:secret@mongo-a.stage.example/printnai_stage?authSource=admin&tls=true&TLS=false",
        policy
    ));
});

test("rejects URI options outside the strict allowlist", () => {
    const policy = makePolicy();
    const unapproved = [
        "tlsCAFile=/tmp/ca.pem",
        "tlsCertificateKeyFile=/tmp/client.pem",
        "tlsCertificateKeyFilePassword=secret",
        "authMechanism=SCRAM-SHA-256",
        "authMechanismProperties=CANONICALIZE_HOST_NAME%3Atrue",
        "proxyHost=proxy.example",
        "proxyPort=8080",
        "directConnection=false",
        "loadBalanced=false",
        "retryReads=false"
    ];

    for (const option of unapproved) {
        const uri =
            "mongodb://printnai-readonly:secret@mongo-a.stage.example/printnai_stage" +
            `?authSource=admin&${option}`;
        assert.throws(() => parseMongoUri(uri, policy), option.split("=")[0]);
    }
});

test("rejects a standard seed outside the expected replica-set members", async () => {
    const policy = makePolicy({
        stagingHosts: ["cluster.stage.example", "mongo-a.stage.example", "mongo-b.stage.example"]
    });
    const parsed = parseMongoUri(
        "mongodb://printnai-readonly:secret@mongo-b.stage.example/printnai_stage?authSource=admin",
        policy
    );

    await assert.rejects(validateSeedHosts(parsed, policy, dnsFor()));
});

test("rejects missing and duplicate standard replica-set seeds", async () => {
    const policy = makePolicy({
        replicaSetMembers: [
            "mongo-a.stage.example:27017",
            "mongo-b.stage.example:27017"
        ],
        stagingHosts: [
            "cluster.stage.example",
            "mongo-a.stage.example",
            "mongo-b.stage.example"
        ]
    });

    const missingMember = parseMongoUri(
        "mongodb://printnai-readonly:secret@mongo-a.stage.example/printnai_stage?authSource=admin",
        policy
    );
    await assert.rejects(validateSeedHosts(missingMember, policy, dnsFor()));

    const duplicateMember = parseMongoUri(
        "mongodb://printnai-readonly:secret@mongo-a.stage.example,mongo-a.stage.example/printnai_stage?authSource=admin",
        policy
    );
    await assert.rejects(validateSeedHosts(duplicateMember, policy, dnsFor()));
});

test("rejects an SRV target outside the expected replica-set members", async () => {
    const policy = makePolicy({
        stagingHosts: ["cluster.stage.example", "mongo-a.stage.example", "mongo-b.stage.example"]
    });
    const dns = dnsFor();
    dns.resolveSrv = async () => [{
        name: "mongo-b.stage.example.",
        port: 27017
    }];
    const parsed = parseMongoUri(
        "mongodb+srv://printnai-readonly:secret@cluster.stage.example/printnai_stage?authSource=admin",
        policy
    );

    await assert.rejects(validateSeedHosts(parsed, policy, dns));
});

test("rejects an expected hostname paired with the wrong replica-set port", async () => {
    const policy = makePolicy({ approvedMongoPorts: [27017, 27018] });
    const parsed = parseMongoUri(
        "mongodb://printnai-readonly:secret@mongo-a.stage.example:27018/printnai_stage?authSource=admin",
        policy
    );

    await assert.rejects(validateSeedHosts(parsed, policy, dnsFor()));
});

test("rejects a standard seed using a port outside the approved port list", async () => {
    const policy = makePolicy();
    const dns = dnsFor();
    const parsed = parseMongoUri(
        "mongodb://printnai-readonly:secret@mongo-a.stage.example:27018/printnai_stage?authSource=admin",
        policy
    );

    await assert.rejects(validateSeedHosts(parsed, policy, dns));
});

test("rejects an SRV target using a port outside the approved port list", async () => {
    const policy = makePolicy();
    const dns = dnsFor();
    dns.resolveSrv = async () => [{
        name: "mongo-a.stage.example.",
        port: 27018
    }];

    await assert.rejects(
        validateSeedHosts(
            parseMongoUri(
                "mongodb+srv://printnai-readonly:secret@cluster.stage.example/printnai_stage?authSource=admin",
                policy
            ),
            policy,
            dns
        )
    );
});

test("rejects a DNS result in a production IP range", async () => {
    const policy = makePolicy();
    const dns = dnsFor("10.10.1.7");

    await assert.rejects(
        validateSeedHosts(
            parseMongoUri(
                "mongodb+srv://printnai-readonly:secret@cluster.stage.example/printnai_stage?authSource=admin",
                policy
            ),
            policy,
            dns
        )
    );
});

test("incorrect confirmation prevents all client construction", async () => {
    const dns = dnsFor();
    let clientConstructions = 0;

    await assert.rejects(runVerification({
        env: makeEnv(),
        dns,
        confirm: async () => "no",
        clientFactory: () => {
            clientConstructions++;
            return mockClient();
        },
        write: () => {}
    }));

    assert.equal(clientConstructions, 0);
});

test("replica-set mismatch fails and closes the client", async () => {
    const dns = dnsFor();
    const client = mockClient({ replicaSetName: "wrong-rs" });

    await assert.rejects(runVerification({
        env: makeEnv(),
        dns,
        confirm: async expected => expected,
        clientFactory: () => client,
        write: () => {}
    }));

    assert.equal(client.connected, true);
    assert.equal(client.closed, true);
});

test("additional authenticated users are rejected and the client is closed", async () => {
    const client = mockClient({
        authenticatedUsers: [
            { user: policyInput.readOnlyUsername, db: policyInput.authDatabase },
            { user: "other-user", db: policyInput.authDatabase }
        ]
    });

    await assert.rejects(runVerification({
        env: makeEnv(),
        dns: dnsFor(),
        confirm: async expected => expected,
        clientFactory: () => client,
        write: () => {}
    }));

    assert.equal(client.closed, true);
});

test("incorrect username or authentication database is rejected and the client is closed", async () => {
    for (const authenticatedUser of [
        { user: "unexpected-user", db: policyInput.authDatabase },
        { user: policyInput.readOnlyUsername, db: "unexpected-auth-db" }
    ]) {
        const client = mockClient({ authenticatedUsers: [authenticatedUser] });

        await assert.rejects(runVerification({
            env: makeEnv(),
            dns: dnsFor(),
            confirm: async expected => expected,
            clientFactory: () => client,
            write: () => {}
        }));

        assert.equal(client.closed, true);
    }
});

test("additional authenticated roles are rejected and the client is closed", async () => {
    const client = mockClient({
        authenticatedUserRoles: [
            { role: "read", db: policyInput.databaseName },
            { role: "readWrite", db: policyInput.databaseName }
        ]
    });

    await assert.rejects(runVerification({
        env: makeEnv(),
        dns: dnsFor(),
        confirm: async expected => expected,
        clientFactory: () => client,
        write: () => {}
    }));

    assert.equal(client.closed, true);
});

test("an incorrect authenticated role is rejected and the client is closed", async () => {
    const client = mockClient({
        authenticatedUserRoles: [{
            role: "readWrite",
            db: policyInput.databaseName
        }]
    });

    await assert.rejects(runVerification({
        env: makeEnv(),
        dns: dnsFor(),
        confirm: async expected => expected,
        clientFactory: () => client,
        write: () => {}
    }));

    assert.equal(client.closed, true);
});

test("database identity failure closes the client", async () => {
    const client = mockClient({ collectionNamespace: "wrong-db.$cmd.listCollections" });

    await assert.rejects(runVerification({
        env: makeEnv(),
        dns: dnsFor(),
        confirm: async expected => expected,
        clientFactory: () => client,
        write: () => {}
    }));

    assert.equal(client.closed, true);
});

test("successful verification closes the client", async () => {
    const dns = dnsFor();
    const client = mockClient();
    const output = [];

    await runVerification({
        env: makeEnv(),
        dns,
        confirm: async expected => expected,
        clientFactory: () => client,
        write: message => output.push(message)
    });

    assert.equal(client.closed, true);
    assert.match(output.join(""), /identity verified/);
});

test("connection failures still close the constructed client", async () => {
    const dns = dnsFor();
    const client = mockClient({ connectError: new Error("driver error") });

    await assert.rejects(runVerification({
        env: makeEnv(),
        dns,
        confirm: async expected => expected,
        clientFactory: () => client,
        write: () => {}
    }));

    assert.equal(client.closed, true);
});
