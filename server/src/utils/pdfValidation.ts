import { PDFDocument } from "pdf-lib";

export const MAX_UPLOAD_PDF_PAGES = 200;
const PDF_SIGNATURE_SCAN_BYTES = 1024;
const PDF_SIGNATURE_PATTERN = /%PDF-(?:1\.[0-7]|2\.0)/;

export class PdfPageLimitExceededError extends Error {
    constructor() {
        super(`PDF exceeds the ${MAX_UPLOAD_PDF_PAGES}-page limit`);
        this.name = "PdfPageLimitExceededError";
    }
}

export async function validatePdfContent(
    pdfBytes: Uint8Array,
): Promise<number> {
    const header = Buffer.from(
        pdfBytes.subarray(0, PDF_SIGNATURE_SCAN_BYTES),
    ).toString("latin1");
    if (!PDF_SIGNATURE_PATTERN.test(header)) {
        throw new Error("Uploaded file is missing a valid PDF signature");
    }

    const pdfDocument = await PDFDocument.load(pdfBytes);
    const pageCount = pdfDocument.getPageCount();
    if (pageCount > MAX_UPLOAD_PDF_PAGES) {
        throw new PdfPageLimitExceededError();
    }

    return pageCount;
}
