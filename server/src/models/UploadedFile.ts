import mongoose, { Document, Schema } from "mongoose";

export interface IUploadedFile extends Document {
    user_id: mongoose.Types.ObjectId;
    file_name: string;
    file_path: string;
    file_type: string;
    file_size: number;
    createdAt: Date;
    total_pages: number;
}

const uploadedFileSchema = new Schema<IUploadedFile>(
    {
        user_id: {
            type: Schema.Types.ObjectId,
            ref: "User",
            required: true,
            index: true,
        },

        file_name: {
            type: String,
            required: true,
            trim: true,
        },

        file_path: {
            type: String,
            required: true,
        },

        file_type: {
            type: String,
            required: true,
        },

        file_size: {
            type: Number,
            required: true,
            min: 0,
        },
        total_pages: {
            type: Number,
            required: true,
            min: 1,
        },
    },
    {
        collection: "uploaded_files",
        timestamps: {
            createdAt: true,
            updatedAt: false,
        },
    }
);

export const UploadedFile = mongoose.model<IUploadedFile>(
    "UploadedFile",
    uploadedFileSchema
);