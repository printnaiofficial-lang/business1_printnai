export const API_BASE_URL = (
    import.meta.env?.VITE_API_BASE_URL || "http://localhost:5000"
).replace(/\/+$/, "");
const API_ROOT_URL = `${API_BASE_URL}/api`;

export type SavedSessionStatus = "valid" | "invalid" | "unavailable";

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function requireCustomerToken(response: unknown): string {
    if (!isRecord(response) || !isRecord(response.user)) {
        throw new Error("PrintNAI returned an invalid sign-in response.");
    }

    if (response.user.role !== "customer") {
        throw new Error("This account cannot sign in to Customer Web.");
    }

    if (typeof response.token !== "string" || !response.token) {
        throw new Error("PrintNAI did not return a sign-in token.");
    }

    return response.token;
}

export async function checkSavedSession(
    token: string,
    fetchSession: typeof fetch = fetch
): Promise<SavedSessionStatus> {
    try {
        const response = await fetchSession(`${API_ROOT_URL}/auth/me`, {
            method: "GET",
            headers: {
                Authorization: `Bearer ${token}`,
            },
        });

        if (response.status === 401 || response.status === 404) {
            return "invalid";
        }

        if (!response.ok) {
            return "unavailable";
        }

        const data = await response.json();
        if (!isRecord(data) || !isRecord(data.user)) {
            return "unavailable";
        }

        if (typeof data.user.role !== "string") {
            return "unavailable";
        }

        if (data.user.role !== "customer") {
            return "invalid";
        }

        return data.success === true ? "valid" : "unavailable";
    } catch {
        return "unavailable";
    }
}

export async function apiRequest(
    endpoint: string,
    options: RequestInit = {}
) {
    const token = localStorage.getItem("printnai_token");

    const response = await fetch(`${API_ROOT_URL}${endpoint}`, {
        ...options,
        headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(options.headers || {}),
        },
    });

    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.message || "Something went wrong");
    }

    return data;
}

export async function login(email: string, password: string) {
    return apiRequest("/auth/login", {
        method: "POST",
        body: JSON.stringify({
            email,
            password,
        }),
    });
}

export async function registerCustomer(
    name: string,
    email: string,
    password: string
) {
    return apiRequest("/auth/register-customer", {
        method: "POST",
        body: JSON.stringify({
            name,
            email,
            password,
        }),
    });
}

export async function loginWithGoogle(credential: string) {
    return apiRequest("/auth/google/customer", {
        method: "POST",
        body: JSON.stringify({ credential }),
    });
}

export async function getCustomerGoogleLinkStatus(): Promise<boolean> {
    const response = await apiRequest("/auth/me");
    if (
        !isRecord(response) ||
        response.success !== true ||
        !isRecord(response.user) ||
        response.user.role !== "customer" ||
        typeof response.user.googleLinked !== "boolean"
    ) {
        throw new Error("Unable to load Google account status.");
    }

    return response.user.googleLinked;
}

export async function linkGoogleCustomer(credential: string) {
    return apiRequest("/auth/google/customer/link", {
        method: "POST",
        body: JSON.stringify({ credential }),
    });
}

async function publicAuthRequest(endpoint: string, body: unknown) {
    const response = await fetch(`${API_ROOT_URL}${endpoint}`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
    });

    let data: unknown;
    try {
        data = await response.json();
    } catch {
        throw new Error("PrintNAI returned an invalid response.");
    }

    if (!response.ok) {
        const message =
            isRecord(data) && typeof data.message === "string"
                ? data.message
                : "Password reset request failed.";
        throw new Error(message);
    }

    return data;
}

export async function requestPasswordReset(email: string) {
    return publicAuthRequest("/auth/forgot-password", { email });
}

export async function verifyPasswordResetCode(
    email: string,
    code: string
): Promise<string> {
    const response = await publicAuthRequest("/auth/verify-reset-code", {
        email,
        code,
    });
    if (
        !isRecord(response) ||
        response.success !== true ||
        typeof response.resetToken !== "string" ||
        !/^[A-Za-z0-9_-]{43}$/.test(response.resetToken)
    ) {
        throw new Error("PrintNAI returned an invalid reset authorization.");
    }

    return response.resetToken;
}

export async function resetCustomerPassword(
    resetToken: string,
    password: string
) {
    return publicAuthRequest("/auth/reset-password", {
        resetToken,
        password,
    });
}

export async function createCustomerOrder(
    order: Record<string, unknown>,
    idempotencyKey: string
) {
    return apiRequest("/orders", {
        method: "POST",
        headers: {
            "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(order),
    });
}
