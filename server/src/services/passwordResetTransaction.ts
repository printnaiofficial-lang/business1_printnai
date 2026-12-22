type TransactionSession = {
    withTransaction<T>(operation: () => Promise<T>): Promise<unknown>;
    endSession(): Promise<void>;
};

export async function runPasswordResetTransaction<T>(
    session: TransactionSession,
    operation: () => Promise<T>
): Promise<T> {
    let result!: T;
    try {
        await session.withTransaction(async () => {
            result = await operation();
        });
        return result;
    } finally {
        await session.endSession();
    }
}
