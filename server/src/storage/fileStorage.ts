import type { Readable } from "node:stream";

export interface FileStorage {
    save(key: string, content: Buffer | Readable): Promise<void>;
    retrieve(key: string): Promise<Readable>;
    delete(key: string): Promise<void>;
    exists(key: string): Promise<boolean>;
}
