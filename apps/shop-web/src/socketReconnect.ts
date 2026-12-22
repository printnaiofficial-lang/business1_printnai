export interface ManagedSocket {
    auth: unknown;
    connect(): void;
    disconnect(): void;
    on(event: string, listener: (...args: any[]) => void): unknown;
    off(event: string, listener: (...args: any[]) => void): unknown;
}

export interface SocketRetryScheduler {
    setTimeout(callback: () => void, delayMs: number): unknown;
    clearTimeout(handle: unknown): void;
}

export interface ShopRealtimeSocket extends ManagedSocket {
    emit(event: string, ...args: unknown[]): unknown;
}

const DEFAULT_BASE_DELAY_MS = 1000;
const DEFAULT_MAX_DELAY_MS = 30_000;
const PERMANENT_AUTH_ERROR = /authentication required|invalid or expired token/i;

const systemScheduler: SocketRetryScheduler = {
    setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function bindShopRealtimeSocket(
    socket: ShopRealtimeSocket,
    refreshOrders: () => void
): () => void {
    const handleConnect = () => { socket.emit("join:shop"); };
    const handlePaymentClaim = () => { refreshOrders(); };
    const handleStatusUpdate = () => { refreshOrders(); };
    socket.on("connect", handleConnect);
    socket.on("order:payment-claim-submitted", handlePaymentClaim);
    socket.on("order:status-updated", handleStatusUpdate);
    return () => {
        socket.off("connect", handleConnect);
        socket.off("order:payment-claim-submitted", handlePaymentClaim);
        socket.off("order:status-updated", handleStatusUpdate);
    };
}

export function manageSocketReconnection(
    socket: ManagedSocket,
    getToken: () => string,
    options: {
        scheduler?: SocketRetryScheduler;
        baseDelayMs?: number;
        maxDelayMs?: number;
        onAuthenticationRejected?: () => void;
    } = {}
): () => void {
    const scheduler = options.scheduler ?? systemScheduler;
    const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
    const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
    let disposed = false;
    let retryTimer: unknown;
    let retryAttempt = 0;
    let rejectedToken: string | undefined;

    const clearRetry = () => {
        if (retryTimer !== undefined) scheduler.clearTimeout(retryTimer);
        retryTimer = undefined;
    };

    const scheduleRetry = () => {
        if (disposed || retryTimer !== undefined) return;
        const token = getToken();
        if (!token || token === rejectedToken) return;

        const delayMs = Math.min(baseDelayMs * 2 ** retryAttempt, maxDelayMs);
        retryAttempt = Math.min(retryAttempt + 1, Math.ceil(Math.log2(maxDelayMs / baseDelayMs)));
        retryTimer = scheduler.setTimeout(() => {
            retryTimer = undefined;
            if (disposed) return;
            const currentToken = getToken();
            if (!currentToken || currentToken === rejectedToken) return;
            socket.auth = (callback: (data: { token: string }) => void) => {
                callback({ token: currentToken });
            };
            socket.connect();
        }, delayMs);
    };

    const handleConnect = () => {
        clearRetry();
        retryAttempt = 0;
        rejectedToken = undefined;
    };

    const handleDisconnect = (reason: string) => {
        if (reason !== "io client disconnect") scheduleRetry();
    };

    const handleConnectError = (error: { message?: unknown }) => {
        const message = typeof error?.message === "string" ? error.message : "";
        if (PERMANENT_AUTH_ERROR.test(message)) {
            rejectedToken = getToken();
            clearRetry();
            options.onAuthenticationRejected?.();
            return;
        }
        scheduleRetry();
    };

    socket.auth = (callback: (data: { token: string }) => void) => {
        callback({ token: getToken() });
    };
    socket.on("connect", handleConnect);
    socket.on("disconnect", handleDisconnect);
    socket.on("connect_error", handleConnectError);

    return () => {
        disposed = true;
        clearRetry();
        socket.off("connect", handleConnect);
        socket.off("disconnect", handleDisconnect);
        socket.off("connect_error", handleConnectError);
        socket.disconnect();
    };
}
