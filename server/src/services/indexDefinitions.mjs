export const PASSWORD_RESET_INDEX_REQUIREMENTS = [
    {
        collectionName: "passwordresets",
        indexes: [
            { name: "password_reset_user_unique", key: { userId: 1 }, unique: true },
            { name: "password_reset_expires_ttl", key: { expiresAt: 1 }, expireAfterSeconds: 0 },
        ],
    },
    {
        collectionName: "passwordresetoutboxes",
        indexes: [
            { name: "password_reset_outbox_generation_unique", key: { userId: 1, generation: 1 }, unique: true },
            { name: "password_reset_outbox_due", key: { status: 1, nextAttemptAt: 1 } },
            { name: "password_reset_outbox_created_ttl", key: { createdAt: 1 }, expireAfterSeconds: 86400 },
        ],
    },
    {
        collectionName: "sharedratelimits",
        indexes: [
            { name: "shared_rate_limit_key_unique", key: { key: 1 }, unique: true },
            { name: "shared_rate_limit_expires_ttl", key: { expiresAt: 1 }, expireAfterSeconds: 0 },
        ],
    },
];

function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") {
        return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
    }
    return value;
}

function sameValue(left, right) {
    return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

export function indexKeysMatch(left, right) {
    const leftEntries = Object.entries(left ?? {});
    const rightEntries = Object.entries(right ?? {});
    return leftEntries.length === rightEntries.length && leftEntries.every(([key, direction], index) =>
        key === rightEntries[index]?.[0] && direction === rightEntries[index]?.[1]
    );
}

export function indexDefinitionMismatches(actual, expected) {
    const mismatches = [];
    const compare = (option, actualValue, expectedValue) => {
        if (!sameValue(actualValue, expectedValue)) {
            mismatches.push(`${option} expected ${JSON.stringify(expectedValue)} but found ${JSON.stringify(actualValue)}`);
        }
    };

    compare("name", actual?.name, expected.name);
    if (!indexKeysMatch(actual?.key, expected.key)) {
        mismatches.push(`key/order expected ${JSON.stringify(expected.key)} but found ${JSON.stringify(actual?.key)}`);
    }
    compare("unique", Boolean(actual?.unique), Boolean(expected.unique));
    compare("sparse", Boolean(actual?.sparse), Boolean(expected.sparse));
    compare("expireAfterSeconds", actual?.expireAfterSeconds, expected.expireAfterSeconds);
    compare("partialFilterExpression", actual?.partialFilterExpression, expected.partialFilterExpression);
    compare("collation", actual?.collation, expected.collation);
    compare("hidden", Boolean(actual?.hidden), Boolean(expected.hidden));
    return mismatches;
}
