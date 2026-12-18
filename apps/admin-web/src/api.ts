export const API_BASE_URL = (
    import.meta.env.VITE_API_BASE_URL || "http://localhost:5000"
).replace(/\/+$/, "");
const API_ROOT_URL = `${API_BASE_URL}/api`;

export class AdminApiError extends Error {
    readonly status: number;

    constructor(message: string, status: number) {
        super(message);
        this.name = "AdminApiError";
        this.status = status;
    }
}

type AdminApiResponse = {
    success?: boolean;
    message?: string;
};

export async function adminFetch<T extends AdminApiResponse = AdminApiResponse>(
    endpoint: string,
    options: RequestInit = {}
): Promise<T> {
    const token = localStorage.getItem("adminToken");

    if (!token) {
        throw new AdminApiError("Admin authentication token not found", 401);
    }

    const response = await fetch(`${API_ROOT_URL}${endpoint}`, {
        ...options,
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
            ...options.headers,
        },
    });

    let data: T;
    try {
        data = (await response.json()) as T;
    } catch {
        throw new AdminApiError("The server returned an invalid response", response.status);
    }

    if (!response.ok || data.success === false) {
        throw new AdminApiError(data.message || "API request failed", response.status);
    }

    return data;
}
