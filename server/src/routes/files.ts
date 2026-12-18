import { UploadedFile } from "../models/UploadedFile.js";
import { Router, type RequestHandler } from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import { authenticate } from "../middleware/auth.js";
import type { AuthRequest } from "../middleware/auth.js";
import { generateStoredUploadFilename } from "../utils/uploadFilename.js";
import {
    PdfPageLimitExceededError,
    validatePdfContent,
} from "../utils/pdfValidation.js";
import { removeUploadedFile } from "../utils/uploadCleanup.js";
import {
    getUploadMiddlewareErrorResponse,
    MAX_UPLOAD_FILE_SIZE_BYTES,
} from "../utils/uploadLimits.js";
import {
    authenticatedUserKey,
    createRateLimitMiddleware,
    requestIpKey,
} from "../utils/rateLimit.js";

const router = Router();
const pdfUploadRateLimit = createRateLimitMiddleware([
    { limit: 5, windowMs: 10 * 60_000, key: authenticatedUserKey },
    { limit: 20, windowMs: 60 * 60_000, key: authenticatedUserKey },
    { limit: 60, windowMs: 60 * 60_000, key: requestIpKey },
]);
const uploadDir = path.resolve("uploads");

export function toPublicUploadedFile(file: {
    _id: { toString(): string };
    file_name: string;
    file_path?: string;
    file_type: string;
    file_size: number;
    total_pages: number;
}) {
    return {
        id: file._id.toString(),
        fileName: file.file_name,
        fileType: file.file_type,
        fileSize: file.file_size,
        totalPages: file.total_pages,
    };
}

if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
        cb(null, uploadDir);
    },

    filename: (_req, file, cb) => {
        cb(null, generateStoredUploadFilename(file.originalname));
    },
});

const upload = multer({
    storage,

    limits: {
        fileSize: MAX_UPLOAD_FILE_SIZE_BYTES,
    },

    fileFilter: (_req, file, cb) => {
        if (file.mimetype !== "application/pdf") {
            return cb(new Error("Only PDF files are allowed"));
        }

        cb(null, true);
    },
});

const uploadSingleFile = upload.single("file");
const handleUploadMiddlewareError: RequestHandler = (req, res, next) => {
    uploadSingleFile(req, res, (error) => {
        const errorResponse = getUploadMiddlewareErrorResponse(error);
        if (errorResponse) {
            res.status(errorResponse.status).json({
                success: false,
                message: errorResponse.message,
            });
            return;
        }

        next(error);
    });
};

router.post(
    "/",
    authenticate,
    pdfUploadRateLimit,
    handleUploadMiddlewareError,
    async (req: AuthRequest, res) => {
        try {
            if (!req.file) {
                return res.status(400).json({
                    success: false,
                    message: "PDF file is required",
                });
            }
            let totalPages: number;
            try {
                const pdfBytes = fs.readFileSync(req.file.path);
                totalPages = await validatePdfContent(pdfBytes);
            } catch (validationError) {
                console.error("Uploaded file PDF validation failed:", validationError);
                const message =
                    validationError instanceof PdfPageLimitExceededError
                        ? "PDF exceeds the 200-page limit"
                        : "Uploaded file is not a valid PDF";
                try {
                    await removeUploadedFile(req.file.path, uploadDir);
                } catch (cleanupError: any) {
                    console.error("Failed to remove invalid uploaded file:", cleanupError);
                    return res.status(500).json({
                        success: false,
                        message: "Failed to clean up invalid upload",
                    });
                }

                return res.status(400).json({
                    success: false,
                    message,
                });
            }

            if (!req.user) {
                return res.status(401).json({
                    success: false,
                    message: "Authentication required",
                });
            }

            let uploadedFile;
            try {
                uploadedFile = await UploadedFile.create({
                    user_id: req.user.userId,
                    file_name: req.file.originalname,
                    file_path: req.file.path,
                    file_type: req.file.mimetype,
                    file_size: req.file.size,
                    total_pages: totalPages,
                });
            } catch (databaseError) {
                try {
                    await removeUploadedFile(req.file.path, uploadDir);
                } catch (cleanupError) {
                    console.error(
                        "Failed to remove upload after record creation failed:",
                        cleanupError,
                    );
                }
                throw databaseError;
            }

            return res.status(201).json({
                success: true,
                file: toPublicUploadedFile(uploadedFile),
            });
        } catch (error) {
            console.error("File upload error:", error);

            return res.status(500).json({
                success: false,
                message: "File upload failed",
            });
        }
    }
);

export default router;
