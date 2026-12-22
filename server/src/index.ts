const TEST_MONGODB_URI =
    "mongodb://127.0.0.1:27018/printnai_security_test";

// Keep local development easy to start without weakening staging/production
// configuration checks, which still require an explicit NODE_ENV.
if (
    process.env.npm_lifecycle_event === "dev" &&
    !process.env.NODE_ENV
) {
    process.env.NODE_ENV = "development";
}

const TEST_FORBIDDEN_ENVIRONMENT_VARIABLES = [
    "DATABASE_URL",
    "DB_URI",
    "DB_URL",
    "MONGO_URL",
    "MONGO_URI",
    "MONGODB_URL",
    "MONGO_CONNECTION_STRING",
    "DOTENV_CONFIG_PATH",
    "NODE_OPTIONS",
];

function isSecurityTestStartupRequested(): boolean {
    return (
        process.env.SECURITY_TEST_ENABLED !== undefined ||
        process.env.NODE_ENV === "test"
    );
}

function validateSecurityTestEnvironment(): void {
    if (
        process.env.SECURITY_TEST_ENABLED !== "true" ||
        process.env.NODE_ENV !== "test"
    ) {
        throw new Error(
            "Security-test startup requires SECURITY_TEST_ENABLED=true and NODE_ENV=test."
        );
    }

    if (process.env.MONGODB_URI !== TEST_MONGODB_URI) {
        throw new Error(
            "Security-test startup requires the exact isolated MongoDB URI."
        );
    }

    if (
        process.env.PORT !== "4101" ||
        process.env.HOST !== "127.0.0.1"
    ) {
        throw new Error(
            "Security-test startup requires HOST=127.0.0.1 and PORT=4101."
        );
    }

    for (const name of TEST_FORBIDDEN_ENVIRONMENT_VARIABLES) {
        if (process.env[name] !== undefined) {
            throw new Error(
                `Security-test startup does not permit ${name}.`
            );
        }
    }
}

async function start(): Promise<void> {
    if (isSecurityTestStartupRequested()) {
        validateSecurityTestEnvironment();

        const { default: mongoose } = await import("mongoose");
        mongoose.set("autoIndex", false);
    } else {
        const { default: dotenv } = await import("dotenv");
        dotenv.config();

        if (isSecurityTestStartupRequested()) {
            throw new Error(
                "Security-test mode must be explicitly activated before dotenv loading."
            );
        }
    }

    await import("./app.js");
}

void start().catch((error: unknown) => {
    if (error instanceof Error) {
        const safeMessage = error.message
            .replace(
                /mongodb(?:\+srv)?:\/\/[^\s"'`]+/gi,
                "[REDACTED_MONGODB_URI]"
            )
            .replace(
                /\b(Bearer\s+)[A-Za-z0-9._~-]+/gi,
                "$1[REDACTED]"
            )
            .replace(
                /\b(password|secret|token|api[_-]?key)\s*[:=]\s*[^,\s;]+/gi,
                "$1=[REDACTED]"
            );

        console.error("PrintNAI startup failed:", {
            errorName: error.name,
            message: safeMessage,
        });
    } else {
        console.error("PrintNAI startup failed with a non-Error value.");
    }

    process.exit(1);
});
