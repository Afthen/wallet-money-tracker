declare namespace WalletTransactionController {
  type Transaction = import("./domain").TransactionRecord;
  type Movement = import("./domain").Movement;

  export interface Dependencies {
    createTransactionRecord(id: string, date: string, description: string, entries: readonly Movement[], createdAt: string): Transaction;
    mergeEditedTransaction(current: Transaction, description: string, date: string, entries: readonly Movement[]): Transaction;
    validateTransactionRecord(item: unknown): Transaction;
    buildTransfer(source: unknown, destination: unknown, amount: unknown, medium: "cash" | "digital"): readonly Movement[];
    hasMonetaryValues(movements: readonly Movement[]): boolean;
    getTransaction(id: string): Promise<Transaction | null>;
    saveTransaction(item: Transaction): Promise<void>;
    deleteTransaction(id: string): Promise<void>;
    restoreDeletedTransaction(item: Transaction): Promise<void>;
    refreshState(): Promise<void>;
    confirm(message: string): boolean;
    now(): string;
    createId(): string;
  }

  export interface Controller {
    getTransaction(id: string): Promise<Transaction | null>;
    createTransaction(input: { date: unknown; description: unknown; movements: readonly Movement[] }): Promise<Transaction>;
    editTransaction(id: string, description: unknown, date: unknown, movements: readonly Movement[]): Promise<Transaction | null>;
    deleteTransaction(id: string): Promise<Transaction | null>;
    restoreDeletedTransaction(item: unknown): Promise<void>;
    prepareGuidedTransfer(source: unknown, destination: unknown, amount: unknown, medium: "cash" | "digital", currentMovements: readonly Movement[]): readonly Movement[] | null;
  }

  export function create(dependencies: Dependencies): Controller;
}
