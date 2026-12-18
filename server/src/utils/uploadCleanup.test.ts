import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import {
    MAX_UPLOAD_PDF_PAGES,
    PdfPageLimitExceededError,
    validatePdfContent,
} from "./pdfValidation.js";
import { removeUploadedFile } from "./uploadCleanup.js";

async function withUploadsFixture<T>(
    run: (rootDirectory: string, uploadsDirectory: string) => Promise<T>,
): Promise<T> {
    const rootDirectory = await fs.mkdtemp(
        path.join(os.tmpdir(), "printnai-upload-cleanup-"),
    );
    const uploadsDirectory = path.join(rootDirectory, "uploads");

    try {
        await fs.mkdir(uploadsDirectory);
        return await run(rootDirectory, uploadsDirectory);
    } finally {
        await fs.rm(rootDirectory, { recursive: true, force: true });
    }
}

test("removes a newly uploaded file inside uploads", async () => {
    await withUploadsFixture(async (_rootDirectory, uploadsDirectory) => {
        const filePath = path.join(uploadsDirectory, "test-upload.pdf");
        await fs.writeFile(filePath, "test fixture");

        await removeUploadedFile(filePath, uploadsDirectory);
        await assert.rejects(fs.access(filePath), { code: "ENOENT" });
    });
});

test("treats a missing uploaded file as already cleaned", async () => {
    await withUploadsFixture(async (_rootDirectory, uploadsDirectory) => {
        await removeUploadedFile(
            path.join(uploadsDirectory, "missing.pdf"),
            uploadsDirectory,
        );
    });
});

test("does not remove a file outside uploads", async () => {
    await withUploadsFixture(async (rootDirectory, uploadsDirectory) => {
        const outsidePath = path.join(rootDirectory, "outside.pdf");
        await fs.writeFile(outsidePath, "test fixture");

        await assert.rejects(
            removeUploadedFile(outsidePath, uploadsDirectory),
            /outside the uploads directory/,
        );
        assert.equal(await fs.readFile(outsidePath, "utf8"), "test fixture");
    });
});

test("cleans an over-limit PDF rejected during validation", async () => {
    await withUploadsFixture(async (_rootDirectory, uploadsDirectory) => {
        const pdfDocument = await PDFDocument.create();
        for (let page = 0; page <= MAX_UPLOAD_PDF_PAGES; page += 1) {
            pdfDocument.addPage();
        }

        const filePath = path.join(uploadsDirectory, "over-limit.pdf");
        await fs.writeFile(filePath, await pdfDocument.save());

        await assert.rejects(
            (async () => {
                try {
                    await validatePdfContent(await fs.readFile(filePath));
                } catch (error) {
                    await removeUploadedFile(filePath, uploadsDirectory);
                    throw error;
                }
            })(),
            PdfPageLimitExceededError,
        );
        await assert.rejects(fs.access(filePath), { code: "ENOENT" });
    });
});
