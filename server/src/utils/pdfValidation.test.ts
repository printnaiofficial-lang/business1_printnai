import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";
import {
    MAX_UPLOAD_PDF_PAGES,
    PdfPageLimitExceededError,
    validatePdfContent,
} from "./pdfValidation.js";

async function createPdfBytes(pageCount: number): Promise<Uint8Array> {
    const pdfDocument = await PDFDocument.create();
    for (let page = 0; page < pageCount; page += 1) {
        pdfDocument.addPage();
    }
    return pdfDocument.save();
}

test("rejects plain-text content falsely labelled as PDF", async () => {
    await assert.rejects(
        validatePdfContent(new TextEncoder().encode("plain text, not a PDF")),
    );
});

test("rejects content with an incorrect PDF signature", async () => {
    const pdfBytes = await createPdfBytes(1);
    pdfBytes.set(new TextEncoder().encode("%DOC-"), 0);

    await assert.rejects(validatePdfContent(pdfBytes), /PDF signature/);
});

test("rejects content with a missing PDF signature", async () => {
    const pdfBytes = await createPdfBytes(1);
    pdfBytes.set(new TextEncoder().encode("XXXXX"), 0);

    await assert.rejects(validatePdfContent(pdfBytes), /PDF signature/);
});

test("rejects malformed PDF content", async () => {
    await assert.rejects(
        validatePdfContent(
            new TextEncoder().encode("%PDF-1.7\nnot a valid PDF structure"),
        ),
    );
});

test("accepts valid PDF content and returns its page count", async () => {
    assert.equal(await validatePdfContent(await createPdfBytes(1)), 1);
});

test("accepts a PDF at the page-count limit", async () => {
    assert.equal(
        await validatePdfContent(await createPdfBytes(MAX_UPLOAD_PDF_PAGES)),
        MAX_UPLOAD_PDF_PAGES,
    );
});

test("rejects a PDF exceeding the page-count limit", async () => {
    await assert.rejects(
        validatePdfContent(await createPdfBytes(MAX_UPLOAD_PDF_PAGES + 1)),
        PdfPageLimitExceededError,
    );
});
