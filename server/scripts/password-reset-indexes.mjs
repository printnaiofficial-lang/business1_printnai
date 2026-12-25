import mongoose from "mongoose";
import { isIP } from "node:net";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import {
    PASSWORD_RESET_INDEX_REQUIREMENTS,
    indexDefinitionMismatches,
    indexKeysMatch,
} from "../src/services/indexDefinitions.mjs";

export { PASSWORD_RESET_INDEX_REQUIREMENTS, indexDefinitionMismatches };

const LOCAL_SECURITY_TEST_URI = "mongodb://127.0.0.1:27018/printnai_security_test";
const APPROVED_MONGODB_PORT = 27017;
const PRODUCTION_CONFIRMATION = "APPLY_PASSWORD_RESET_INDEXES_TO_PRODUCTION";
const STAGING_CONFIRMATION = "APPLY_PASSWORD_RESET_INDEXES_TO_STAGING";
const SAFE_ERROR_NAMES = new Set([
    "Error",
    "TypeError",
    "RangeError",
    "ReferenceError",
    "SyntaxError",
    "URIError",
    "PasswordResetIndexCommandError",
    "MongoParseError",
    "MongoServerSelectionError",
    "MongoServerError",
    "MongoNetworkError",
    "MongoNetworkTimeoutError",
    "MongoTopologyClosedError",
    "MongoNotConnectedError",
    "MongoOperationTimeoutError",
    "MongooseError",
    "MongooseServerSelectionError",
]);

class PasswordResetIndexCommandError extends Error {
    constructor(message) {
        super(message);
        this.name = "PasswordResetIndexCommandError";
    }
}

function commandError(message) {
    return new PasswordResetIndexCommandError(message);
}

function parseMongoTarget(uri) {
    if (typeof uri !== "string" || !uri || uri !== uri.trim()) return null;
    const match = /^(?<scheme>mongodb(?:\+srv)?):\/\/(?<authority>[^/?#]+)\/(?<database>[^/?#]+)(?:[?#].*)?$/i.exec(uri);
    if (!match?.groups?.authority || !match.groups.database) return null;
    const authority = match.groups.authority;
    const atSigns = authority.match(/@/g) ?? [];
    if (atSigns.length > 1) return null;
    const atIndex = authority.lastIndexOf("@");
    if (atIndex === 0) return null;
    const hostList = atIndex === -1 ? authority : authority.slice(atIndex + 1);
    const scheme = match.groups.scheme.toLowerCase();
    const entries = hostList.split(",");
    if (!hostList || entries.some((entry) => !entry) || (scheme === "mongodb+srv" && entries.length !== 1)) {
        return null;
    }

    const hosts = [];
    for (const entry of entries) {
        const parsed = parseMongoHostEntry(entry, scheme === "mongodb+srv");
        if (!parsed) return null;
        hosts.push(parsed.hostname);
    }

    let database;
    try {
        database = decodeURIComponent(match.groups.database);
    } catch {
        return null;
    }
    if (!database || /[\\/\0]/.test(database)) return null;
    return { hosts, database };
}

function normalizeMongoHostname(value) {
    if (typeof value !== "string" || !value || /[%\s/@\\?#]/.test(value)) return null;
    if (isIP(value) === 6) {
        try {
            const hostname = new URL(`http://[${value}]`).hostname.toLowerCase();
            return hostname.startsWith("[") && hostname.endsWith("]")
                ? hostname.slice(1, -1)
                : null;
        } catch {
            return null;
        }
    }
    if (value.includes(":")) return null;
    let hostname;
    try {
        hostname = new URL(`http://${value}`).hostname.toLowerCase();
    } catch {
        return null;
    }

    if (hostname.startsWith("[") && hostname.endsWith("]")) {
        const address = hostname.slice(1, -1);
        return isIP(address) === 6 ? address : null;
    }

    if (hostname.endsWith(".")) hostname = hostname.slice(0, -1);
    if (!hostname || hostname.length > 253) return null;
    if (isIP(hostname) === 4) return hostname;
    if (hostname.includes(":")) return null;

    const labels = hostname.split(".");
    if (labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
        return null;
    }
    return hostname;
}

function parseMongoHostEntry(entry, isSrv) {
    let rawHost;
    let portText;
    if (entry.startsWith("[")) {
        const closeBracket = entry.indexOf("]");
        if (closeBracket < 0) return null;
        rawHost = entry.slice(1, closeBracket);
        const remainder = entry.slice(closeBracket + 1);
        if (remainder) {
            if (!remainder.startsWith(":")) return null;
            portText = remainder.slice(1);
        }
        if (isIP(rawHost) !== 6) return null;
    } else {
        if (entry.includes("[") || entry.includes("]")) return null;
        const firstColon = entry.indexOf(":");
        if (firstColon !== -1) {
            if (firstColon !== entry.lastIndexOf(":")) return null;
            rawHost = entry.slice(0, firstColon);
            portText = entry.slice(firstColon + 1);
        } else {
            rawHost = entry;
        }
    }

    if (!rawHost) return null;
    const hostname = normalizeMongoHostname(rawHost);
    if (!hostname) return null;
    if (isSrv && (portText !== undefined || isIP(hostname) !== 0)) return null;
    if (portText !== undefined) {
        if (!/^[1-9]\d{0,4}$/.test(portText)) return null;
        const port = Number(portText);
        if (port < 1 || port > 65535 || port !== APPROVED_MONGODB_PORT) return null;
    }
    return { hostname };
}

function configuredHosts(value) {
    const entries = (value ?? "").split(",").map((host) => host.trim()).filter(Boolean);
    const hosts = new Set();
    for (const entry of entries) {
        const hostname = normalizeMongoHostname(entry);
        if (!hostname) {
            throw commandError("Configured MongoDB host allowlist contains a malformed hostname.");
        }
        hosts.add(hostname);
    }
    return hosts;
}

function targetHostsMatch(targetHosts, configured) {
    return targetHosts.length > 0 && targetHosts.every((host) => configured.has(host));
}

function targetedIndexFromMode(mode) {
    if (typeof mode !== "string" || !mode.startsWith("--apply-one=")) return null;
    const requestedName = mode.slice("--apply-one=".length);
    for (const requirement of PASSWORD_RESET_INDEX_REQUIREMENTS) {
        const expected = requirement.indexes.find((index) =>
            `${requirement.collectionName}.${index.name}` === requestedName
        );
        if (expected) return { collectionName: requirement.collectionName, expected };
    }
    throw commandError("Targeted index name must exactly match a required collection.index definition.");
}

export function validatePasswordResetIndexApplyTarget(uri, env = process.env) {
    if (uri === LOCAL_SECURITY_TEST_URI) {
        if (env.SECURITY_TEST_ENABLED !== "true" || env.NODE_ENV !== "test") {
            throw commandError("The local security-test database requires explicit security-test mode.");
        }
        return { environment: "test", database: "printnai_security_test" };
    }

    const target = parseMongoTarget(uri);
    if (!target) throw commandError("The database target is ambiguous; index application was refused.");

    const productionHosts = configuredHosts(env.PASSWORD_RESET_INDEX_PRODUCTION_HOSTS);
    const stagingHosts = configuredHosts(env.PASSWORD_RESET_INDEX_STAGING_HOSTS);
    const isProductionHost = targetHostsMatch(target.hosts, productionHosts);
    const isStagingHost = targetHostsMatch(target.hosts, stagingHosts);
    if (isProductionHost === isStagingHost) {
        throw commandError("The database target is unclassified or has conflicting environment host configuration; index application was refused.");
    }

    const environment = isProductionHost ? "production" : "staging";
    if (env.NODE_ENV !== environment) {
        throw commandError(`The configured NODE_ENV does not match the allowlisted ${environment} database target.`);
    }

    const expectedConfirmation = isProductionHost ? PRODUCTION_CONFIRMATION : STAGING_CONFIRMATION;
    if (env.CONFIRM_PASSWORD_RESET_INDEX_MIGRATION !== expectedConfirmation) {
        throw commandError(`Index application requires explicit ${environment} confirmation.`);
    }
    if (env.CONFIRM_PASSWORD_RESET_INDEX_DATABASE !== target.database) {
        throw commandError("The confirmed database name does not match the selected target.");
    }

    return { environment, database: target.database };
}

function isLoopbackHost(host) {
    if (host === "localhost" || host.endsWith(".localhost") ||
        host === "localhost.localdomain" || host === "local" || host === "db" ||
        host === "database" || host === "host.docker.internal" ||
        host === "host.containers.internal" || host === "mongo" || host === "mongodb" ||
        host.endsWith(".local")) {
        return true;
    }

    if (isIP(host) === 4) {
        const octets = host.split(".").map(Number);
        return octets[0] === 0 || octets[0] === 127;
    }
    if (isIP(host) !== 6) return false;

    const halves = host.split("::");
    const left = halves[0] ? halves[0].split(":") : [];
    const right = halves.length > 1 && halves[1] ? halves[1].split(":") : [];
    const words = [
        ...left.map((word) => parseInt(word, 16)),
        ...Array(Math.max(0, 8 - left.length - right.length)).fill(0),
        ...right.map((word) => parseInt(word, 16)),
    ];
    if (words.length !== 8 || words.some((word) => !Number.isInteger(word))) return false;
    const ipv6Unspecified = words.every((word) => word === 0);
    const ipv6Loopback = words.slice(0, 7).every((word) => word === 0) && words[7] === 1;
    const ipv4Mapped = words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff;
    const mappedIpv4Loopback = ipv4Mapped && (words[6] >> 8) === 127;
    const mappedIpv4Unspecified = ipv4Mapped && words[6] === 0 && words[7] === 0;
    const ipv4Compatible = words.slice(0, 6).every((word) => word === 0);
    const compatibleIpv4Loopback = ipv4Compatible && (words[6] >> 8) === 127;
    return ipv6Unspecified || ipv6Loopback || mappedIpv4Loopback || mappedIpv4Unspecified || compatibleIpv4Loopback;
}

export function validatePasswordResetIndexVerifyTarget(uri, env = process.env) {
    if (env.NODE_ENV !== "production") {
        throw commandError("Verification requires NODE_ENV=production.");
    }

    const target = parseMongoTarget(uri);
    if (!target) {
        throw commandError("The verification database target is malformed or ambiguous.");
    }
    if (target.hosts.some(isLoopbackHost)) {
        throw commandError("Verification refuses local MongoDB targets.");
    }

    const productionHosts = configuredHosts(env.PASSWORD_RESET_INDEX_PRODUCTION_HOSTS);
    const stagingHosts = configuredHosts(env.PASSWORD_RESET_INDEX_STAGING_HOSTS);
    if (productionHosts.size === 0) {
        throw commandError("The production MongoDB host allowlist is required for verification.");
    }
    if (!targetHostsMatch(target.hosts, productionHosts) ||
        targetHostsMatch(target.hosts, stagingHosts)) {
        throw commandError("The verification target is not exclusively allowlisted for production.");
    }
    if (!env.CONFIRM_PASSWORD_RESET_INDEX_DATABASE ||
        env.CONFIRM_PASSWORD_RESET_INDEX_DATABASE !== target.database) {
        throw commandError("The confirmed database name does not match the verification target.");
    }

    return { environment: "production", database: target.database };
}

export async function runPasswordResetIndexMigration(db, mode, log = console.log) {
    const targetedIndex = targetedIndexFromMode(mode);
    if (mode !== "--verify" && mode !== "--apply" && !targetedIndex) {
        throw commandError("Mode must be --verify, --apply, or --apply-one=<exact-index-name>.");
    }

    const states = await Promise.all(PASSWORD_RESET_INDEX_REQUIREMENTS.map(async ({ collectionName, indexes }) => {
        const collection = db.collection(collectionName);
        const exists = await db.listCollections({ name: collectionName }, { nameOnly: true }).hasNext();
        const physical = exists ? await collection.listIndexes().toArray() : [];
        return { collection, collectionName, indexes, physical };
    }));

    const duplicateGroups = [];
    for (const state of states) {
        for (const expected of state.indexes) {
            if (!expected.unique) continue;
            const groupKey = Object.fromEntries(Object.keys(expected.key).map((field) => [field, `$${field}`]));
            const duplicate = await state.collection.aggregate([
                { $group: { _id: groupKey, count: { $sum: 1 } } },
                { $match: { count: { $gt: 1 } } },
                { $limit: 1 },
            ]).hasNext();
            if (duplicate) duplicateGroups.push(`${state.collectionName}.${expected.name}`);
        }
    }
    if (duplicateGroups.length) {
        throw commandError(`Duplicate records prevent required unique indexes: ${duplicateGroups.join(", ")}`);
    }

    const conflicts = [];
    const missing = [];
    for (const state of states) {
        for (const expected of state.indexes) {
            const sameName = state.physical.find((index) => index.name === expected.name);
            const sameKey = state.physical.filter((index) => indexKeysMatch(index.key, expected.key));
            const equivalent = state.physical.find((index) => indexDefinitionMismatches(index, expected).length === 0);

            if (sameName && !equivalent) {
                const details = indexDefinitionMismatches(sameName, expected).join("; ");
                conflicts.push(`${state.collectionName}.${expected.name}: ${details}`);
            }
            for (const index of sameKey) {
                const mismatches = indexDefinitionMismatches(index, expected);
                if (mismatches.length) conflicts.push(`${state.collectionName}.${index.name}: ${mismatches.join("; ")}`);
            }
            if (!equivalent && !sameName && sameKey.length === 0) {
                missing.push({ state, expected });
            } else if (!equivalent && sameKey.length > 0 && !sameName) {
                for (const index of sameKey) {
                    conflicts.push(`${state.collectionName}.${index.name}: ${indexDefinitionMismatches(index, expected).join("; ")}`);
                }
            }
        }
    }
    if (conflicts.length) {
        throw commandError(`Index preflight failed; no indexes were created: ${conflicts.join(" | ")}`);
    }
    if (mode === "--verify" && missing.length) {
        throw commandError(`Required physical indexes missing: ${missing.map(({ state, expected }) => `${state.collectionName}.${expected.name}`).join(", ")}`);
    }

    if (targetedIndex) {
        const selectedName = `${targetedIndex.collectionName}.${targetedIndex.expected.name}`;
        const unrelatedMissing = missing.filter(({ state, expected }) =>
            `${state.collectionName}.${expected.name}` !== selectedName
        );
        if (unrelatedMissing.length) {
            throw commandError(`Targeted index application refused; unrelated required indexes are missing: ${unrelatedMissing.map(({ state, expected }) => `${state.collectionName}.${expected.name}`).join(", ")}`);
        }
    }

    if (mode === "--apply" || targetedIndex) {
        const indexesToCreate = targetedIndex
            ? missing.filter(({ state, expected }) =>
                state.collectionName === targetedIndex.collectionName && expected.name === targetedIndex.expected.name
            )
            : missing;
        for (const { state, expected } of indexesToCreate) {
            let options;
            if (targetedIndex) {
                const { name, key: _key, ...rest } = expected;
                options = { ...rest, name };
            } else {
                const { name, ...rest } = expected;
                options = { ...rest, name };
            }
            await state.collection.createIndex(expected.key, options);
        }
    }

    for (const { collection, collectionName, indexes } of states) {
        const exists = await db.listCollections({ name: collectionName }, { nameOnly: true }).hasNext();
        const physical = exists ? await collection.listIndexes().toArray() : [];
        for (const expected of indexes) {
            const found = physical.find((index) => indexDefinitionMismatches(index, expected).length === 0);
            if (!found) {
                const sameName = physical.find((index) => index.name === expected.name);
                const details = sameName ? indexDefinitionMismatches(sameName, expected).join("; ") : "index not found";
                throw commandError(`Required physical index ${collectionName}.${expected.name} failed verification: ${details}`);
            }
            log(`verified ${collectionName}.${expected.name}`);
        }
    }
}

function sanitizeDiagnosticText(value) {
    return value
        .replace(/(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql):\/\/[^\s"'<>]+/gi, "[REDACTED_CONNECTION_STRING]")
        .replace(/\b(authorization\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1[REDACTED]")
        .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]")
        .replace(/((?:username|user|password|passwd|pwd|credential|client[_ -]?secret|jwt[_ -]?secret|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|token|secret|authorization|key[_ -]?(?:id|secret))\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&]+)/gi, "$1[REDACTED]")
        .replace(/\b(username|user)\s+(?:is\s+)?[^\s,;]+/gi, "$1 [REDACTED]")
        .replace(/\b(?:re|rzp_live|rzp_test|sk_live|sk_test|pk_live|pk_test|rk_live|rk_test|whsec)_[A-Za-z0-9_-]{6,}\b/gi, "[REDACTED_PROVIDER_KEY]")
        .replace(/\bAIza[A-Za-z0-9_-]{20,}\b/g, "[REDACTED_API_KEY]")
        .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[REDACTED_JWT]")
        .slice(0, 2000);
}

export function safePasswordResetIndexError(error) {
    const candidateName = error instanceof Error ? error.name : "Error";
    const errorName = SAFE_ERROR_NAMES.has(candidateName) ? candidateName : "Error";
    const isSafeCommandError = error instanceof PasswordResetIndexCommandError;
    const message = isSafeCommandError
        ? sanitizeDiagnosticText(error.message)
        : "MongoDB verification operation failed; raw driver details were suppressed.";
    return { errorName, message };
}

export async function runPasswordResetIndexCommand(mode, {
    env = process.env,
    client = mongoose,
    log = console.log,
} = {}) {
    const targetedIndex = targetedIndexFromMode(mode);
    if (mode !== "--verify" && mode !== "--apply" && !targetedIndex) {
        throw commandError("Mode must be --verify, --apply, or --apply-one=<exact-index-name>.");
    }
    const uri = env.MONGODB_URI;
    if (!uri) throw commandError("MONGODB_URI is required.");

    const target = mode === "--verify"
        ? validatePasswordResetIndexVerifyTarget(uri, env)
        : validatePasswordResetIndexApplyTarget(uri, env);
    if (targetedIndex && target.environment !== "production") {
        throw commandError("Targeted index application is allowed only for an allowlisted production target.");
    }

    await client.connect(uri, {
        autoIndex: false,
        ...((target.environment === "production" || target.environment === "staging") ? { tls: true } : {}),
    });
    try {
        const db = client.connection.db;
        if (!db) throw commandError("Database connection unavailable.");
        if (db.databaseName !== target.database) {
            throw commandError("Connected database identity did not match the approved target.");
        }
        await runPasswordResetIndexMigration(db, mode, log);
    } finally {
        await client.disconnect();
    }
}

export async function main({
    argv = process.argv,
    env = process.env,
    client = mongoose,
    log = console.log,
    logError = console.error,
} = {}) {
    const mode = argv[2];
    const isTargetedMode = typeof mode === "string" && mode.startsWith("--apply-one=");
    if (mode !== "--verify" && mode !== "--apply" && !isTargetedMode) {
        logError("Usage: node scripts/password-reset-indexes.mjs --verify|--apply|--apply-one=<collection.index>");
        return 2;
    }
    try {
        await runPasswordResetIndexCommand(mode, { env, client, log });
        return 0;
    } catch (error) {
        logError("Password reset index command failed.", safePasswordResetIndexError(error));
        return 1;
    }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    process.exitCode = await main();
}
