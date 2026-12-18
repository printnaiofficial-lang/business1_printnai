import fs from "node:fs/promises";
import { resolveSafeDocumentDeletionPath } from "./safeDocumentPath.js";

export async function removeUploadedFile(
    filePath: string,
    uploadsDirectory: string,
): Promise<void> {
    const safeFilePath = await resolveSafeDocumentDeletionPath(
        filePath,
        uploadsDirectory,
    );
    if (!safeFilePath) {
        return;
    }

    try {
        await fs.unlink(safeFilePath);
    } catch (error: any) {
        if (error?.code !== "ENOENT") {
            throw error;
        }
    }
}
