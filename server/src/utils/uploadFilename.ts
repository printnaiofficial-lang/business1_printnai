import { randomUUID } from "node:crypto";

export function generateStoredUploadFilename(_originalName: string): string {
    return `${randomUUID()}.pdf`;
}
