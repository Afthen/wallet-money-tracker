namespace WalletDomain {
  type Denomination = 1000 | 500 | 200 | 100 | 50 | 20 | 10 | 5 | 1;

  export interface DenominationReconciliation {
    denomination: Denomination;
    expected: number;
    counted: number;
    difference: number;
  }

  export interface CashReconciliation {
    expectedTotal: number;
    countedTotal: number;
    variance: number;
    differences: number[];
    denominationDetails: DenominationReconciliation[];
  }

  export function numeric(value: unknown): number {
    const number = Number(String(value ?? "").trim());
    return Number.isFinite(number) ? number : 0;
  }

  export function moneyNumber(value: unknown): number {
    const raw = String(value ?? "").trim();
    if (!raw || raw === "—" || raw === "-") return 0;
    const negative = /\(.*\)/.test(raw) || /^-/.test(raw);
    const number = Number(raw.replace(/[₱,\s()]/g, ""));
    return Number.isFinite(number) ? (negative ? -Math.abs(number) : number) : 0;
  }

  const invalidPartitionCharacters = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/u;

  export function canonicalPartitionKey(value: unknown): string {
    const raw = typeof value === "string" ? value : String(value ?? "");
    return raw.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
  }

  export function validatePartitionName(value: unknown): { account: string; displayName: string } {
    if (typeof value !== "string") throw new Error("Partition names must be text.");
    const displayName = value.trim();
    if (!displayName) throw new Error("Enter a partition name.");
    if (Array.from(displayName).length > 80) throw new Error("Partition names must be 80 characters or fewer.");
    if (invalidPartitionCharacters.test(displayName)) throw new Error("Partition names cannot contain control or bidirectional formatting characters.");
    const account = canonicalPartitionKey(displayName);
    if (!account) throw new Error("Enter a partition name.");
    return { account, displayName };
  }

  const asFiniteNumber = (value: unknown): number => {
    const number = Number(String(value ?? "").trim());
    return Number.isFinite(number) ? number : 0;
  };

  export function calculateCashReconciliation(
    expectedCounts: unknown,
    countedCounts: unknown,
    denominations: readonly Denomination[]
  ): CashReconciliation {
    if (!Array.isArray(expectedCounts) || expectedCounts.length !== denominations.length ||
        !Array.isArray(countedCounts) || countedCounts.length !== denominations.length) {
      throw new Error("A cash count must include all nine denominations.");
    }

    const expectedValues = expectedCounts as unknown[];
    const countedValues = countedCounts as unknown[];
    const counted = countedValues.map(value => {
      const number = typeof value === "number" ? value : Number(String(value ?? "").trim());
      if (!Number.isSafeInteger(number) || number < 0) {
        throw new Error("Counted cash must use non-negative whole numbers.");
      }
      return number;
    });
    const expected = expectedValues.map(asFiniteNumber);
    const expectedTotal = expected.reduce((sum, count, index) => sum + count * denominations[index]!, 0);
    const countedTotal = counted.reduce((sum, count, index) => sum + count * denominations[index]!, 0);
    const differences = counted.map((count, index) => count - expected[index]!);
    const denominationDetails = differences.map((difference, index) => ({
      denomination: denominations[index]!,
      expected: expected[index]!,
      counted: counted[index]!,
      difference
    }));
    return { expectedTotal, countedTotal, variance: countedTotal - expectedTotal, differences, denominationDetails };
  }
  export interface MovementLike {
    counts?: unknown;
    digital?: unknown;
  }

  export interface TransactionLike {
    entries: MovementLike[];
  }

  export function entryAmount(entry: MovementLike, denominations: readonly Denomination[]): number {
    const counts: unknown[] = Array.isArray(entry.counts) ? entry.counts : [];
    return counts.reduce<number>(
      (sum, count, index) => sum + asFiniteNumber(count) * denominations[index]!,
      0
    ) + asFiniteNumber(entry.digital);
  }

  export function transactionNet(item: TransactionLike, denominations: readonly Denomination[]): number {
    return item.entries.reduce((sum, entry) => sum + entryAmount(entry, denominations), 0);
  }
  export interface AccountMovementLike extends MovementLike {
    account: string;
    displayName?: string;
  }

  export interface AccountTransactionLike {
    entries: AccountMovementLike[];
  }

  export interface AccountComposition {
    displayName: string;
    counts: number[];
    digital: number;
    cash: number;
    total: number;
  }

  export interface TotalComposition {
    cash: number;
    digital: number;
    total: number;
  }

  export function getAccountComposition(
    records: readonly AccountTransactionLike[],
    denominations: readonly Denomination[]
  ): Record<string, AccountComposition> {
    const accounts = Object.create(null) as Record<string, AccountComposition>;
    records.forEach(item => item.entries.forEach(entry => {
      const accountKey = canonicalPartitionKey(entry.account);
      if (!accountKey) throw new Error("A partition movement has no canonical identity.");
      const displayName = typeof entry.displayName === "string" && entry.displayName.trim()
        ? entry.displayName
        : String(entry.account).trim();
      const account = accounts[accountKey] ?? (accounts[accountKey] = {
        displayName,
        counts: Array(denominations.length).fill(0),
        digital: 0,
        cash: 0,
        total: 0
      });
      const counts: unknown[] = Array.isArray(entry.counts) ? entry.counts : [];
      counts.forEach((count, index) => {
        if (index < denominations.length) account.counts[index] = account.counts[index]! + numeric(count);
      });
      account.digital += numeric(entry.digital);
    }));
    Object.values(accounts).forEach(account => {
      account.cash = account.counts.reduce((sum, count, index) => sum + count * denominations[index]!, 0);
      account.total = account.cash + account.digital;
    });
    return accounts;
  }

  export function getTotalComposition(
    records: readonly AccountTransactionLike[],
    denominations: readonly Denomination[]
  ): TotalComposition {
    const accounts = Object.values(getAccountComposition(records, denominations));
    const cash = accounts.reduce((sum, account) => sum + account.cash, 0);
    const digital = accounts.reduce((sum, account) => sum + account.digital, 0);
    return { cash, digital, total: cash + digital };
  }

  export type DenominationCountTuple = [number, number, number, number, number, number, number, number, number];

  export interface DigitalTransferMovement {
    account: string;
    displayName: string;
    counts: DenominationCountTuple;
    digital: number;
    amount: number;
    [sourceMetadata: string]: unknown;
  }

  export type DigitalTransferTuple = [DigitalTransferMovement, DigitalTransferMovement];

  export type MovementMode = "digital" | "cash" | "mixed";

  export function inferMovementMode(entry: MovementLike | null | undefined): MovementMode {
    const counts = entry?.counts;
    const hasCash = Array.isArray(counts) && counts.some(value => numeric(value) !== 0);
    const hasDigital = numeric(entry?.digital) !== 0;
    return hasCash && hasDigital ? "mixed" : hasCash ? "cash" : "digital";
  }

  export type PartitionType = "physical" | "digital" | "mixed";

  export function validateMovementType(type: unknown, entry: unknown): void {
    if (type !== "physical" && type !== "digital" && type !== "mixed") {
      throw new Error("Choose a valid partition type.");
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("A valid movement is required.");
    }
    const movement = entry as MovementLike;
    const hasCash = Array.isArray(movement.counts) && movement.counts.some(value => numeric(value) !== 0);
    const hasDigital = numeric(movement.digital) !== 0;
    if (type === "physical" && hasDigital) {
      throw new Error("Physical partitions cannot contain digital movements.");
    }
    if (type === "digital" && hasCash) {
      throw new Error("Digital partitions cannot contain physical cash movements.");
    }
  }

  export function buildDigitalTransfer(
    source: unknown,
    destination: unknown,
    amount: unknown,
    denominations: readonly Denomination[]
  ): DigitalTransferTuple {
    const from = validatePartitionName(source);
    const to = validatePartitionName(destination);
    const value = typeof amount === "number" ? amount : Number(String(amount ?? "").trim());
    if (from.account === to.account) throw new Error("Source and destination must be different partitions.");
    if (!Number.isFinite(value) || value <= 0) throw new Error("Enter a transfer amount greater than zero.");
    const counts = Array(denominations.length).fill(0) as DenominationCountTuple;
    return [
      { account: from.account, displayName: from.displayName, counts: [...counts] as DenominationCountTuple, digital: -value, amount: -value },
      { account: to.account, displayName: to.displayName, counts: [...counts] as DenominationCountTuple, digital: value, amount: value }
    ];
  }

  export interface ValidatedMovement extends AccountMovementLike {
    displayName: string;
    counts: DenominationCountTuple;
    digital: number;
    amount: number;
    [sourceMetadata: string]: unknown;
  }

  export interface ValidatedTransactionRecord {
    id: string;
    date: string;
    description: string;
    entries: ValidatedMovement[];
    [sourceMetadata: string]: unknown;
  }

  export function validateTransactionRecord(
    item: unknown,
    denominations: readonly Denomination[]
  ): ValidatedTransactionRecord {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("A transaction must be an object.");
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string" || !record.id.trim()) throw new Error("Every transaction needs a non-empty id.");
    if (typeof record.description !== "string" || !record.description.trim()) throw new Error("Every transaction needs a description.");
    if (typeof record.date !== "string" || !record.date.trim()) throw new Error("Every transaction needs a date.");
    if (!Array.isArray(record.entries) || !record.entries.length) throw new Error("Every transaction needs at least one partition movement.");
    const entries = record.entries.map((value, index) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Movement " + (index + 1) + " is invalid.");
      const entry = value as Record<string, unknown>;
      if (typeof entry.account !== "string" || !entry.account.trim()) throw new Error("Movement " + (index + 1) + " needs a partition name.");
      const partition = validatePartitionName(entry.account);
      if (!Array.isArray(entry.counts) || entry.counts.length !== denominations.length) throw new Error("Movement " + (index + 1) + " must contain exactly nine denomination counts.");
      const counts = entry.counts.map(value => {
        const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
        if (!Number.isSafeInteger(number)) throw new Error("Denomination counts must be whole numbers; use a negative count for cash outflow.");
        return number;
      }) as DenominationCountTuple;
      const digital = typeof entry.digital === "number" ? entry.digital : typeof entry.digital === "string" && entry.digital.trim() ? Number(entry.digital) : NaN;
      if (!Number.isFinite(digital)) throw new Error("Digital amounts must be finite numbers.");
      const cashAmount = counts.reduce((sum, count, i) => sum + count * denominations[i]!, 0);
      if (!Number.isSafeInteger(cashAmount)) throw new Error("The calculated physical cash amount exceeds the safe integer range.");
      const amount = cashAmount + digital;
      const cents = amount * 100;
      const roundedCents = Math.round(cents);
      if (!Number.isSafeInteger(roundedCents) || Math.abs(cents - roundedCents) > 1e-7) throw new Error("The calculated movement amount must use whole cents within the safe precision range.");
      return { ...entry, account: partition.account, displayName: partition.displayName, counts, digital, amount } as ValidatedMovement;
    });
    return { ...record, description: record.description.trim(), entries } as ValidatedTransactionRecord;
  }

  export interface EditableMovement {
    account: string;
    counts: unknown;
    digital: unknown;
    amount: unknown;
    [sourceMetadata: string]: unknown;
  }

  export function mergeEditedTransaction(
    current: ValidatedTransactionRecord,
    description: string,
    date: string,
    editedEntries: readonly EditableMovement[],
    denominations: readonly Denomination[]
  ): ValidatedTransactionRecord {
    const previousByPartition = new Map<string, ValidatedMovement[]>();
    current.entries.forEach(entry => {
      if (!previousByPartition.has(entry.account)) previousByPartition.set(entry.account, []);
      previousByPartition.get(entry.account)!.push(entry);
    });
    const entries = editedEntries.map(entry => {
      if (!entry.account) throw new Error("Every movement needs a partition name.");
      const accountKey = canonicalPartitionKey(entry.account);
      const previous = previousByPartition.get(accountKey)?.shift();
      return previous ? { ...previous, ...entry } : entry;
    });
    return validateTransactionRecord({ ...current, description, date, entries }, denominations);
  }

  export function createTransactionRecord(
    id: string,
    date: string,
    description: string,
    entries: readonly EditableMovement[],
    createdAt: string,
    denominations: readonly Denomination[]
  ): ValidatedTransactionRecord {
    return validateTransactionRecord({
      id,
      date,
      description,
      entries,
      imported: false,
      createdAt
    }, denominations);
  }

  export interface DateSortableRecord {
    imported?: unknown;
    sourceRow?: unknown;
    createdAt?: unknown;
  }

  export function sortTransactions<T extends DateSortableRecord>(records: readonly T[]): T[] {
    return [...records].sort((a, b) => {
      if (a.imported !== b.imported) return a.imported ? -1 : 1;
      if (a.imported && b.imported) return Number(a.sourceRow || 0) - Number(b.sourceRow || 0);
      return Date.parse(String(a.createdAt || 0)) - Date.parse(String(b.createdAt || 0));
    });
  }

  export function transactionDateKey(value: unknown): string {
    const raw = String(value ?? "").trim();
    const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    let year: number, month: number, day: number;
    if (iso) {
      year = Number(iso[1]); month = Number(iso[2]); day = Number(iso[3]);
    } else {
      const legacy = raw.match(/^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s*)?([A-Za-z]{3})\s+(\d{1,2})(?:,\s*(\d{4}))?$/i);
      if (!legacy) return "";
      const months: Record<string, number> = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, oct:10, nov:11, dec:12 };
      month = months[legacy[1]!.toLowerCase()]!;
      day = Number(legacy[2]!);
      year = legacy[3] ? Number(legacy[3]) : 2026;
    }
    if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return "";
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return "";
    return String(year).padStart(4, "0") + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
  }

  export function matchesDateRange(value: unknown, start = "", end = ""): boolean {
    if (!start && !end) return true;
    const key = transactionDateKey(value);
    return Boolean(key) && (!start || key >= start) && (!end || key <= end);
  }

  export interface DescriptionRecord {
    description?: unknown;
  }

  export function localDateString(date = new Date()): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return year + "-" + month + "-" + day;
  }

  export function getRecentDescriptions<T extends DescriptionRecord>(records: readonly T[], limit = 8): string[] {
    const maximum = Number.isSafeInteger(limit) ? Math.max(0, limit) : 8;
    if (maximum === 0) return [];
    const seen = new Set<string>();
    const descriptions: string[] = [];
    for (const record of [...records].reverse()) {
      const description = typeof record.description === "string" ? record.description.trim() : "";
      if (!description) continue;
      const key = description.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      descriptions.push(description);
      if (descriptions.length >= maximum) break;
    }
    return descriptions;
  }

  export interface ReconciliationSnapshot {
    account: string;
    displayName: string;
    partitionType: PartitionType;
    counts: readonly number[];
    digitalCents: number;
  }

  export interface ReconciliationAdjustment {
    account: string;
    displayName: string;
    partitionType: PartitionType;
    beforeCounts: number[];
    afterCounts: number[];
    countDeltas: number[];
    beforeDigitalCents: number;
    afterDigitalCents: number;
    digitalDeltaCents: number;
    beforeTotalCents: number;
    afterTotalCents: number;
    varianceTotalCents: number;
  }

  export function prepareReconciliationAdjustment(
    snapshot: ReconciliationSnapshot,
    countedCounts: unknown,
    countedDigitalCents: unknown,
    denominations: readonly Denomination[]
  ): ReconciliationAdjustment {
    if (!snapshot || typeof snapshot !== "object") throw new Error("A reconciliation snapshot is required.");
    const partition = validatePartitionName(snapshot.displayName || snapshot.account);
    if (partition.account !== canonicalPartitionKey(snapshot.account)) throw new Error("The reconciliation snapshot has an inconsistent partition identity.");
    if (!["physical", "digital", "mixed"].includes(snapshot.partitionType)) throw new Error("Choose a valid partition type.");
    if (!Array.isArray(snapshot.counts) || snapshot.counts.length !== 9 ||
        !Array.isArray(countedCounts) || countedCounts.length !== 9 || denominations.length !== 9) {
      throw new Error("A reconciliation must include all nine denomination counts.");
    }
    const beforeCounts = snapshot.counts.map(value => {
      if (!Number.isSafeInteger(value) || value < 0) throw new Error("The recorded denomination snapshot is invalid.");
      return value;
    });
    const afterCounts = countedCounts.map(value => {
      if (!Number.isSafeInteger(value) || value < 0) throw new Error("Counted cash must use non-negative whole numbers.");
      return value;
    });
    if (!Number.isSafeInteger(snapshot.digitalCents) || snapshot.digitalCents < 0 ||
        !Number.isSafeInteger(countedDigitalCents) || (countedDigitalCents as number) < 0) {
      throw new Error("Digital reconciliation amounts must be non-negative safe whole cents.");
    }
    const beforeDigitalCents = snapshot.digitalCents;
    const afterDigitalCents = countedDigitalCents as number;
    if (snapshot.partitionType === "physical" && (beforeDigitalCents !== 0 || afterDigitalCents !== 0)) {
      throw new Error("Physical partitions cannot contain digital balances.");
    }
    if (snapshot.partitionType === "digital" && (beforeCounts.some(Boolean) || afterCounts.some(Boolean))) {
      throw new Error("Digital partitions cannot contain physical cash balances.");
    }
    const totalCents = (counts: readonly number[], digitalCents: number): number => {
      let cash = 0;
      counts.forEach((count, index) => {
        const denomination = denominations[index]!;
        if (!Number.isSafeInteger(denomination) || denomination <= 0) throw new Error("The denomination configuration is invalid.");
        cash += count * denomination;
        if (!Number.isSafeInteger(cash)) throw new Error("The calculated cash total exceeds the safe integer range.");
      });
      const cashCents = cash * 100;
      const total = cashCents + digitalCents;
      if (!Number.isSafeInteger(cashCents) || !Number.isSafeInteger(total)) throw new Error("The reconciliation total exceeds the safe integer range.");
      return total;
    };
    const countDeltas = afterCounts.map((count, index) => count - beforeCounts[index]!);
    if (countDeltas.some(value => !Number.isSafeInteger(value))) throw new Error("A reconciliation denomination variance exceeds the safe integer range.");
    const digitalDeltaCents = afterDigitalCents - beforeDigitalCents;
    if (!Number.isSafeInteger(digitalDeltaCents)) throw new Error("The digital reconciliation variance exceeds the safe integer range.");
    const beforeTotalCents = totalCents(beforeCounts, beforeDigitalCents);
    const afterTotalCents = totalCents(afterCounts, afterDigitalCents);
    const varianceTotalCents = afterTotalCents - beforeTotalCents;
    if (!Number.isSafeInteger(varianceTotalCents)) throw new Error("The reconciliation variance exceeds the safe integer range.");
    return {
      account: partition.account,
      displayName: partition.displayName,
      partitionType: snapshot.partitionType,
      beforeCounts,
      afterCounts,
      countDeltas,
      beforeDigitalCents,
      afterDigitalCents,
      digitalDeltaCents,
      beforeTotalCents,
      afterTotalCents,
      varianceTotalCents
    };
  }

  export function formatMoney(value: number): string {
    return new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value || 0);
  }

  export function signedMoney(value: number): string {
    return (value > 0 ? "+" : "") + formatMoney(value);
  }

  export function escapeHTML(value: unknown): string {
    const replacements: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    return String(value ?? "").replace(/[&<>"']/g, char => replacements[char]!);
  }

}

declare const module: { exports: unknown } | undefined;
if (typeof module !== "undefined" && module.exports) {
  module.exports = WalletDomain;
}
