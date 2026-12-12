declare namespace WalletBackupController {
  type Transaction = import("./domain").TransactionRecord;
  interface RestorePlan { toAdd: Transaction[]; }
  export interface Dependencies {
    getTransactions(): readonly Transaction[];
    getAllTransactions(): Promise<Transaction[]>;
    getMeta(key: string): Promise<unknown>;
    validateBackup(data: unknown): Transaction[];
    planBackupRestore(existing: readonly Transaction[], incoming: readonly Transaction[]): RestorePlan;
    commitBackupRestore(items: readonly Transaction[], importComplete: unknown, hasHistoricalData: boolean, restoredCount: number): Promise<void>;
    setNeedsLegacyImport(value: boolean): void;
    setTransactions(items: Transaction[]): void;
    sortTransactions(items: readonly Transaction[]): Transaction[];
    render(): void;
    toast(message: string): void;
    confirm(message: string): boolean;
    now(): string;
    createBlob(parts: BlobPart[], options: BlobPropertyBag): Blob;
    createObjectURL(blob: Blob): string;
    createAnchor(): HTMLAnchorElement;
    appendAnchor(anchor: HTMLAnchorElement): void;
    schedule(callback: () => void, delay: number): unknown;
    revokeObjectURL(url: string): void;
  }
  export interface Controller {
    exportBackup(): void;
    restoreBackupFile(file: Pick<File, "text">): Promise<void>;
  }
  export function create(dependencies: Dependencies): Controller;
}
