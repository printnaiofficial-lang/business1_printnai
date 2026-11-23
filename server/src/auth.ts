import "dotenv/config";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
const JWT_SECRET: string = (() => {
    const secret = process.env.JWT_SECRET;

    if (!secret || secret.length < 32) {
        throw new Error(
            "JWT_SECRET must be configured with at least 32 characters"
        );
    }

    return secret;
})();

export async function hashPassword(password: string): Promise<string> {
    return bcrypt.hash(password, 10);
}

export async function comparePassword(
    password: string,
    passwordHash: string
): Promise<boolean> {
    return bcrypt.compare(password, passwordHash);
}

export function createToken(userId: string, role: string): string {
    return jwt.sign(
        { userId, role },
        JWT_SECRET,
        { expiresIn: "15m" }
    );
}
export function createOwnerVerificationToken(userId: string): string {
    return jwt.sign(
        {
            userId,
            role: "shop_owner",
            purpose: "owner_verification",
        },
        JWT_SECRET,
        { expiresIn: "5m" }
    );
}

export function verifyOwnerVerificationToken(
    token: string,
    userId: string
): boolean {
    try {
        const decoded = jwt.verify(token, JWT_SECRET);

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