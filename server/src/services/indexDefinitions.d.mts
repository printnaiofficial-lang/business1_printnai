export type PasswordResetIndexDefinition = {
    name: string;
    key: Record<string, number>;
    unique?: boolean;
    sparse?: boolean;
    expireAfterSeconds?: number;
    partialFilterExpression?: Record<string, unknown>;
    collation?: Record<string, unknown>;
    hidden?: boolean;
};

export const PASSWORD_RESET_INDEX_REQUIREMENTS: Array<{
    collectionName: string;
    indexes: PasswordResetIndexDefinition[];
}>;

export function indexDefinitionMismatches(
    actual: (PasswordResetIndexDefinition & Record<string, unknown>) | undefined,
    expected: PasswordResetIndexDefinition
): string[];

export function indexKeysMatch(
    actual: Record<string, number> | undefined,
    expected: Record<string, number>
): boolean;
