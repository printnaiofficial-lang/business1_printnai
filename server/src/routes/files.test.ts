import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";

const originalJwtSecret = process.env.JWT_SECRET;
process.env.JWT_SECRET = randomBytes(32).toString("base64url");
const { toPublicUploadedFile } = await import("./files.js");

after(() => {
    if (originalJwtSecret === undefined) {
        delete process.env.JWT_SECRET;
    } else {
        process.env.JWT_SECRET = originalJwtSecret;
    }
});

test("upload response exposes file metadata without its storage path", () => {
    const file = toPublicUploadedFile({
        _id: { toString: () => "507f1f77bcf86cd799439011" },
        file_name: "assignment.pdf",
        file_path: "C:\\private\\printnai\\uploads\\opaque.pdf",
        file_type: "application/pdf",
        file_size: 1024,
        total_pages: 3,
    });

    assert.deepEqual(file, {
        id: "507f1f77bcf86cd799439011",
        fileName: "assignment.pdf",
        fileType: "application/pdf",
        fileSize: 1024,
        totalPages: 3,
    });
    assert.equal("filePath" in file, false);
    assert.equal(JSON.stringify(file).includes("printnai\\uploads"), false);
});
