import { createHash } from "node:crypto";
import type { Request, RequestHandler } from "express";
import { SharedRateLimit } from "../models/SharedRateLimit.js";

type Rule = { limit: number; windowMs: number; key: (req: Request) => string };

async function consume(key: string, limit: number, windowMs: number, now: number): Promise<boolean> {
    const start = Math.floor(now / windowMs) * windowMs;
    const id = createHash("sha256").update(`${key}\0${start}`).digest("hex");
    try {
        const value = await SharedRateLimit.findOneAndUpdate(
            { key: id },
            { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(start + windowMs * 2) } },
            { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
        ).select("count").maxTimeMS(5000);
        return (value?.count ?? limit + 1) <= limit;
    } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === 11000) {
            return consume(key, limit, windowMs, now);
        }
        throw error;
    }
}

export function createSharedPasswordResetRateLimit(rules: Rule[]): RequestHandler {
    return (req, res, next) => {
        void (async () => {
            for (const rule of rules) {
                if (!(await consume(rule.key(req), rule.limit, rule.windowMs, Date.now()))) {
                    res.status(429).set("Retry-After", String(Math.max(1, Math.ceil(rule.windowMs / 1000)))).json({ success: false, message: "Too many requests. Please try again later." });
                    return;
                }
            }
            next();
        })().catch(() => res.status(503).json({ success: false, message: "Password reset is temporarily unavailable." }));
    };
}
