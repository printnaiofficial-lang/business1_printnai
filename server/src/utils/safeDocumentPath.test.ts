import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveSafeDocumentDeletionPath } from "./safeDocumentPath.js";

interface UploadsFixture {
    rootDirectory: string;
    uploadsDirectory: string;
}

async function withUploadsFixture<T>(
    run: (fixture: UploadsFixture) => Promise<T>,
): Promise<T> {
    const rootDirectory = await fs.mkdtemp(
        path.join(os.tmpdir(), "printnai-safe-path-"),
    );
    const uploadsDirectory = path.join(rootDirectory, "uploads");

    try {
        await fs.mkdir(uploadsDirectory);
        return await run({ rootDirectory, uploadsDirectory });
    } finally {
        await fs.rm(rootDirectory, { recursive: true, force: true });
    }
}

async function createSymlinkOrSkip(
    t: { skip: (reason: string) => void },
    targetPath: string,
    symlinkPath: string,
): Promise<boolean> {
    try {
        await fs.symlink(targetPath, symlinkPath, "file");
        return true;
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (
            code === "EPERM" ||
            code === "EACCES" ||
            code === "ENOSYS" ||
            code === "EOPNOTSUPP"
        ) {
            t.skip(`Symlink creation is not supported: ${code}`);
            return false;
        }
        throw error;
    }
}

test("accepts a regular file inside uploads", async () => {
    await withUploadsFixture(async ({ uploadsDirectory }) => {
        const filePath = path.join(uploadsDirectory, "document.pdf");
        await fs.writeFile(filePath, "test fixture");

        assert.equal(
            await resolveSafeDocumentDeletionPath(filePath, uploadsDirectory),
            await fs.realpath(filePath),
        );
    });
});

test("rejects an absolute path outside uploads", async () => {
    await withUploadsFixture(async ({ rootDirectory, uploadsDirectory }) => {
        const outsidePath = path.join(rootDirectory, "outside.pdf");
        await assert.rejects(
            resolveSafeDocumentDeletionPath(outsidePath, uploadsDirectory),
            /outside the uploads directory/,
        );
    });
});

test("rejects a traversal path escaping uploads", async () => {
    await withUploadsFixture(async ({ uploadsDirectory }) => {
        await assert.rejects(
            resolveSafeDocumentDeletionPath(
                path.join("..", "outside.pdf"),
                uploadsDirectory,
            ),
            /outside the uploads directory/,
        );
    });
});

test("rejects the uploads directory itself", async () => {
    await withUploadsFixture(async ({ uploadsDirectory }) => {
        await assert.rejects(
            resolveSafeDocumentDeletionPath(
                uploadsDirectory,
                uploadsDirectory,
            ),
            /outside the uploads directory/,
        );
    });
});

test("rejects a symlink to a file outside uploads when supported", async (t) => {
    await withUploadsFixture(
        async ({ rootDirectory, uploadsDirectory }) => {
            const outsidePath = path.join(rootDirectory, "outside.pdf");
            const symlinkPath = path.join(uploadsDirectory, "linked.pdf");
            await fs.writeFile(outsidePath, "test fixture");

            if (!(await createSymlinkOrSkip(t, outsidePath, symlinkPath))) {
                return;
            }

            await assert.rejects(
                resolveSafeDocumentDeletionPath(
                    symlinkPath,
                    uploadsDirectory,
                ),
                /outside the uploads directory/,
            );
        },
    );
});

test("rejects a symlink to a regular file inside uploads when supported", async (t) => {
    await withUploadsFixture(async ({ uploadsDirectory }) => {
        const targetPath = path.join(uploadsDirectory, "document.pdf");
        const symlinkPath = path.join(uploadsDirectory, "linked.pdf");
        await fs.writeFile(targetPath, "test fixture");

        if (!(await createSymlinkOrSkip(t, targetPath, symlinkPath))) {
            return;
        }

        await assert.rejects(
            resolveSafeDocumentDeletionPath(symlinkPath, uploadsDirectory),
            /not a regular file/,
        );
    });
});

test("returns null for a missing file inside uploads", async () => {
    await withUploadsFixture(async ({ uploadsDirectory }) => {
        assert.equal(
            await resolveSafeDocumentDeletionPath(
                "missing.pdf",
                uploadsDirectory,
            ),
            null,
        );
    });
});

if (process.platform === "win32") {
    test("rejects Windows drive-relative paths", async () => {
        await withUploadsFixture(async ({ uploadsDirectory }) => {
            const drive = path.parse(uploadsDirectory).root.slice(0, 2);
            await assert.rejects(
                resolveSafeDocumentDeletionPath(
                    `${drive}outside.pdf`,
                    uploadsDirectory,
                ),
                /Invalid document path/,
            );
        });
    });

    test("rejects Windows extended paths outside uploads", async () => {
        await withUploadsFixture(
            async ({ rootDirectory, uploadsDirectory }) => {
                const outsidePath = path.join(rootDirectory, "outside.pdf");
                await fs.writeFile(outsidePath, "test fixture");

                await assert.rejects(
                    resolveSafeDocumentDeletionPath(
                        `\\\\?\\${outsidePath}`,
                        uploadsDirectory,
                    ),
                    /outside the uploads directory/,
                );
            },
        );
    });
}
