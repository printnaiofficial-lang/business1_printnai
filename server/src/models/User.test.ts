import assert from "node:assert/strict";
import test from "node:test";
import { User } from "./User.js";

test("User schema declares a unique sparse googleId index", () => {
    const googleIdPath = User.schema.path("googleId");
    assert.ok(googleIdPath);
    assert.equal(googleIdPath.instance, "String");

    const googleIdIndex = User.schema.indexes().find(([keys]) =>
        Object.keys(keys).length === 1 && keys.googleId === 1
    );
    assert.ok(googleIdIndex);
    assert.deepEqual(googleIdIndex[0], { googleId: 1 });
    assert.equal(googleIdIndex[1].unique, true);
    assert.equal(googleIdIndex[1].sparse, true);
});

test("User schema defaults token versions for compatibility with existing sessions", () => {
    const user = new User({
        name: "Customer",
        email: "customer@example.test",
        passwordHash: "test-hash",
    });

    assert.equal(user.tokenVersion, 0);
});
