import assert from "node:assert/strict";
import { test } from "node:test";
import { PasswordReset } from "./PasswordReset.js";

test("PasswordReset schema keeps one record per user and declares expiry cleanup", () => {
    const userIdIndex = PasswordReset.schema.indexes().find(([keys]) =>
        Object.keys(keys).length === 1 && keys.userId === 1
    );
    const expiryIndex = PasswordReset.schema.indexes().find(([keys]) =>
        Object.keys(keys).length === 1 && keys.expiresAt === 1
    );

    assert.ok(userIdIndex);
    assert.equal(userIdIndex[1].unique, true);
    assert.ok(expiryIndex);
    assert.equal(expiryIndex[1].expireAfterSeconds, 0);
    assert.equal(PasswordReset.schema.path("codeHash").options.select, false);
    assert.equal(
        PasswordReset.schema.path("resetTokenHash").options.select,
        false
    );
});
