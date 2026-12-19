namespace WalletPartitionManagementController {
  export type PartitionType = "physical" | "digital" | "mixed";
  export interface PartitionRecord { account: string; type: PartitionType; isHidden: boolean; }
  export interface SelectLike { value: string; }
  export interface Dependencies {
    getPartitions(): readonly PartitionRecord[];
    createPartition(name: unknown, type: PartitionType): Promise<unknown>;
    updatePartition(account: string, changes: { type?: PartitionType; isHidden?: boolean }): Promise<unknown>;
    refreshState(): Promise<void>;
    toast(message: string): void;
    setError(message: string): void;
    clearNewPartitionName(): void;
    focusNewPartitionName(): void;
  }
  function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error); }
  export async function createManagedPartition(name: unknown, type: unknown, dependencies: Dependencies): Promise<void> {
    dependencies.setError("");
    try {
      await dependencies.createPartition(name, type as PartitionType);
      dependencies.clearNewPartitionName();
      await dependencies.refreshState();
      dependencies.focusNewPartitionName();
      dependencies.toast("Partition created");
    } catch (error) {
      const failure = error as { name?: string };
      dependencies.setError(failure?.name === "ConstraintError" ? "A partition with this name already exists." : errorMessage(error));
    }
  }
  export async function updateManagedPartitionType(account: string, nextType: unknown, select: SelectLike, dependencies: Dependencies): Promise<void> {
    const partition = dependencies.getPartitions().find(item => item.account === account);
    if (!partition) return;
    const previous = partition.type;
    dependencies.setError("");
    try {
      await dependencies.updatePartition(account, { type: nextType as PartitionType });
      await dependencies.refreshState();
      dependencies.toast("Partition type updated");
    } catch (error) {
      select.value = previous;
      const failure = error as { name?: string };
      const message = errorMessage(error);
      dependencies.setError(failure?.name === "AbortError" || message === "Partition update was interrupted."
        ? "This type would exclude a non-zero cash or digital balance. Adjust the balance before changing the type."
        : message);
    }
  }
  export async function toggleManagedPartitionVisibility(account: string, dependencies: Dependencies): Promise<void> {
    const partition = dependencies.getPartitions().find(item => item.account === account);
    if (!partition) return;
    dependencies.setError("");
    try {
      await dependencies.updatePartition(account, { isHidden: !partition.isHidden });
      await dependencies.refreshState();
      dependencies.toast(partition.isHidden ? "Partition shown" : "Partition hidden");
    } catch (error) {
      dependencies.setError(errorMessage(error));
    }
  }
}
(globalThis as typeof globalThis & { WalletPartitionManagementController: typeof WalletPartitionManagementController; }).WalletPartitionManagementController = WalletPartitionManagementController;
