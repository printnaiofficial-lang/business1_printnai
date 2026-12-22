import assert from "node:assert/strict";
import { test } from "node:test";
import { encryptPasswordResetCode, decryptPasswordResetCode } from "./passwordReset.js";
import { runPasswordResetTransaction } from "./passwordResetTransaction.js";

test("password reset outbox code encryption round trips and rejects tampering", () => {
    process.env.PASSWORD_RESET_CODE_PEPPER ??= Buffer.alloc(32, 9).toString("base64url");
    const encrypted = encryptPasswordResetCode("008421");
    assert.notEqual(encrypted, "008421");
    assert.equal(decryptPasswordResetCode(encrypted), "008421");
    assert.throws(() => decryptPasswordResetCode(`${encrypted.slice(0, -1)}x`));
});

test("transaction wrapper propagates operation failure so MongoDB aborts and ends the session", async () => {
    let aborted = false;
    let ended = false;
    const session = {
        async withTransaction(callback: () => Promise<unknown>) {
            try { await callback(); } catch (error) { aborted = true; throw error; }
        },
        async endSession() { ended = true; },
    };
    await assert.rejects(runPasswordResetTransaction(session, async () => { throw new Error("write failed"); }), /write failed/);
    assert.equal(aborted, true);
    assert.equal(ended, true);
});

test("transaction wrapper returns successful operation result and closes the session", async () => {
    let ended = false;
    const session = { async withTransaction(callback: () => Promise<unknown>) { await callback(); }, async endSession() { ended = true; } };
    assert.equal(await runPasswordResetTransaction(session, async () => "committed"), "committed");
    assert.equal(ended, true);
});
