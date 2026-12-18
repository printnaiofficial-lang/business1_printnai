import multer from "multer";

export const MAX_UPLOAD_FILE_SIZE_BYTES = 20 * 1024 * 1024;

export function getUploadMiddlewareErrorResponse(
    error: unknown,
): { status: 413; message: string } | undefined {
    if (
        error instanceof multer.MulterError &&
        error.code === "LIMIT_FILE_SIZE"
    ) {
        return {
            status: 413,
            message: "Uploaded file exceeds the 20 MB size limit",
        };
    }
}
