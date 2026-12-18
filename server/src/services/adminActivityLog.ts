import mongoose, { type ClientSession } from "mongoose";
import {
    ADMIN_ACTIVITY_ACTIONS,
    AdminActivityLog,
    type AdminActivityAction,
    type AdminActivityTargetType,
} from "../models/AdminActivityLog.js";

type RecordAdminActivityInput = {
    adminId: string;
    action: AdminActivityAction;
    description: string;
    targetType?: AdminActivityTargetType;
    targetId?: string;
};

export async function recordAdminActivity(
    input: RecordAdminActivityInput,
    session?: ClientSession
): Promise<void> {
    if (!mongoose.Types.ObjectId.isValid(input.adminId)) {
        throw new Error("Invalid administrator ID for activity log");
    }

    if (
        !ADMIN_ACTIVITY_ACTIONS.some((action) => action === input.action) ||
        typeof input.description !== "string" ||
        !input.description.trim() ||
        input.description.trim().length > 240
    ) {
        throw new Error("Invalid administrator activity log data");
    }

    if (
        input.targetType !== undefined &&
        input.targetType !== "authentication" &&
        input.targetType !== "shop"
    ) {
        throw new Error("Invalid activity target type");
    }

    if (
        input.targetId !== undefined &&
        (!input.targetType || !mongoose.Types.ObjectId.isValid(input.targetId))
    ) {
        throw new Error("Invalid activity target ID");
    }

    const activityLog = new AdminActivityLog({
        adminId: new mongoose.Types.ObjectId(input.adminId),
        action: input.action,
        description: input.description.trim(),
        ...(input.targetType ? { targetType: input.targetType } : {}),
        ...(input.targetId
            ? { targetId: new mongoose.Types.ObjectId(input.targetId) }
            : {}),
    });
    await activityLog.save(session ? { session } : undefined);
}
