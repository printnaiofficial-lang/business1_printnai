export type OrderSynchronizationRecord = {
    id: string;
};

export type OrderUpdate = {
    orderId: string;
    status?: string;
    finalPrice?: number;
    final_price?: number;
    estimatedTimeMinutes?: number | null;
    estimated_time_minutes?: number | null;
    estimateStatus?: "pending" | "sent";
    estimate_status?: "pending" | "sent";
    estimateNote?: string;
    estimate_note?: string;
    paymentStatus?: "not_submitted" | "pending_verification" | "verified" | "rejected";
    paymentRejectionReason?: string;
};

export type SynchronizationState = { inFlight: boolean; followUpQueued?: boolean };
export type RevisionState = {
    revision: number;
    followUpQueued: boolean;
    followUpUsed: boolean;
};

export function beginSynchronization(state: SynchronizationState): boolean {
    if (state.inFlight) {
        state.followUpQueued = true;
        return false;
    }
    state.inFlight = true;
    return true;
}

export function finishSynchronization(state: SynchronizationState): void {
    state.inFlight = false;
}

export function consumeSynchronizationFollowUp(state: SynchronizationState): boolean {
    if (state.inFlight || !state.followUpQueued) return false;
    state.followUpQueued = false;
    return true;
}

export function markSocketRevision(
    state: RevisionState,
    synchronizationInFlight: boolean
): number {
    state.revision += 1;
    if (synchronizationInFlight) {
        state.followUpQueued = true;
    } else {
        state.followUpQueued = false;
        state.followUpUsed = false;
    }
    return state.revision;
}

export function captureRevision(state: RevisionState): number {
    return state.revision;
}

export function isRevisionCurrent(
    state: RevisionState,
    capturedRevision: number
): boolean {
    return state.revision === capturedRevision;
}

export function consumeFollowUp(state: RevisionState): boolean {
    if (!state.followUpQueued) {
        return false;
    }
    state.followUpQueued = false;
    state.followUpUsed = true;
    return true;
}

export function normalizeOrders(
    orders: Array<Record<string, unknown>>
): OrderSynchronizationRecord[] {
    return orders.map((order) => {
        const record = order as Record<string, unknown>;
        const finalPrice =
            record.finalPrice ?? record.final_price ?? undefined;
        const estimatedTimeMinutes =
            record.estimatedTimeMinutes !== undefined
                ? record.estimatedTimeMinutes
                : record.estimated_time_minutes ?? null;

        return {
            ...record,
            id: String(record.id ?? record._id ?? ""),
            finalPrice,
            estimatedTimeMinutes,
            estimateStatus:
                record.estimateStatus ?? record.estimate_status,
            estimateNote: record.estimateNote ?? record.estimate_note,
            paymentQrUrl: record.paymentQrUrl ?? record.payment_qr_url ?? "",
            paymentUpiId: record.paymentUpiId ?? record.payment_upi_id ?? "",
            paymentStatus:
                record.paymentStatus ?? record.payment_status ?? "not_submitted",
            paymentUtr: record.paymentUtr ?? record.payment_utr ?? "",
        };
    });
}

export function mergeOrderUpdate<
    T extends { id: string },
>(order: T, update: OrderUpdate): T {
    const finalPrice = update.finalPrice ?? update.final_price;
    const estimatedTime =
        update.estimatedTimeMinutes !== undefined
            ? update.estimatedTimeMinutes
            : update.estimated_time_minutes;
    const estimateStatus =
        update.estimateStatus ?? update.estimate_status;
    const estimateNote =
        update.estimateNote ?? update.estimate_note;

    const merged = {
        ...order,
        ...(update.status !== undefined ? { status: update.status } : {}),
        ...(update.paymentStatus !== undefined
            ? { paymentStatus: update.paymentStatus }
            : {}),
        ...(update.paymentRejectionReason !== undefined
            ? { paymentRejectionReason: update.paymentRejectionReason }
            : {}),
        ...(finalPrice !== undefined ? { finalPrice } : {}),
        ...(estimatedTime !== undefined
            ? { estimatedTimeMinutes: estimatedTime }
            : {}),
        ...(estimateStatus !== undefined
            ? { estimateStatus }
            : {}),
        ...(estimateNote !== undefined
            ? { estimateNote }
            : {}),
    } as T;

    return mergeIfChanged(order, merged);
}

export function mergeIfChanged<T>(current: T, updated: T): T {
    return structurallyEqual(current, updated) ? current : updated;
}

export function mergeOrdersWithUpdate<
    T extends { id: string },
>(current: readonly T[], update: OrderUpdate): T[] {
    let changed = false;
    const merged = current.map((order) => {
        if (String(order.id) !== String(update.orderId)) {
            return order;
        }

        const next = mergeOrderUpdate(order, update);
        if (next !== order) {
            changed = true;
        }
        return next;
    });

    return changed ? [...merged] : (current as T[]);
}

export function ordersEqual(
    current: readonly unknown[],
    updated: readonly unknown[]
): boolean {
    return structurallyEqual(current, updated);
}

export function reconcileOrders<T extends { id: string }>(
    current: readonly T[],
    refreshed: readonly T[]
): T[] {
    if (ordersEqual(current, refreshed)) return current as T[];
    return refreshed.map((next) => {
        const previous = current.find((order) => order.id === next.id);
        return previous ? mergeIfChanged(previous, next) : next;
    });
}

export function reconcileSelectedOrder<T extends { id: string }>(
    selected: T | null,
    refreshedOrders: readonly T[]
): T | null {
    if (!selected) return null;
    const latest = refreshedOrders.find((order) => order.id === selected.id);
    if (latest) return mergeIfChanged(selected, latest);
    return null;
}

export function structurallyEqual(
    left: unknown,
    right: unknown
): boolean {
    if (Object.is(left, right)) {
        return true;
    }
    if (
        typeof left !== "object" ||
        left === null ||
        typeof right !== "object" ||
        right === null
    ) {
        return false;
    }
    if (Array.isArray(left) || Array.isArray(right)) {
        if (!Array.isArray(left) || !Array.isArray(right) ||
            left.length !== right.length) {
            return false;
        }
        return left.every((value, index) =>
            structurallyEqual(value, right[index])
        );
    }

    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord).sort();
    const rightKeys = Object.keys(rightRecord).sort();
    if (!structurallyEqual(leftKeys, rightKeys)) {
        return false;
    }
    return leftKeys.every((key) =>
        structurallyEqual(leftRecord[key], rightRecord[key])
    );
}

export type CustomerSocketLike = {
    on(event: string, listener: (...args: any[]) => void): unknown;
    off(event: string, listener: (...args: any[]) => void): unknown;
};

export type CustomerSocketHandlers = {
    connect: (...args: any[]) => void;
    connectError: (...args: any[]) => void;
    disconnect?: (...args: any[]) => void;
    statusUpdate: (...args: any[]) => void;
    quoteUpdate: (...args: any[]) => void;
};

export function bindCustomerOrderSocket(
    socket: CustomerSocketLike,
    handlers: CustomerSocketHandlers
): () => void {
    socket.on("connect", handlers.connect);
    socket.on("connect_error", handlers.connectError);
    if (handlers.disconnect) socket.on("disconnect", handlers.disconnect);
    socket.on("order:status-updated", handlers.statusUpdate);
    socket.on("order:quote-updated", handlers.quoteUpdate);

    return () => {
        socket.off("connect", handlers.connect);
        socket.off("connect_error", handlers.connectError);
        if (handlers.disconnect) socket.off("disconnect", handlers.disconnect);
        socket.off("order:status-updated", handlers.statusUpdate);
        socket.off("order:quote-updated", handlers.quoteUpdate);
    };
}

export interface CustomerRoomSocketLike {
    emit(event: string, payload: string): unknown;
}

export function joinCustomerOrderRooms(
    socket: CustomerRoomSocketLike,
    orderIds: string[],
    joinedOrderIds: Set<string>
): void {
    for (const orderId of orderIds) {
        if (joinedOrderIds.has(orderId)) continue;
        joinedOrderIds.add(orderId);
        socket.emit("join:order", orderId);
    }
}
