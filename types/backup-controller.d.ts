declare namespace WalletBackupController {
  type Transaction = import("./domain").TransactionRecord;
  interface RestorePlan { toAdd: Transaction[]; }
  interface EncodedBackup { blob: Blob; filename: string; }
  export interface Dependencies {
    getTransactions(): readonly Transaction[];
    getAllTransactions(): Promise<Transaction[]>;
    getTransactionsByIds(ids: readonly string[]): Promise<Transaction[]>;
    getTransactionCount(): Promise<number>;
    getMeta(key: string): Promise<unknown>;
    encodeBackup(transactions: readonly Transaction[], exportedAt: string): Promise<EncodedBackup>;
    decodeBackupFile(file: Pick<File, "arrayBuffer">): Promise<unknown>;
    validateBackup(data: unknown): Transaction[];
    planBackupRestore(existing: readonly Transaction[], incoming: readonly Transaction[]): RestorePlan;
    commitBackupRestore(items: readonly Transaction[], importComplete: unknown, hasHistoricalData: boolean, restoredCount: number): Promise<void>;
    refreshState(): Promise<void>;
    setNeedsLegacyImport(value: boolean): void;
    setTransactions(items: Transaction[]): void;
    sortTransactions(items: readonly Transaction[]): Transaction[];
    render(): void;
    toast(message: string): void;
    confirm(message: string): boolean;
    now(): string;
    createObjectURL(blob: Blob): string;
    createAnchor(): HTMLAnchorElement;
    appendAnchor(anchor: HTMLAnchorElement): void;
    schedule(callback: () => void, delay: number): unknown;
    revokeObjectURL(url: string): void;
  }
  export interface Controller {
    exportBackup(): Promise<void>;
    restoreBackupFile(file: Pick<File, "arrayBuffer">): Promise<void>;
  }
  export function create(dependencies: Dependencies): Controller;
}
