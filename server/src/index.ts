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
    const sanitize = (value: string): string =>
        value
            .replace(
                /(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql):\/\/[^\s"'<>]+/gi,
                "[REDACTED_CONNECTION_STRING]"
            )
            .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]")
            .replace(
                /((?:password|passwd|pwd|jwt[_ -]?secret|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|token|secret|mongodb[_ -]?uri)\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&]+)/gi,
                "$1[REDACTED]"
            )
            .replace(/\b(?:re|sk_live|pk_live|rk_live)_[A-Za-z0-9_-]{8,}\b/gi, "[REDACTED_API_KEY]")
            .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[REDACTED_JWT]")
            .slice(0, 2000);
    const errorName =
        error instanceof Error && error.name.trim()
            ? sanitize(error.name)
            : "UnknownError";
    const errorMessage =
        error instanceof Error
            ? error.message
            : typeof error === "string"
              ? error
              : "Unknown startup error.";

    console.error("Failed to initialize PrintNAI server.", {
        errorName,
        message: sanitize(errorMessage),
    });
    process.exit(1);
});
