"use strict";
var WalletTransactionController;
(function (WalletTransactionController) {
    function create(dependencies) {
        async function createTransaction(input) {
            const description = typeof input.description === "string" ? input.description.trim() : "";
            const date = typeof input.date === "string" ? input.date.trim() : "";
            if (!description)
                throw new Error("Every transaction needs a description.");
            if (!date)
                throw new Error("Every transaction needs a date.");
            if (!Array.isArray(input.movements) || input.movements.length === 0) {
                throw new Error("Every transaction needs at least one partition movement.");
            }
            if (!dependencies.hasMonetaryValues(input.movements)) {
                throw new Error("Enter a cash denomination or digital amount.");
            }
            const record = dependencies.createTransactionRecord(dependencies.createId(), date, description, input.movements, dependencies.now());
            await dependencies.saveTransaction(record);
            await dependencies.refreshState();
            return record;
        }
        async function editTransaction(id, descriptionValue, dateValue, movements) {
            if (typeof id !== "string" || !id.trim())
                throw new Error("Choose a transaction to edit.");
            const current = await dependencies.getTransaction(id);
            if (!current)
                return null;
            const description = typeof descriptionValue === "string" ? descriptionValue.trim() : "";
            const date = typeof dateValue === "string" ? dateValue.trim() : "";
            if (!description)
                throw new Error("Every transaction needs a description.");
            if (!date)
                throw new Error("Every transaction needs a date.");
            if (!Array.isArray(movements) || movements.length === 0) {
                throw new Error("Every transaction needs at least one partition movement.");
            }
            const updated = dependencies.mergeEditedTransaction(current, description, date, movements);
            await dependencies.saveTransaction(updated);
            await dependencies.refreshState();
            return updated;
        }
        async function deleteTransaction(id) {
            if (typeof id !== "string" || !id.trim())
                return null;
            const current = await dependencies.getTransaction(id);
            if (!current)
                return null;
            if (!dependencies.confirm("Delete “" + current.description + "”? You can undo this for a few seconds."))
                return null;
            await dependencies.deleteTransaction(id);
            await dependencies.refreshState();
            return current;
        }
        async function restoreDeletedTransaction(item) {
            const validated = dependencies.validateTransactionRecord(item);
            await dependencies.restoreDeletedTransaction(validated);
            await dependencies.refreshState();
        }
        function prepareGuidedTransfer(source, destination, amount, medium, currentMovements) {
            const entries = dependencies.buildTransfer(source, destination, amount, medium);
            if (dependencies.hasMonetaryValues(currentMovements) &&
                !dependencies.confirm("Replace the current partition movements with this transfer?")) {
                return null;
            }
            return entries;
        }
        return {
            getTransaction: (id) => dependencies.getTransaction(id),
            createTransaction,
            editTransaction,
            deleteTransaction,
            restoreDeletedTransaction,
            prepareGuidedTransfer
        };
    }
    WalletTransactionController.create = create;
})(WalletTransactionController || (WalletTransactionController = {}));
globalThis.WalletTransactionController = WalletTransactionController;
