import { mkdir, open, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { FileStorage } from "./fileStorage.js";

function isMissing(error: unknown): boolean {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return code === "ENOENT" || code === "ENOTDIR";
}

export class LocalFileStorage implements FileStorage {
    private readonly root: string;

    constructor(root = path.resolve("uploads")) {
        this.root = path.resolve(root);
    }

    private filePath(key: string): string {
        const destination = path.resolve(this.root, key);
        const relative = path.relative(this.root, destination);
        if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
            throw new Error("Storage key must identify a file inside the storage directory");
        }
        return destination;
    }

    async save(key: string, content: Buffer | Readable): Promise<void> {
        const destination = this.filePath(key);
        await mkdir(path.dirname(destination), { recursive: true });
        const file = await open(destination, "wx");
        try {
            const source = Buffer.isBuffer(content) ? Readable.from([content]) : content;
            await pipeline(source, file.createWriteStream());
        } catch (error) {
            await file.close().catch(() => undefined);
            try {
                await unlink(destination);
            } catch (cleanupError) {
                if (!isMissing(cleanupError)) {
                    throw new AggregateError([error, cleanupError], "Failed to remove incomplete file");
                }
            }
            throw error;
        }
    }

    async retrieve(key: string): Promise<Readable> {
        const file = await open(this.filePath(key), "r");
        return file.createReadStream();
    }

    async delete(key: string): Promise<void> {
        try {
            await unlink(this.filePath(key));
        } catch (error) {
            if (!isMissing(error)) throw error;
        }
    }

    async exists(key: string): Promise<boolean> {
        try {
            return (await stat(this.filePath(key))).isFile();
        } catch (error) {
            if (isMissing(error)) return false;
            throw error;
        }
    }
}
