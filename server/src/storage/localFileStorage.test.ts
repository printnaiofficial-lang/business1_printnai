import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import { LocalFileStorage } from "./localFileStorage.js";

async function createStorage(t: TestContext) {
    const root = await mkdtemp(path.join(os.tmpdir(), "printnai-storage-test-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    return { root, storage: new LocalFileStorage(root) };
}

async function readStream(stream: Readable): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
}

test("saves, retrieves, checks and deletes a file", async (t) => {
    const { storage } = await createStorage(t);
    assert.equal(await storage.exists("shops/photo.jpg"), false);
    await storage.save("shops/photo.jpg", Buffer.from("image"));
    assert.equal(await storage.exists("shops/photo.jpg"), true);
    assert.equal((await readStream(await storage.retrieve("shops/photo.jpg"))).toString(), "image");
    await storage.delete("shops/photo.jpg");
    await storage.delete("shops/photo.jpg");
    assert.equal(await storage.exists("shops/photo.jpg"), false);
});

test("reads existing absolute paths and accepts streamed content", async (t) => {
    const { root, storage } = await createStorage(t);
    const existingPath = path.join(root, "document.pdf");
    await writeFile(existingPath, "existing PDF");
    assert.equal((await readStream(await storage.retrieve(existingPath))).toString(), "existing PDF");
    await storage.save("new.pdf", Readable.from(["one", "two"]));
    assert.equal(await readFile(path.join(root, "new.pdf"), "utf8"), "onetwo");
});

test("preserves existing files and removes incomplete saves", async (t) => {
    const { storage } = await createStorage(t);
    await storage.save("existing.pdf", Buffer.from("original"));
    await assert.rejects(storage.save("existing.pdf", Buffer.from("replacement")));
    assert.equal((await readStream(await storage.retrieve("existing.pdf"))).toString(), "original");
    const failing = Readable.from((async function* () {
        yield "partial";
        throw new Error("stream failed");
    })());
    await assert.rejects(storage.save("partial.pdf", failing), /stream failed/);
    assert.equal(await storage.exists("partial.pdf"), false);
});
