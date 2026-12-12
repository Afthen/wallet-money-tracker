declare namespace WalletLegacyImportController {
  type Transaction = import("./domain").TransactionRecord;
  interface ImportPlan {
    toAdd: Transaction[];
    skipped: number;
  }
  export interface Dependencies {
    getMeta(key: string): Promise<unknown>;
    parseLegacyTSV(text: string): Transaction[];
    getAllTransactions(): Promise<Transaction[]>;
    planBackupRestore(existing: readonly Transaction[], incoming: readonly Transaction[]): ImportPlan;
    commitLegacyImport(items: readonly Transaction[], metadata: import("./domain").LegacyImportMetadata): Promise<void>;
    setNeedsLegacyImport(value: boolean): void;
    setTransactions(items: Transaction[]): void;
    sortTransactions(items: readonly Transaction[]): Transaction[];
    render(): void;
    toast(message: string): void;
    alert(message: string): void;
    now(): string;
  }
  export interface Controller {
    refreshNeedsLegacyImport(): Promise<void>;
    importLegacyFile(file: Pick<File, "text" | "name"> | null): Promise<void>;
    bind(button: HTMLButtonElement, input: HTMLInputElement): void;
  }
  export function create(dependencies: Dependencies): Controller;
}
