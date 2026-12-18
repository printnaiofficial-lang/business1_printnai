import assert from "node:assert/strict";
import { test } from "node:test";
import multer from "multer";
import {
    getUploadMiddlewareErrorResponse,
    MAX_UPLOAD_FILE_SIZE_BYTES,
} from "./uploadLimits.js";

test("uses the existing 20 MiB upload-size limit", () => {
    assert.equal(MAX_UPLOAD_FILE_SIZE_BYTES, 20 * 1024 * 1024);
});

test("maps Multer file-size errors to a generic 413 response", () => {
    assert.deepEqual(
        getUploadMiddlewareErrorResponse(
            new multer.MulterError("LIMIT_FILE_SIZE"),
        ),
        {
            status: 413,
            message: "Uploaded file exceeds the 20 MB size limit",
        },
    );
});

test("does not map other upload errors to the size-limit response", () => {
    assert.equal(
        getUploadMiddlewareErrorResponse(
            new multer.MulterError("LIMIT_UNEXPECTED_FILE"),
        ),
        undefined,
    );
    assert.equal(getUploadMiddlewareErrorResponse(new Error("failure")), undefined);
});
