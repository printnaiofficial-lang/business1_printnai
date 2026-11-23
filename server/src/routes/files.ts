import { PDFDocument } from "pdf-lib";
import { UploadedFile } from "../models/UploadedFile.js";
import { Router } from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import { authenticate } from "../middleware/auth.js";
import type { AuthRequest } from "../middleware/auth.js";

const router = Router();
const uploadDir = path.resolve("uploads");

if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
        cb(null, uploadDir);
    },

    filename: (_req, file, cb) => {
        const uniqueName = `${Date.now()}-${file.originalname}`;
        cb(null, uniqueName);
    },
});

const upload = multer({
    storage,

    limits: {
        fileSize: 20 * 1024 * 1024,
    },

    fileFilter: (_req, file, cb) => {
        if (file.mimetype !== "application/pdf") {
            return cb(new Error("Only PDF files are allowed"));
        }

        cb(null, true);
    },
});

router.post(
    "/",
    authenticate,
    upload.single("file"),
    async (req: AuthRequest, res) => {
        try {
            if (!req.file) {
                return res.status(400).json({
                    success: false,
                    message: "PDF file is required",
                });
            }
            const pdfBytes = fs.readFileSync(req.file.path);
            const pdfDocument = await PDFDocument.load(pdfBytes);
            const totalPages = pdfDocument.getPageCount();

            if (!req.user) {
                return res.status(401).json({
                    success: false,
                    message: "Authentication required",
                });
            }

            const uploadedFile = await UploadedFile.create({
                user_id: req.user.userId,
                file_name: req.file.originalname,
                file_path: req.file.path,
                file_type: req.file.mimetype,
                file_size: req.file.size,
                total_pages: totalPages,
            });

            return res.status(201).json({
                success: true,
                file: {
                    id: uploadedFile._id,
                    fileName: uploadedFile.file_name,
                    filePath: uploadedFile.file_path,
                    fileType: uploadedFile.file_type,
                    fileSize: uploadedFile.file_size,
                    totalPages: uploadedFile.total_pages,
                },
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