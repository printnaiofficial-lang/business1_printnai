import assert from "node:assert/strict";
import { test } from "node:test";
import { generateStoredUploadFilename } from "./uploadFilename.js";

test("generates storage filenames independent of hostile original names", () => {
    const hostileNames = [
        "../../outside.pdf",
        "..\\..\\outside.pdf",
        "C:\\temp\\outside.pdf",
        "\\rooted.pdf",
        "report.pdf",
    ];

    const generatedNames = hostileNames.map(generateStoredUploadFilename);

    for (const generatedName of generatedNames) {
        assert.match(
            generatedName,
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.pdf$/i,
        );
        assert.equal(generatedName.includes("/") || generatedName.includes("\\"), false);
        assert.equal(generatedName.includes(".."), false);
    }

    assert.equal(new Set(generatedNames).size, generatedNames.length);
});
