import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

const JWT_ALGORITHM = "HS256" as const;
const JWT_SECRET_ERROR =
    "JWT_SECRET must be a non-placeholder hexadecimal, Base64, or Base64URL secret containing at least 32 decoded bytes.";

function decodeSecretMaterial(secret: string): Buffer | undefined {
    if (/^(?:[0-9a-f]{2})+$/i.test(secret)) {
        const material = Buffer.from(secret, "hex");
        if (material.toString("hex") === secret.toLowerCase()) {
            return material;
        }
    }

    if (/^[A-Za-z0-9_-]+$/.test(secret)) {
        const material = Buffer.from(secret, "base64url");
        if (material.toString("base64url") === secret) {
            return material;
        }
    }

    if (
        /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
            secret
        )
    ) {
        const material = Buffer.from(secret, "base64");
        if (material.toString("base64") === secret) {
            return material;
        }
    }

    return undefined;
}

export function assertValidJwtSecret(
    secret: string | undefined
): asserts secret is string {
    const normalized = secret?.trim().toLowerCase();
    const isPlaceholder =
        !normalized ||
        normalized === "secret" ||
        normalized.includes("example") ||
        normalized.includes("placeholder") ||
        normalized.includes("change-me") ||
        /your[-_ ]?secret/.test(normalized) ||
        normalized.startsWith("<") ||
        normalized.includes("replace-with");

    if (!secret || secret.trim() !== secret || isPlaceholder) {
        throw new Error(
            JWT_SECRET_ERROR
        );
    }

    // Randomness must be guaranteed by secret generation and deployment;
    // byte statistics cannot establish it.
    const material = decodeSecretMaterial(secret);
    if (!material || material.byteLength < 32) {
        throw new Error(JWT_SECRET_ERROR);
    }
}

const configuredSecret = process.env.JWT_SECRET;
assertValidJwtSecret(configuredSecret);
const JWT_SECRET = configuredSecret;

export async function hashPassword(password: string): Promise<string> {
    return bcrypt.hash(password, 10);
}

export async function comparePassword(
    password: string,
    passwordHash: string
): Promise<boolean> {
    return bcrypt.compare(password, passwordHash);
}

export function createToken(
    userId: string,
    role: string,
    tokenVersion = 0
): string {
    return jwt.sign(
        {
            userId,
            role,
            ...(tokenVersion > 0 ? { tokenVersion } : {}),
        },
        JWT_SECRET,
        { algorithm: JWT_ALGORITHM, expiresIn: "15m" }
    );
}

export function verifyJwt(
    token: string
): string | jwt.JwtPayload {
    const decoded = jwt.verify(token, JWT_SECRET, {
        algorithms: [JWT_ALGORITHM],
    });
    if (
        typeof decoded === "string" ||
        typeof decoded.exp !== "number" ||
        !Number.isFinite(decoded.exp)
    ) {
        throw new Error("JWT expiration claim is required");
    }

    return decoded;
}

export function createOwnerVerificationToken(userId: string): string {
    return jwt.sign(
        {
            userId,
            role: "shop_owner",
            purpose: "owner_verification",
        },
        JWT_SECRET,
        { algorithm: JWT_ALGORITHM, expiresIn: "5m" }
    );
}

export function verifyOwnerVerificationToken(
    token: string,
    userId: string
): boolean {
    try {
        const decoded = jwt.verify(token, JWT_SECRET, {
            algorithms: [JWT_ALGORITHM],
        });

        if (typeof decoded === "string") {
            return false;
        }

        return (
            decoded.userId === userId &&
            decoded.role === "shop_owner" &&
            decoded.purpose === "owner_verification"
        );
    } catch {
        return false;
    }
}