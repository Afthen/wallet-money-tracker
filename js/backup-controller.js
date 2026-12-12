"use strict";
var WalletBackupController;
(function (WalletBackupController) {
    function create(dependencies) {
        async function exportBackup() {
            const transactions = await dependencies.getAllTransactions();
            const { blob, filename } = await dependencies.encodeBackup(transactions, dependencies.now());
            const url = dependencies.createObjectURL(blob);
            const link = dependencies.createAnchor();
            link.href = url;
            link.download = filename;
            dependencies.appendAnchor(link);
            link.click();
            link.remove();
            dependencies.schedule(() => dependencies.revokeObjectURL(url), 1000);
            dependencies.toast("Backup exported");
        }
        async function restoreBackupFile(file) {
            const data = await dependencies.decodeBackupFile(file);
            const records = dependencies.validateBackup(data);
            const existing = await dependencies.getTransactionsByIds(records.map(record => record.id));
            const importComplete = await dependencies.getMeta("legacyImportComplete");
            const hasHistoricalData = Boolean(await dependencies.getMeta("hasHistoricalData")) ||
                existing.some(record => record.imported) || records.some(record => record.imported);
            const transactionCount = await dependencies.getTransactionCount();
            const plan = dependencies.planBackupRestore(existing, records);
            const added = plan.toAdd.length;
            if (!dependencies.confirm("Backup contains " + records.length + " transactions. " + added + " will be added; " + (records.length - added) + " matching records will be skipped. Continue?"))
                return;
            await dependencies.commitBackupRestore(plan.toAdd, importComplete, hasHistoricalData, transactionCount + added);
            dependencies.setNeedsLegacyImport(!(importComplete || hasHistoricalData));
            await dependencies.refreshState();
            dependencies.toast(added + " transaction(s) restored");
        }
        return { exportBackup, restoreBackupFile };
    }
    WalletBackupController.create = create;
})(WalletBackupController || (WalletBackupController = {}));
globalThis.WalletBackupController = WalletBackupController;
