#!/usr/bin/env node
// Network egress must be restricted to approved staging hosts and IP ranges,
// including every replica-set member. This script is an additional check, not
// a replacement for the staging firewall policy.

import { BlockList, isIP } from "node:net";
import { resolve4, resolve6, resolveSrv } from "node:dns/promises";
import { createInterface } from "node:readline/promises";
import { stdin, stdout, stderr } from "node:process";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const URI_OPTION_ALLOWLIST = new Set([
    "authsource",
    "replicaset",
    "tls",
    "ssl"
]);

const defaultDns = { resolve4, resolve6, resolveSrv };

function fail() {
    throw new Error("Staging verification failed.");
}

function normalizeHost(host) {
    if (typeof host !== "string" || !host || /[\s/%?#]/.test(host)) fail();
    const normalized = host.toLowerCase().replace(/\.$/, "");
    if (!isIP(normalized) && !/^[a-z0-9.-]+$/.test(normalized)) fail();
    return normalized;
}

function isLocalHost(host) {
    return host === "localhost" ||
        host.endsWith(".localhost") ||
        host.endsWith(".local");
}

function parseCidrList(values) {
    if (!Array.isArray(values) || values.length === 0) fail();

    const list = new BlockList();
    for (const value of values) {
        if (typeof value !== "string") fail();
        const slash = value.lastIndexOf("/");
        if (slash < 1) fail();

        const address = value.slice(0, slash);
        const prefix = Number(value.slice(slash + 1));
        const family = isIP(address);
        const maxPrefix = family === 4 ? 32 : family === 6 ? 128 : -1;
        if (
            maxPrefix < 0 ||
            !Number.isInteger(prefix) ||
            prefix < 0 ||
            prefix > maxPrefix
        ) fail();

        list.addSubnet(address, prefix, family === 4 ? "ipv4" : "ipv6");
    }
    return list;
}

function isLocalAddress(address) {
    const family = isIP(address);
    if (family === 4) {
        const octets = address.split(".").map(Number);
        return octets[0] === 0 ||
            octets[0] === 127 ||
            (octets[0] === 169 && octets[1] === 254);
    }

    const normalized = address.toLowerCase();
    if (
        normalized === "::" ||
        normalized === "::1" ||
        normalized.startsWith("::ffff:")
    ) return true;

    const firstHextet = Number.parseInt(normalized.split(":")[0] || "0", 16);
    return firstHextet >= 0xfe80 && firstHextet <= 0xfebf;
}

function parseEndpoint(value) {
    let host;
    let port;

    if (value.startsWith("[")) {
        const close = value.indexOf("]");
        if (close < 0) fail();
        host = value.slice(1, close);
        const suffix = value.slice(close + 1);
        if (suffix && !/^:\d+$/.test(suffix)) fail();
        if (suffix) port = Number(suffix.slice(1));
        if (isIP(host) !== 6) fail();
    } else {
        const firstColon = value.indexOf(":");
        const lastColon = value.lastIndexOf(":");
        if (firstColon !== lastColon) fail();
        if (lastColon >= 0) {
            host = value.slice(0, lastColon);
            const portText = value.slice(lastColon + 1);
            if (!/^\d+$/.test(portText)) fail();
            port = Number(portText);
        } else {
            host = value;
        }
    }

    host = normalizeHost(host);
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) fail();
    return { host, port };
}

function splitSeeds(authority) {
    const seeds = [];
    let start = 0;
    let bracketDepth = 0;

    for (let index = 0; index < authority.length; index++) {
        if (authority[index] === "[") bracketDepth++;
        if (authority[index] === "]") bracketDepth--;
        if (bracketDepth < 0) fail();

        if (authority[index] === "," && bracketDepth === 0) {
            seeds.push(authority.slice(start, index));
            start = index + 1;
        }
    }

    if (bracketDepth !== 0) fail();
    seeds.push(authority.slice(start));
    if (seeds.some(seed => !seed)) fail();
    return seeds;
}

export function parseMongoUri(uri, policy) {
    const match = /^(mongodb(?:\+srv)?:\/\/)([^/?#]*)(.*)$/i.exec(uri);
    if (!match || uri.includes("#")) fail();

    const srv = match[1].toLowerCase().startsWith("mongodb+srv://");
    const authority = match[2];
    const tail = match[3];
    const at = authority.lastIndexOf("@");
    if (at < 1) fail();

    const userInfo = authority.slice(0, at);
    const colon = userInfo.indexOf(":");
    if (colon < 1) fail();

    let username;
    try {
        username = decodeURIComponent(userInfo.slice(0, colon));
    } catch {
        fail();
    }
    if (username !== policy.readOnlyUsername) fail();

    const rawSeeds = splitSeeds(authority.slice(at + 1));
    if (srv && rawSeeds.length !== 1) fail();

    const seeds = rawSeeds.map(parseEndpoint);
    if (srv && seeds[0].port !== undefined) fail();

    const path = tail.split("?")[0];
    const encodedDatabase = path.startsWith("/") ? path.slice(1) : "";
    if (!encodedDatabase || encodedDatabase.includes("/")) fail();

    let databaseName;
    try {
        databaseName = decodeURIComponent(encodedDatabase);
    } catch {
        fail();
    }
    if (databaseName !== policy.databaseName) fail();

    const query = tail.includes("?")
        ? new URLSearchParams(tail.slice(tail.indexOf("?") + 1))
        : new URLSearchParams();
    const valuesByName = new Map();
    for (const [key, value] of query.entries()) {
        const normalizedKey = key.toLowerCase();
        const values = valuesByName.get(normalizedKey) ?? [];
        values.push(value);
        valuesByName.set(normalizedKey, values);
    }
    for (const values of valuesByName.values()) {
        if (values.length > 1) fail();
    }
    if ([...valuesByName.keys()].some(name => !URI_OPTION_ALLOWLIST.has(name))) fail();
    if (valuesByName.has("tls") && valuesByName.has("ssl")) fail();

    const option = name => valuesByName.get(name.toLowerCase())?.[0];
    const authDatabase = option("authSource");
    if (authDatabase === undefined) fail();
    if (authDatabase !== policy.authDatabase) fail();

    const replicaSet = option("replicaSet");
    if (replicaSet !== undefined && replicaSet !== policy.replicaSetName) fail();

    const tlsOptions = [option("tls"), option("ssl")].filter(value => value !== undefined);
    if (tlsOptions.some(value => value.toLowerCase() !== "true")) fail();

    return { srv, seeds };
}

export function normalizePolicy(value) {
    if (!value || typeof value !== "object") fail();
    const requiredString = key => {
        if (typeof value[key] !== "string" || !value[key]) fail();
        return value[key];
    };
    const hostSet = key => {
        if (!Array.isArray(value[key]) || value[key].length === 0) fail();
        return new Set(value[key].map(normalizeHost));
    };

    if (
        !Array.isArray(value.approvedMongoPorts) ||
        value.approvedMongoPorts.length === 0 ||
        value.approvedMongoPorts.some(port =>
            !Number.isInteger(port) || port < 1 || port > 65535
        ) ||
        new Set(value.approvedMongoPorts).size !== value.approvedMongoPorts.length
    ) fail();

    const policy = {
        deploymentId: requiredString("deploymentId"),
        databaseName: requiredString("databaseName"),
        replicaSetName: requiredString("replicaSetName"),
        readOnlyUsername: requiredString("readOnlyUsername"),
        authDatabase: requiredString("authDatabase"),
        stagingHosts: hostSet("stagingHosts"),
        productionHosts: hostSet("productionHosts"),
        approvedMongoPorts: new Set(value.approvedMongoPorts),
        stagingCidrs: parseCidrList(value.stagingCidrs),
        productionCidrs: parseCidrList(value.productionCidrs)
    };

    if (
        !Array.isArray(value.replicaSetMembers) ||
        value.replicaSetMembers.length === 0
    ) fail();

    const members = value.replicaSetMembers.map(member => {
        const endpoint = parseEndpoint(member);
        if (endpoint.port === undefined) fail();
        if (!policy.approvedMongoPorts.has(endpoint.port)) fail();
        return `${endpoint.host}:${endpoint.port}`;
    });
    policy.replicaSetMembers = new Set(members);
    if (policy.replicaSetMembers.size !== members.length) fail();

    for (const host of policy.stagingHosts) {
        if (isLocalHost(host) || policy.productionHosts.has(host)) fail();
    }
    return policy;
}

function assertAllowedHost(host, policy) {
    if (
        isLocalHost(host) ||
        policy.productionHosts.has(host) ||
        !policy.stagingHosts.has(host)
    ) fail();
}

function assertAllowedPort(port, policy) {
    if (!Number.isInteger(port) || !policy.approvedMongoPorts.has(port)) fail();
}

function endpointKey(endpoint) {
    return `${endpoint.host}:${endpoint.port}`;
}

function assertExactReplicaMembers(endpoints, policy) {
    const actualMembers = endpoints.map(endpoint => {
        assertAllowedPort(endpoint.port, policy);
        const key = endpointKey(endpoint);
        if (!policy.replicaSetMembers.has(key)) fail();
        return key;
    });
    const uniqueMembers = new Set(actualMembers);
    if (
        uniqueMembers.size !== actualMembers.length ||
        uniqueMembers.size !== policy.replicaSetMembers.size ||
        [...policy.replicaSetMembers].some(member => !uniqueMembers.has(member))
    ) fail();
}

async function validateAddress(address, policy) {
    const family = isIP(address);
    if (!family || isLocalAddress(address)) fail();
    const type = family === 4 ? "ipv4" : "ipv6";
    if (
        policy.productionCidrs.check(address, type) ||
        !policy.stagingCidrs.check(address, type)
    ) fail();
}

async function validateHost(host, policy, dns) {
    host = normalizeHost(host);
    assertAllowedHost(host, policy);

    if (isIP(host)) {
        await validateAddress(host, policy);
        return;
    }

    const answers = await Promise.all([
        dns.resolve4(host).then(addresses => ({ addresses, absent: false }))
            .catch(error => {
                if (error?.code === "ENODATA") return { addresses: [], absent: true };
                fail();
            }),
        dns.resolve6(host).then(addresses => ({ addresses, absent: false }))
            .catch(error => {
                if (error?.code === "ENODATA") return { addresses: [], absent: true };
                fail();
            })
    ]);

    const addresses = answers.flatMap(answer => answer.addresses);
    if (addresses.length === 0) fail();
    for (const address of addresses) await validateAddress(address, policy);
}

export async function validateSeedHosts(parsedUri, policy, dns = defaultDns) {
    const verifiedHosts = new Set();

    if (parsedUri.srv) {
        const seedHost = parsedUri.seeds[0].host;
        assertAllowedHost(seedHost, policy);
        verifiedHosts.add(seedHost);

        let targets;
        try {
            targets = await dns.resolveSrv(`_mongodb._tcp.${seedHost}`);
        } catch {
            fail();
        }
        if (!Array.isArray(targets) || targets.length === 0) fail();

        const targetEndpoints = [];
        for (const target of targets) {
            if (
                !target ||
                typeof target.name !== "string" ||
                !Number.isInteger(target.port)
            ) fail();

            const endpoint = parseEndpoint(`${target.name}:${target.port}`);
            assertAllowedHost(endpoint.host, policy);
            targetEndpoints.push(endpoint);

            await validateHost(endpoint.host, policy, dns);
            verifiedHosts.add(endpoint.host);
        }
        assertExactReplicaMembers(targetEndpoints, policy);
        return [...verifiedHosts].sort();
    }

    const seedEndpoints = parsedUri.seeds.map(seed => ({
        host: seed.host,
        port: seed.port ?? 27017
    }));
    assertExactReplicaMembers(seedEndpoints, policy);

    for (const seed of seedEndpoints) {
        await validateHost(seed.host, policy, dns);
        verifiedHosts.add(seed.host);
    }
    return [...verifiedHosts].sort();
}

async function verifyConnectedClient(client, policy, dns = defaultDns) {
    const admin = client.db("admin");
    const status = await admin.command({
        connectionStatus: 1,
        showPrivileges: false
    });
    const authInfo = status.authInfo;
    const users = authInfo?.authenticatedUsers ?? [];
    const roles = authInfo?.authenticatedUserRoles ?? [];

    if (
        users.length !== 1 ||
        users[0].user !== policy.readOnlyUsername ||
        users[0].db !== policy.authDatabase
    ) fail();
    if (
        roles.length !== 1 ||
        roles[0].role !== "read" ||
        roles[0].db !== policy.databaseName
    ) fail();

    const hello = await admin.command({ hello: 1 });
    if (hello.setName !== policy.replicaSetName) fail();

    const memberValues = [
        ...(hello.hosts ?? []),
        ...(hello.passives ?? []),
        ...(hello.arbiters ?? [])
    ];
    if (memberValues.length === 0 || !hello.me || !hello.primary) fail();

    const members = [];
    for (const value of memberValues) {
        const endpoint = parseEndpoint(value);
        if (endpoint.port === undefined) fail();
        assertAllowedPort(endpoint.port, policy);
        await validateHost(endpoint.host, policy, dns);
        members.push(`${endpoint.host}:${endpoint.port}`);
    }

    const actualMembers = new Set(members);
    if (
        actualMembers.size !== members.length ||
        actualMembers.size !== policy.replicaSetMembers.size ||
        [...policy.replicaSetMembers].some(member => !actualMembers.has(member))
    ) fail();

    for (const value of [hello.me, hello.primary]) {
        const endpoint = parseEndpoint(value);
        if (endpoint.port === undefined) fail();
        assertAllowedPort(endpoint.port, policy);
        await validateHost(endpoint.host, policy, dns);
        if (!actualMembers.has(`${endpoint.host}:${endpoint.port}`)) fail();
    }

    const targetDb = client.db(policy.databaseName);
    const response = await targetDb.command({
        listCollections: 1,
        nameOnly: true,
        maxTimeMS: 5_000
    });
    if (response.cursor?.ns !== `${policy.databaseName}.$cmd.listCollections`) fail();
}

export async function runVerification({
    env = process.env,
    dns = defaultDns,
    clientFactory = async (uri, options) => {
        const { MongoClient } = await import("mongodb");
        return new MongoClient(uri, options);
    },
    confirm,
    write = message => stdout.write(message)
}) {
    let client;
    let failure;

    try {
        const rawPolicy = env.APPROVED_STAGING_POLICY_JSON;
        const uri = env.STAGING_MONGODB_URI;
        const deploymentId = env.STAGING_DEPLOYMENT_ID;
        if (!rawPolicy || !uri || !deploymentId) fail();

        let policyValue;
        try {
            policyValue = JSON.parse(rawPolicy);
        } catch {
            fail();
        }
        const policy = normalizePolicy(policyValue);
        if (deploymentId !== policy.deploymentId) fail();

        const parsedUri = parseMongoUri(uri, policy);
        for (const member of policy.replicaSetMembers) {
            const endpoint = parseEndpoint(member);
            assertAllowedPort(endpoint.port, policy);
            await validateHost(endpoint.host, policy, dns);
        }
        const hosts = await validateSeedHosts(parsedUri, policy, dns);

        write(
            `Target: ${deploymentId}; database: ${policy.databaseName}; ` +
            `replica set: ${policy.replicaSetName}; hosts: ${hosts.join(", ")}\n`
        );

        const expected = `CONNECT READ-ONLY ${deploymentId} ${policy.databaseName}`;
        const answer = await confirm(expected);
        if (answer !== expected) fail();

        client = await clientFactory(uri, {
            dbName: policy.databaseName,
            replicaSet: policy.replicaSetName,
            tls: true,
            tlsAllowInvalidCertificates: false,
            tlsAllowInvalidHostnames: false,
            maxPoolSize: 1,
            maxConnecting: 1,
            retryReads: false,
            retryWrites: false,
            connectTimeoutMS: 5_000,
            serverSelectionTimeoutMS: 5_000,
            socketTimeoutMS: 10_000
        });

        await client.connect();
        await verifyConnectedClient(client, policy, dns);
        write("Staging database and replica-set identity verified.\n");
    } catch {
        failure = new Error("Staging verification failed; sensitive details suppressed.");
    } finally {
        if (client) {
            try {
                await client.close();
            } catch {
                failure ??= new Error("Staging verification failed; sensitive details suppressed.");
            }
        }
    }

    if (failure) throw failure;
}

async function main() {
    const prompt = createInterface({ input: stdin, output: stdout });
    try {
        await runVerification({
            confirm: expected => prompt.question(`Type ${expected}: `)
        });
    } finally {
        prompt.close();
    }
}

if (
    process.argv[1] &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
    main().catch(() => {
        stderr.write("Verification failed; sensitive connection details suppressed.\n");
        process.exitCode = 1;
    });
}
