export const API_BASE_URL = (
    import.meta.env?.VITE_API_BASE_URL || "http://localhost:5000"
).replace(/\/+$/, "");
const API_ROOT_URL = `${API_BASE_URL}/api`;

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
