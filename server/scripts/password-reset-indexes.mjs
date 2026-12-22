import mongoose from "mongoose";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import {
    PASSWORD_RESET_INDEX_REQUIREMENTS,
    indexDefinitionMismatches,
    indexKeysMatch,
} from "../src/services/indexDefinitions.mjs";

export { PASSWORD_RESET_INDEX_REQUIREMENTS, indexDefinitionMismatches };

const LOCAL_SECURITY_TEST_URI = "mongodb://127.0.0.1:27018/printnai_security_test";
const PRODUCTION_CONFIRMATION = "APPLY_PASSWORD_RESET_INDEXES_TO_PRODUCTION";
const STAGING_CONFIRMATION = "APPLY_PASSWORD_RESET_INDEXES_TO_STAGING";

function parseMongoTarget(uri) {
    const match = /^mongodb(?:\+srv)?:\/\/(?<authority>[^/?#]+)\/(?<database>[^/?#]+)(?:[?#].*)?$/i.exec(uri);
    if (!match?.groups?.authority || !match.groups.database) return null;
    const authority = match.groups.authority;
    const hostList = authority.slice(authority.lastIndexOf("@") + 1);
    const hosts = hostList.split(",").map((entry) => {
        const value = entry.trim().toLowerCase();
        if (value.startsWith("[")) return value.slice(1, value.indexOf("]"));
        return value.replace(/:\d+$/, "");
    });
    let database;
    try {
        database = decodeURIComponent(match.groups.database);
    } catch {
        return null;
    }
    if (hosts.length === 0 || hosts.some((host) => !host) || !database) return null;
    return { hosts, database };
}

function configuredHosts(value) {
    return new Set((value ?? "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean));
}

function targetHostsMatch(targetHosts, configured) {
    return targetHosts.length > 0 && targetHosts.every((host) => configured.has(host));
}

export function validatePasswordResetIndexApplyTarget(uri, env = process.env) {
    if (uri === LOCAL_SECURITY_TEST_URI) {
        if (env.SECURITY_TEST_ENABLED !== "true" || env.NODE_ENV !== "test") {
            throw new Error("The local security-test database requires explicit security-test mode.");
        }
        return { environment: "test", database: "printnai_security_test" };
    }

    const target = parseMongoTarget(uri);
    if (!target) throw new Error("The database target is ambiguous; index application was refused.");

    const productionHosts = configuredHosts(env.PASSWORD_RESET_INDEX_PRODUCTION_HOSTS);
    const stagingHosts = configuredHosts(env.PASSWORD_RESET_INDEX_STAGING_HOSTS);
    const isProductionHost = targetHostsMatch(target.hosts, productionHosts);
    const isStagingHost = targetHostsMatch(target.hosts, stagingHosts);
    if (isProductionHost === isStagingHost) {
        throw new Error("The database target is unclassified or has conflicting environment host configuration; index application was refused.");
    }

    const environment = isProductionHost ? "production" : "staging";
    if (env.NODE_ENV !== environment) {
        throw new Error(`The configured NODE_ENV does not match the allowlisted ${environment} database target.`);
    }

    const expectedConfirmation = isProductionHost ? PRODUCTION_CONFIRMATION : STAGING_CONFIRMATION;
    if (env.CONFIRM_PASSWORD_RESET_INDEX_MIGRATION !== expectedConfirmation) {
        throw new Error(`Index application requires explicit ${environment} confirmation.`);
    }
    if (env.CONFIRM_PASSWORD_RESET_INDEX_DATABASE !== target.database) {
        throw new Error("The confirmed database name does not match the selected target.");
    }

    return { environment, database: target.database };
}

export async function runPasswordResetIndexMigration(db, mode, log = console.log) {
    if (mode !== "--verify" && mode !== "--apply") {
        throw new Error("Mode must be --verify or --apply.");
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
        throw new Error(`Duplicate records prevent required unique indexes: ${duplicateGroups.join(", ")}`);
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
        throw new Error(`Index preflight failed; no indexes were created: ${conflicts.join(" | ")}`);
    }
    if (mode === "--verify" && missing.length) {
        throw new Error(`Required physical indexes missing: ${missing.map(({ state, expected }) => `${state.collectionName}.${expected.name}`).join(", ")}`);
    }

    for (const { state, expected } of missing) {
        const { name, ...options } = expected;
        await state.collection.createIndex(expected.key, { ...options, name });
    }

    for (const { collection, collectionName, indexes } of states) {
        const exists = await db.listCollections({ name: collectionName }, { nameOnly: true }).hasNext();
        const physical = exists ? await collection.listIndexes().toArray() : [];
        for (const expected of indexes) {
            const found = physical.find((index) => indexDefinitionMismatches(index, expected).length === 0);
            if (!found) {
                const sameName = physical.find((index) => index.name === expected.name);
                const details = sameName ? indexDefinitionMismatches(sameName, expected).join("; ") : "index not found";
                throw new Error(`Required physical index ${collectionName}.${expected.name} failed verification: ${details}`);
            }
            log(`verified ${collectionName}.${expected.name}`);
        }
    }
}

async function main() {
    const mode = process.argv[2];
    if (mode !== "--verify" && mode !== "--apply") {
        console.error("Usage: node scripts/password-reset-indexes.mjs --verify|--apply");
        process.exitCode = 2;
        return;
    }
    const uri = process.env.MONGODB_URI;
    if (!uri) throw new Error("MONGODB_URI is required.");
    const target = mode === "--apply"
        ? validatePasswordResetIndexApplyTarget(uri)
        : { environment: process.env.NODE_ENV, database: undefined };

    await mongoose.connect(uri, {
        autoIndex: false,
        ...((target.environment === "production" || target.environment === "staging" || process.env.NODE_ENV === "production") ? { tls: true } : {}),
    });
    try {
        const db = mongoose.connection.db;
        if (!db) throw new Error("Database connection unavailable.");
        await runPasswordResetIndexMigration(db, mode);
    } finally {
        await mongoose.disconnect();
    }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    await main();
}
