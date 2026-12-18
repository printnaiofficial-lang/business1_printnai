import fs from "node:fs/promises";
import path from "node:path";

function isPathInsideDirectory(rootPath: string, candidatePath: string): boolean {
    const relativePath = path.relative(rootPath, candidatePath);
    return (
        relativePath !== "" &&
        relativePath !== ".." &&
        !relativePath.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relativePath)
    );
}

async function getCanonicalUploadsDirectory(
    uploadsDirectoryPath: string,
): Promise<string> {
    const uploadsDirectory = path.resolve(uploadsDirectoryPath);
    try {
        return await fs.realpath(uploadsDirectory);
    } catch (error: any) {
        if (error?.code !== "ENOENT") {
            throw error;
        }

        return path.join(
            await fs.realpath(path.dirname(uploadsDirectory)),
            path.basename(uploadsDirectory),
        );
    }
}

export async function resolveSafeDocumentDeletionPath(
    filePath: string,
    uploadsDirectoryPath: string,
): Promise<string | null> {
    if (
        !filePath.trim() ||
        filePath.includes("\0") ||
        !uploadsDirectoryPath.trim() ||
        uploadsDirectoryPath.includes("\0")
    ) {
        throw new Error("Invalid document path");
    }

    const uploadsDirectory = await getCanonicalUploadsDirectory(
        uploadsDirectoryPath,
    );
    const isAbsolutePath = path.isAbsolute(filePath);
    if (
        process.platform === "win32" &&
        !isAbsolutePath &&
        path.win32.parse(filePath).root
    ) {
        throw new Error("Invalid document path");
    }

    const candidatePath = isAbsolutePath
        ? path.resolve(filePath)
        : path.resolve(uploadsDirectory, filePath);
    if (!isPathInsideDirectory(uploadsDirectory, candidatePath)) {
        throw new Error("Document path is outside the uploads directory");
    }

    try {
        const canonicalTargetPath = await fs.realpath(candidatePath);
        if (!isPathInsideDirectory(uploadsDirectory, canonicalTargetPath)) {
            throw new Error("Document path is outside the uploads directory");
        }

        const fileStats = await fs.lstat(candidatePath);
        if (fileStats.isSymbolicLink() || !fileStats.isFile()) {
            throw new Error("Document deletion target is not a regular file");
        }

        return canonicalTargetPath;
    } catch (error: any) {
        if (error?.code === "ENOENT") {
            return null;
        }
        throw error;
    }
}
