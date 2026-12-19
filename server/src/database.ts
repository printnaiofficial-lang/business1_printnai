import mongoose from "mongoose";

const TEST_MONGODB_URI =
    "mongodb://127.0.0.1:27018/printnai_security_test";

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

const LOCAL_MONGODB_URI = "mongodb://127.0.0.1:27017/printnai";

type MongoConnector = (
    uri: string,
    options?: { autoIndex?: boolean; tls?: boolean }
) => Promise<unknown>;

type ConnectDatabaseDependencies = {
    env?: NodeJS.ProcessEnv;
    connect?: MongoConnector;
};

function getMongoUriRedactionValues(uri: string): Array<{
    value: string;
    replacement: string;
}> {
    const values: Array<{ value: string; replacement: string }> = [];
    const addValue = (value: string, replacement: string): void => {
        if (value) {
            values.push({ value, replacement });
        }
    };
    const addCredential = (value: string): void => {
        addValue(value, "[REDACTED_MONGODB_CREDENTIAL]");
        try {
            addValue(
                decodeURIComponent(value),
                "[REDACTED_MONGODB_CREDENTIAL]"
            );
        } catch (error) {
            if (!(error instanceof URIError)) {
                throw error;
            }
        }
    };

    const schemeEnd = uri.indexOf("://");
    const authorityStart = schemeEnd === -1 ? -1 : schemeEnd + 3;
    const pathStart = authorityStart === -1
        ? -1
        : uri.indexOf("/", authorityStart);
    const queryStart = uri.indexOf("?");
    const authorityEnd = [
        pathStart,
        queryStart,
        uri.indexOf("#"),
    ].filter((index) => index >= 0).sort((left, right) => left - right)[0]
        ?? uri.length;
    const authority = authorityStart === -1
        ? ""
        : uri.slice(authorityStart, authorityEnd);
    const atIndex = authority.lastIndexOf("@");
    const userInfo = atIndex === -1 ? "" : authority.slice(0, atIndex);
    const endpoint = atIndex === -1
        ? authority
        : authority.slice(atIndex + 1);

    if (userInfo) {
        const separator = userInfo.indexOf(":");
        const username = separator === -1
            ? userInfo
            : userInfo.slice(0, separator);
        const password = separator === -1
            ? ""
            : userInfo.slice(separator + 1);
        addCredential(username);
        addCredential(password);
    }

    for (const host of endpoint.split(",")) {
        addValue(host, "[REDACTED_MONGODB_ENDPOINT]");
    }

    if (pathStart >= 0) {
        const database = uri
            .slice(pathStart + 1)
            .split(/[/?#]/, 1)[0];
        addValue(database, "[REDACTED_MONGODB_DATABASE]");
    }

    if (queryStart >= 0) {
        const query = uri.slice(queryStart + 1).split("#", 1)[0];
        new URLSearchParams(query).forEach((value, name) => {
            if (
                /auth|user|pass|pwd|token|secret|credential|key/i.test(name)
            ) {
                addValue(value, "[REDACTED_MONGODB_CREDENTIAL]");
            }
        });
    }

    return values.sort((left, right) => right.value.length - left.value.length);
}

function getMongoUri(env: NodeJS.ProcessEnv): string {
    const securityTestRequested =
        env.SECURITY_TEST_ENABLED !== undefined ||
        env.NODE_ENV === "test";

    if (securityTestRequested) {
        if (
            env.SECURITY_TEST_ENABLED !== "true" ||
            env.NODE_ENV !== "test"
        ) {
            throw new Error(
                "Security-test database access requires explicit test-mode activation."
            );
        }

        if (env.MONGODB_URI !== TEST_MONGODB_URI) {
            throw new Error(
                "Security-test database access requires the exact isolated MongoDB URI."
            );
        }

        if (
            env.PORT !== "4101" ||
            env.HOST !== "127.0.0.1"
        ) {
            throw new Error(
                "Security-test database access requires HOST=127.0.0.1 and PORT=4101."
            );
        }

        for (const name of TEST_FORBIDDEN_ENVIRONMENT_VARIABLES) {
            if (env[name] !== undefined) {
                throw new Error(
                    `Security-test database access does not permit ${name}.`
                );
            }
        }

        return TEST_MONGODB_URI;
    }

    const environment = env.NODE_ENV;
    if (!environment || !environment.trim()) {
        throw new Error(
            "NODE_ENV must be explicitly set to development, staging, or production."
        );
    }
    if (
        environment !== "development" &&
        environment !== "staging" &&
        environment !== "production"
    ) {
        throw new Error(
            "Unsupported NODE_ENV for database configuration; expected development, staging, or production."
        );
    }

    const configuredUri = env.MONGODB_URI;
    if (configuredUri !== undefined) {
        const trimmedUri = configuredUri.trim();
        if (!trimmedUri) {
            throw new Error("MONGODB_URI must not be blank.");
        }
        return trimmedUri;
    }

    if (environment === "staging") {
        throw new Error("MONGODB_URI is required when NODE_ENV is staging.");
    }
    if (environment === "production") {
        throw new Error("MONGODB_URI is required when NODE_ENV is production.");
    }

    return LOCAL_MONGODB_URI;
}

function validateSecureMongoUri(uri: string): void {
    const queryStart = uri.indexOf("?");
    if (queryStart === -1) {
        return;
    }

    const query = uri.slice(queryStart + 1).split("#", 1)[0];
    let tlsSetting: boolean | undefined;
    let conflictingTlsSettings = false;
    let invalidTlsSettings = false;
    let disabledCertificateValidation = false;

    new URLSearchParams(query).forEach((value, name) => {
        const option = name.toLowerCase();
        const normalizedValue = value.trim().toLowerCase();

        if (option === "tls" || option === "ssl") {
            if (normalizedValue !== "true" && normalizedValue !== "false") {
                invalidTlsSettings = true;
                return;
            }

            const enabled = normalizedValue === "true";
            if (tlsSetting !== undefined && tlsSetting !== enabled) {
                conflictingTlsSettings = true;
            }
            tlsSetting = enabled;
            return;
        }

        if (
            (option === "tlsinsecure" && normalizedValue === "true") ||
            (option === "tlsallowinvalidcertificates" &&
                normalizedValue === "true") ||
            (option === "tlsallowinvalidhostnames" &&
                normalizedValue === "true") ||
            (option === "sslvalidate" && normalizedValue === "false")
        ) {
            disabledCertificateValidation = true;
        }
    });

    if (conflictingTlsSettings) {
        throw new Error(
            "MongoDB TLS and SSL options must not conflict in staging or production."
        );
    }
    if (invalidTlsSettings) {
        throw new Error(
            "MongoDB TLS and SSL options must be true or false in staging or production."
        );
    }
    if (tlsSetting === false) {
        throw new Error(
            "MONGODB_URI must not disable TLS in staging or production."
        );
    }
    if (disabledCertificateValidation) {
        throw new Error(
            "MONGODB_URI must not disable TLS certificate or hostname validation in staging or production."
        );
    }
}

export async function connectDatabase(
    dependencies: ConnectDatabaseDependencies = {}
): Promise<void> {
    const env = dependencies.env ?? process.env;
    const mongoUri = getMongoUri(env);
    const environment = env.NODE_ENV;
    if (environment === "staging" || environment === "production") {
        validateSecureMongoUri(mongoUri);
    }
    const connect = dependencies.connect ??
        ((uri: string, options?: { autoIndex?: boolean; tls?: boolean }) =>
            mongoose.connect(uri, options));

    try {
        const securityTestRequested =
            env.SECURITY_TEST_ENABLED !== undefined ||
            env.NODE_ENV === "test";

        if (securityTestRequested) {
            mongoose.set("autoIndex", false);
            await connect(mongoUri, { autoIndex: false });
        } else if (
            environment === "staging" ||
            environment === "production"
        ) {
            await connect(mongoUri, { tls: true });
        } else {
            await connect(mongoUri);
        }

        console.log("MongoDB connected successfully");
    } catch (error: unknown) {
        const redactionValues = getMongoUriRedactionValues(mongoUri);
        const sanitize = (value: string): string =>
            value
                .split(mongoUri)
                .join("[REDACTED_MONGODB_URI]")
                .replace(
                    /mongodb(?:\+srv)?:\/\/[^\s"'<>]+/gi,
                    "[REDACTED_MONGODB_URI]"
                )
                .replace(
                    /(\b[\w.-]*(?:username|user|password|passwd|pwd|token|secret|credentials?|auth(?:source|mechanism(?:properties)?)?|api[_-]?key|access[_-]?key|connection[_-]?(?:string|uri|url)|uri|url)[\w.-]*\b\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
                    "$1[REDACTED_MONGODB_CREDENTIAL]"
                );
        const sanitizeSensitiveValues = (value: string): string =>
            redactionValues.reduce(
                (sanitized, { value: sensitiveValue, replacement }) => {
                    if (sensitiveValue.length >= 3) {
                        return sanitized
                            .split(sensitiveValue)
                            .join(replacement);
                    }

                    const escapedValue = sensitiveValue.replace(
                        /[.*+?^${}()|[\]\\]/g,
                        "\\$&"
                    );
                    const token = new RegExp(
                        `(^|[^A-Za-z0-9_])${escapedValue}(?=$|[^A-Za-z0-9_])`,
                        "g"
                    );
                    return sanitized.replace(token, `$1${replacement}`);
                },
                sanitize(value)
            );
        const mongoError = error instanceof Error ? error : undefined;
        const errorCode =
            mongoError && "code" in mongoError
                ? mongoError.code
                : undefined;
        const cause =
            mongoError?.cause instanceof Error
                ? {
                      name: sanitizeSensitiveValues(mongoError.cause.name),
                      message: sanitizeSensitiveValues(
                          mongoError.cause.message
                      ),
                  }
                : undefined;

        console.error(
            "MongoDB connection failed:",
            JSON.stringify({
                name: sanitizeSensitiveValues(
                    mongoError?.name ?? typeof error
                ),
                code:
                    typeof errorCode === "string"
                        ? sanitizeSensitiveValues(errorCode)
                        : typeof errorCode === "number"
                          ? errorCode
                          : undefined,
                message: sanitizeSensitiveValues(
                    mongoError?.message ?? "Non-Error value thrown"
                ),
                cause,
            })
        );

        throw error;
    }
}