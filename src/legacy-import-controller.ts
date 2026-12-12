namespace WalletLegacyImportController {
  type Transaction = import("../types/domain").TransactionRecord;
  interface ImportPlan {
    toAdd: Transaction[];
    skipped: number;
  }

  export interface Dependencies {
    getMeta(key: string): Promise<unknown>;
    parseLegacyTSV(text: string): Transaction[];
    getAllTransactions(): Promise<Transaction[]>;
    planBackupRestore(existing: readonly Transaction[], incoming: readonly Transaction[]): ImportPlan;
    commitLegacyImport(items: readonly Transaction[], metadata: import("../types/domain").LegacyImportMetadata): Promise<void>;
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

  export function create(dependencies: Dependencies): Controller {
    async function refreshNeedsLegacyImport(): Promise<void> {
      dependencies.setNeedsLegacyImport(!(await dependencies.getMeta("legacyImportComplete")));
    }

    async function importLegacyFile(file: Pick<File, "text" | "name"> | null): Promise<void> {
      if (!file) return;
      const legacyText = await file.text();
      const parsed = dependencies.parseLegacyTSV(legacyText);
      if (!parsed.length) throw new Error("No transaction rows could be read from that file.");
      const existing = await dependencies.getAllTransactions();
      const plan = dependencies.planBackupRestore(existing, parsed);
      const importedAt = dependencies.now();
      await dependencies.commitLegacyImport(plan.toAdd, {
        importedAt,
        count: parsed.length,
        source: file.name || "local spreadsheet export"
      });
      dependencies.setNeedsLegacyImport(false);
      dependencies.setTransactions(dependencies.sortTransactions(await dependencies.getAllTransactions()));
      dependencies.render();
      dependencies.toast(plan.toAdd.length.toLocaleString() + " historical transactions imported; " + plan.skipped.toLocaleString() + " matching records skipped");
    }

    function bind(button: HTMLButtonElement, input: HTMLInputElement): void {
      button.addEventListener("click", () => input.click());
      input.addEventListener("change", async () => {
        const file = input.files?.[0] || null;
        if (!file) return;
        try {
          await importLegacyFile(file);
        } catch (error) {
          dependencies.alert("Import failed: " + (error instanceof Error ? error.message : String(error)));
        } finally {
          input.value = "";
        }
      });
    }

    return { refreshNeedsLegacyImport, importLegacyFile, bind };
  }
}

(globalThis as typeof globalThis & { WalletLegacyImportController: typeof WalletLegacyImportController }).WalletLegacyImportController = WalletLegacyImportController;
