import type { RequestHandler } from "express";
import type { CorsOptions } from "cors";
import type { ServerOptions } from "socket.io";

export function parseCorsAllowedOrigins(
    value: string | undefined,
    environment = process.env.NODE_ENV
): string[] {
    const origins = (value ?? "")
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean);

    for (const origin of origins) {
        if (origin.includes("*")) {
            throw new Error(
                "CORS_ALLOWED_ORIGINS must not contain wildcard origins"
            );
        }

        let parsedOrigin: URL;
        try {
            parsedOrigin = new URL(origin);
        } catch {
            throw new Error(
                "CORS_ALLOWED_ORIGINS must contain exact HTTP or HTTPS origins"
            );
        }

        if (
            (parsedOrigin.protocol !== "http:" &&
                parsedOrigin.protocol !== "https:") ||
            parsedOrigin.origin !== origin
        ) {
            throw new Error(
                "CORS_ALLOWED_ORIGINS must contain exact HTTP or HTTPS origins"
            );
        }

        if (
            (environment === "staging" || environment === "production") &&
            parsedOrigin.protocol !== "https:"
        ) {
            throw new Error(
                "CORS_ALLOWED_ORIGINS must use HTTPS in staging and production"
            );
        }
    }

    return [...new Set(origins)];
}

export function isAllowedRequestOrigin(
    origin: string | undefined,
    allowedOrigins: readonly string[]
): boolean {
    return origin === undefined || allowedOrigins.includes(origin);
}

export function createExpressOriginGuard(
    allowedOrigins: readonly string[]
): RequestHandler {
    return (req, res, next) => {
        const origin = req.get("Origin");
        if (!isAllowedRequestOrigin(origin, allowedOrigins)) {
            res.status(403).json({
                success: false,
                message: "Origin is not allowed",
            });
            return;
        }

        next();
    };
}

export function createExpressCorsOptions(
    allowedOrigins: readonly string[]
): CorsOptions {
    return {
        origin: (origin, callback) => {
            callback(
                null,
                typeof origin === "string" &&
                    allowedOrigins.includes(origin)
            );
        },
        methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
        allowedHeaders: [
            "Authorization",
            "Content-Type",
            "Idempotency-Key",
            "x-owner-verification",
        ],
        credentials: false,
    };
}

export function createSocketOriginOptions(
    allowedOrigins: readonly string[]
): Pick<Partial<ServerOptions>, "cors" | "allowRequest"> {
    return {
        cors: {
            origin: (origin, callback) => {
                callback(
                    null,
                    typeof origin === "string" &&
                        allowedOrigins.includes(origin)
                );
            },
            methods: ["GET", "POST"],
            credentials: false,
        },
        allowRequest: (request, callback) => {
            callback(
                null,
                isAllowedRequestOrigin(
                    request.headers.origin,
                    allowedOrigins
                )
            );
        },
    };
}
