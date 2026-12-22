import { PasswordReset } from "../models/PasswordReset.js";
import { PasswordResetOutbox } from "../models/PasswordResetOutbox.js";
import { SharedRateLimit } from "../models/SharedRateLimit.js";
import {
    PASSWORD_RESET_INDEX_REQUIREMENTS,
    indexDefinitionMismatches,
    type PasswordResetIndexDefinition,
} from "./indexDefinitions.mjs";

type PhysicalIndex = PasswordResetIndexDefinition & Record<string, unknown>;

export function assertRequiredPasswordResetIndexes(
    collectionName: string,
    physical: PhysicalIndex[],
    requirements: PasswordResetIndexDefinition[]
): void {
    for (const expected of requirements) {
        const found = physical.find((index) => index.name === expected.name);
        const mismatches = indexDefinitionMismatches(found, expected);
        if (mismatches.length) {
            throw new Error(
                `Required physical index ${collectionName}.${expected.name} is missing or mismatched: ${mismatches.join("; ")}`
            );
        }
    }
}

export async function verifyPasswordResetIndexes(): Promise<void> {
    const collections = new Map([
        ["passwordresets", PasswordReset.collection],
        ["passwordresetoutboxes", PasswordResetOutbox.collection],
        ["sharedratelimits", SharedRateLimit.collection],
    ]);
    for (const requirement of PASSWORD_RESET_INDEX_REQUIREMENTS) {
        const collection = collections.get(requirement.collectionName);
        if (!collection) throw new Error(`Password reset index collection is not registered: ${requirement.collectionName}`);
        const physical = await collection.listIndexes().toArray() as PhysicalIndex[];
        assertRequiredPasswordResetIndexes(requirement.collectionName, physical, requirement.indexes);
    }
}
