"use strict";
var WalletLegacyImportController;
(function (WalletLegacyImportController) {
    function create(dependencies) {
        async function refreshNeedsLegacyImport() {
            dependencies.setNeedsLegacyImport(!(await dependencies.getMeta("legacyImportComplete")));
        }
        async function importLegacyFile(file) {
            if (!file)
                return;
            const legacyText = await file.text();
            const parsed = dependencies.parseLegacyTSV(legacyText);
            if (!parsed.length)
                throw new Error("No transaction rows could be read from that file.");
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
        function bind(button, input) {
            button.addEventListener("click", () => input.click());
            input.addEventListener("change", async () => {
                const file = input.files?.[0] || null;
                if (!file)
                    return;
                try {
                    await importLegacyFile(file);
                }
                catch (error) {
                    dependencies.alert("Import failed: " + (error instanceof Error ? error.message : String(error)));
                }
                finally {
                    input.value = "";
                }
            });
        }
        return { refreshNeedsLegacyImport, importLegacyFile, bind };
    }
    WalletLegacyImportController.create = create;
})(WalletLegacyImportController || (WalletLegacyImportController = {}));
globalThis.WalletLegacyImportController = WalletLegacyImportController;
