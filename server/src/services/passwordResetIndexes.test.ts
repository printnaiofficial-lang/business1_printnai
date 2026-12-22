import assert from "node:assert/strict";
import test from "node:test";
import {
    PASSWORD_RESET_INDEX_REQUIREMENTS,
    indexDefinitionMismatches,
} from "./indexDefinitions.mjs";
import { assertRequiredPasswordResetIndexes } from "./passwordResetIndexes.js";

test("runtime startup verifier rejects a same-key partial unique reset index", () => {
    const requirement = PASSWORD_RESET_INDEX_REQUIREMENTS[0]!.indexes[0]!;
    const physical = {
        name: requirement.name,
        key: requirement.key,
        unique: true,
        partialFilterExpression: { userId: { $type: "objectId" } },
    };
    const mismatches = indexDefinitionMismatches(physical, requirement);
    assert.ok(mismatches.some((mismatch) => mismatch.startsWith("partialFilterExpression")));
    assert.throws(
        () => assertRequiredPasswordResetIndexes("passwordresets", [physical], [requirement]),
        /passwordresets\.password_reset_user_unique is missing or mismatched: .*partialFilterExpression/,
    );
});

test("runtime verifier checks key order and explicitly required collation", () => {
    const requirement = {
        name: "ordered_test",
        key: { userId: 1, generation: 1 },
        unique: true,
        collation: { locale: "simple" },
    };
    assert.throws(
        () => assertRequiredPasswordResetIndexes("test", [{
            name: requirement.name,
            key: { generation: 1, userId: 1 },
            unique: true,
            collation: { locale: "simple" },
        }], [requirement]),
        /key\/order/,
    );
    assert.throws(
        () => assertRequiredPasswordResetIndexes("test", [{
            name: requirement.name,
            key: requirement.key,
            unique: true,
        }], [requirement]),
        /collation expected/,
    );
});
