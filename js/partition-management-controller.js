"use strict";
var WalletPartitionManagementController;
(function (WalletPartitionManagementController) {
    function errorMessage(error) {
        return error instanceof Error ? error.message : String(error);
    }
    async function createManagedPartition(name, type, dependencies) {
        dependencies.setError("");
        try {
            await dependencies.createPartition(name, type);
            dependencies.clearNewPartitionName();
            await dependencies.refreshState();
            dependencies.focusNewPartitionName();
            dependencies.toast("Partition created");
        }
        catch (error) {
            const failure = error;
            dependencies.setError(failure?.name === "ConstraintError"
                ? "A partition with this name already exists."
                : errorMessage(error));
        }
    }
    WalletPartitionManagementController.createManagedPartition = createManagedPartition;
    async function updateManagedPartitionType(account, nextType, select, dependencies) {
        const partition = dependencies.getPartitions().find(item => item.account === account);
        if (!partition)
            return;
        const previous = partition.type;
        dependencies.setError("");
        try {
            await dependencies.updatePartition(account, { type: nextType });
            await dependencies.refreshState();
            dependencies.toast("Partition type updated");
        }
        catch (error) {
            select.value = previous;
            const failure = error;
            const message = errorMessage(error);
            dependencies.setError(failure?.name === "AbortError" || message === "Partition update was interrupted."
                ? "This type would exclude a non-zero cash or digital balance. Adjust the balance before changing the type."
                : message);
        }
    }
    WalletPartitionManagementController.updateManagedPartitionType = updateManagedPartitionType;
    async function toggleManagedPartitionVisibility(account, dependencies) {
        const partition = dependencies.getPartitions().find(item => item.account === account);
        if (!partition)
            return;
        dependencies.setError("");
        try {
            await dependencies.updatePartition(account, { isHidden: !partition.isHidden });
            await dependencies.refreshState();
            dependencies.toast(partition.isHidden ? "Partition shown" : "Partition hidden");
        }
        catch (error) {
            dependencies.setError(errorMessage(error));
        }
    }
    WalletPartitionManagementController.toggleManagedPartitionVisibility = toggleManagedPartitionVisibility;
})(WalletPartitionManagementController || (WalletPartitionManagementController = {}));
globalThis.WalletPartitionManagementController = WalletPartitionManagementController;
