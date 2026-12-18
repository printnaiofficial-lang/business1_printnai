import type { RequestHandler } from "express";

export const securityHeaders: RequestHandler = (req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");

    if (req.path.startsWith("/api/")) {
        res.setHeader("Cache-Control", "no-store");
    }

    next();
};
