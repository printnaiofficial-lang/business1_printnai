import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import {
    generatePasswordResetCode,
    generatePasswordResetSalt,
    generatePasswordResetToken,
    getPasswordResetPepper,
    hashPasswordResetCode,
    hashPasswordResetToken,
    passwordResetCodeMatches,
} from "./passwordReset.js";
import {
    EmailDeliveryError,
    sendPasswordResetCodeEmail,
} from "./email.js";

const originalEnvironment = {
    PASSWORD_RESET_CODE_PEPPER: process.env.PASSWORD_RESET_CODE_PEPPER,
    PASSWORD_RESET_FROM_EMAIL: process.env.PASSWORD_RESET_FROM_EMAIL,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
};

process.env.PASSWORD_RESET_CODE_PEPPER = randomBytes(32).toString("base64url");
process.env.PASSWORD_RESET_FROM_EMAIL = "PrintNAI <no-reply@example.test>";
process.env.RESEND_API_KEY = "test-resend-key";

after(() => {
    for (const [name, value] of Object.entries(originalEnvironment)) {
        if (value === undefined) {
            delete process.env[name];
        } else {
            process.env[name] = value;
        }
    }
});

test("reset credentials use six-digit codes and high-entropy single-use tokens", () => {
    for (let index = 0; index < 20; index += 1) {
        assert.match(generatePasswordResetCode(), /^\d{6}$/);
        assert.match(generatePasswordResetSalt(), /^[\da-f]{32}$/);
        assert.match(generatePasswordResetToken(), /^[A-Za-z0-9_-]{43}$/);
    }

    const salt = generatePasswordResetSalt();
    const digest = hashPasswordResetCode("customer-1", salt, "004281");
    assert.match(digest, /^[\da-f]{64}$/);
    assert.equal(
        passwordResetCodeMatches(
            digest,
            hashPasswordResetCode("customer-1", salt, "004281")
        ),
        true
    );
    assert.equal(
        passwordResetCodeMatches(
            digest,
            hashPasswordResetCode("customer-2", salt, "004281")
        ),
        false
    );
    assert.equal(hashPasswordResetToken("token-1").length, 64);
    assert.notEqual(hashPasswordResetToken("token-1"), "token-1");
});

test("reset-code pepper must be a canonical random-secret-sized Base64URL value", () => {
    const pepper = process.env.PASSWORD_RESET_CODE_PEPPER;
    process.env.PASSWORD_RESET_CODE_PEPPER = "short";
    assert.throws(() => getPasswordResetPepper());

    process.env.PASSWORD_RESET_CODE_PEPPER = randomBytes(32).toString(
        "base64url"
    );
    assert.equal(getPasswordResetPepper(), process.env.PASSWORD_RESET_CODE_PEPPER);
    if (pepper === undefined) {
        delete process.env.PASSWORD_RESET_CODE_PEPPER;
    } else {
        process.env.PASSWORD_RESET_CODE_PEPPER = pepper;
    }
});

test("Resend delivery sends the reset code only to the supplied registered recipient", async () => {
    let requestedUrl = "";
    let requestedHeaders: Headers | undefined;
    let requestedBody: Record<string, unknown> | undefined;
    await sendPasswordResetCodeEmail(
        "registered@example.test",
        "004281",
        async (input, init) => {
            requestedUrl = String(input);
            requestedHeaders = new Headers(init?.headers);
            requestedBody = JSON.parse(String(init?.body)) as Record<
                string,
                unknown
            >;
            return new Response(null, { status: 200 });
        }
    );

    assert.equal(requestedUrl, "https://api.resend.com/emails");
    assert.equal(requestedHeaders?.get("Authorization"), "Bearer test-resend-key");
    assert.deepEqual(requestedBody?.to, ["registered@example.test"]);
    assert.match(String(requestedBody?.text), /004281/);
});

test("provider failures are surfaced without including email or reset code in errors", async () => {
    await assert.rejects(
        sendPasswordResetCodeEmail(
            "registered@example.test",
            "004281",
            async () => new Response(null, { status: 503 })
        ),
        (error: unknown) => {
            assert.ok(error instanceof EmailDeliveryError);
            assert.doesNotMatch(error.message, /004281|registered@example\.test/);
            return true;
        }
    );

    await assert.rejects(
        sendPasswordResetCodeEmail(
            "registered@example.test",
            "004281",
            async () => {
                throw new Error("private provider response");
            }
        ),
        (error: unknown) => {
            assert.ok(error instanceof EmailDeliveryError);
            assert.doesNotMatch(error.message, /private provider response/);
            return true;
        }
    );
});
