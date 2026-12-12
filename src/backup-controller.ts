namespace WalletBackupController {
  export function create(dependencies: Dependencies): Controller {
    function exportBackup(): void {
      const backup = {
        app: "Wallet Money Tracker" as const,
        version: 1 as const,
        exportedAt: dependencies.now(),
        transactions: Array.from(dependencies.getTransactions())
      };
      const blob = dependencies.createBlob([JSON.stringify(backup, null, 2)], { type: "application/json" });
      const url = dependencies.createObjectURL(blob);
      const link = dependencies.createAnchor();
      link.href = url;
      link.download = "wallet-money-tracker-backup.json";
      dependencies.appendAnchor(link);
      link.click();
      link.remove();
      dependencies.schedule(() => dependencies.revokeObjectURL(url), 1000);
      dependencies.toast("Backup exported");
    }

    async function restoreBackupFile(file: Pick<File, "text">): Promise<void> {
      const data: unknown = JSON.parse(await file.text());
      const records = dependencies.validateBackup(data);
      const existing = await dependencies.getAllTransactions();
      const importComplete = await dependencies.getMeta("legacyImportComplete");
      const hasHistoricalData = existing.some(record => record.imported) || records.some(record => record.imported);
      const plan = dependencies.planBackupRestore(existing, records);
      const added = plan.toAdd.length;
      if (!dependencies.confirm("Backup contains " + records.length + " transactions. " + added + " will be added; " + (records.length - added) + " matching records will be skipped. Continue?")) return;
      await dependencies.commitBackupRestore(plan.toAdd, importComplete, hasHistoricalData, existing.length + added);
      dependencies.setNeedsLegacyImport(!(importComplete || hasHistoricalData));
      dependencies.setTransactions(dependencies.sortTransactions(await dependencies.getAllTransactions()));
      dependencies.render();
      dependencies.toast(added + " transaction(s) restored");
    }

    return { exportBackup, restoreBackupFile };
  }
}

(globalThis as typeof globalThis & { WalletBackupController: typeof WalletBackupController }).WalletBackupController = WalletBackupController;
