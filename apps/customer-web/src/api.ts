export const API_BASE_URL = (
    import.meta.env?.VITE_API_BASE_URL || "http://localhost:5000"
).replace(/\/+$/, "");
const API_ROOT_URL = `${API_BASE_URL}/api`;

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
