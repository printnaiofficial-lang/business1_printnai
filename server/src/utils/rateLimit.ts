import { isIP } from "node:net";
import type { Request, RequestHandler } from "express";

export const MAX_RATE_LIMIT_KEYS = 10_000;

interface RateLimitBucket {
    windowStart: number;
    count: number;
}

export class FixedWindowRateLimitStore {
    private readonly buckets = new Map<string, RateLimitBucket>();

    constructor(
        private readonly limit: number,
        private readonly windowMs: number,
        private readonly maxKeys = MAX_RATE_LIMIT_KEYS
    ) {
        if (
            !Number.isInteger(limit) ||
            limit < 1 ||
            !Number.isFinite(windowMs) ||
            windowMs < 1 ||
            !Number.isInteger(maxKeys) ||
            maxKeys < 1
        ) {
            throw new Error("Invalid rate limit configuration");
        }
    }

    check(key: string, now: number): {
        allowed: boolean;
        retryAfterSeconds: number;
    } {
        const bucket = this.getBucket(key, now);
        if (!bucket) {
            return {
                allowed: false,
                retryAfterSeconds: Math.max(1, Math.ceil(this.windowMs / 1000)),
            };
        }

        return {
            allowed: bucket.count < this.limit,
            retryAfterSeconds: Math.max(
                1,
                Math.ceil(
                    (bucket.windowStart + this.windowMs - now) / 1000
                )
            ),
        };
    }

    consume(key: string, now: number): boolean {
        const bucket = this.getBucket(key, now);
        if (!bucket || bucket.count >= this.limit) {
            return false;
        }

        bucket.count += 1;
        return true;
    }

    record(key: string, now: number): boolean {
        const bucket = this.getBucket(key, now);
        if (!bucket) {
            return false;
        }

        bucket.count = Math.min(this.limit, bucket.count + 1);
        return true;
    }

    private getBucket(key: string, now: number): RateLimitBucket | null {
        const windowStart = Math.floor(now / this.windowMs) * this.windowMs;
        const existing = this.buckets.get(key);
        if (existing) {
            if (existing.windowStart !== windowStart) {
                existing.windowStart = windowStart;
                existing.count = 0;
            }
            return existing;
        }

        if (this.buckets.size >= this.maxKeys) {
            for (const [storedKey, bucket] of this.buckets) {
                if (bucket.windowStart + this.windowMs <= now) {
                    this.buckets.delete(storedKey);
                }
            }

            if (this.buckets.size >= this.maxKeys) {
                return null;
            }
        }

        const bucket = { windowStart, count: 0 };
        this.buckets.set(key, bucket);
        return bucket;
    }
}

export interface RateLimitRule {
    limit: number;
    windowMs: number;
    key(req: Request): string;
}

export interface RateLimitOptions {
    now?: () => number;
    maxKeys?: number;
}

function sendRateLimitResponse(
    res: Parameters<RequestHandler>[1],
    retryAfterSeconds: number
): void {
    res
        .status(429)
        .set("Retry-After", String(retryAfterSeconds))
        .json({
            success: false,
            message: "Too many requests. Please try again later.",
        });
}

export function createRateLimitMiddleware(
    rules: RateLimitRule[],
    options: RateLimitOptions = {}
): RequestHandler {
    if (rules.length === 0) {
        throw new Error("At least one rate limit rule is required");
    }

    const now = options.now ?? Date.now;
    const stores = rules.map(
        (rule) =>
            new FixedWindowRateLimitStore(
                rule.limit,
                rule.windowMs,
                options.maxKeys
            )
    );

    return (req, res, next) => {
        const currentTime = now();
        const decisions = rules.map((rule, index) => ({
            key: rule.key(req),
            store: stores[index],
        }));
        const checks = decisions.map(({ key, store }) =>
            store.check(key, currentTime)
        );
        const denied = checks.find((check) => !check.allowed);
        if (denied) {
            sendRateLimitResponse(res, denied.retryAfterSeconds);
            return;
        }

        for (const { key, store } of decisions) {
            if (!store.consume(key, currentTime)) {
                sendRateLimitResponse(res, 1);
                return;
            }
        }

        next();
    };
}

export interface FailureOnlyRateLimit {
    middleware: RequestHandler;
    recordFailure(req: Request): void;
}

export function createFailureOnlyRateLimit(
    rule: RateLimitRule,
    options: RateLimitOptions = {}
): FailureOnlyRateLimit {
    const now = options.now ?? Date.now;
    const store = new FixedWindowRateLimitStore(
        rule.limit,
        rule.windowMs,
        options.maxKeys
    );

    return {
        middleware: (req, res, next) => {
            const decision = store.check(rule.key(req), now());
            if (!decision.allowed) {
                sendRateLimitResponse(res, decision.retryAfterSeconds);
                return;
            }

            next();
        },
        recordFailure: (req) => {
            if (!store.record(rule.key(req), now())) {
                throw new Error("Failed authentication counter is unavailable");
            }
        },
    };
}

export function clientIpKey(value: unknown): string {
    if (typeof value !== "string") {
        return "ip:unknown";
    }

    const address = value.trim();
    if (!address || isIP(address) === 0) {
        return "ip:unknown";
    }

    const mappedIpv4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
    return `ip:${(mappedIpv4?.[1] ?? address).toLowerCase()}`;
}

export function requestIpKey(req: Request): string {
    return clientIpKey(req.ip);
}

interface AuthenticatedRequest extends Request {
    user?: {
        userId?: unknown;
    };
}

export function authenticatedUserKey(req: Request): string {
    const userId = (req as AuthenticatedRequest).user?.userId;
    return typeof userId === "string" && userId
        ? `user:${userId}`
        : "user:unknown";
}

export function authenticatedUserAndIpKey(req: Request): string {
    return `${authenticatedUserKey(req)}|${requestIpKey(req)}`;
}
