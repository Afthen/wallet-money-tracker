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
      const accountIdentity = validatePartitionName(entry.account);
      const displayName = typeof entry.displayName === "string" && entry.displayName.trim()
        ? entry.displayName
        : entry.account;
      const partition = validatePartitionName(displayName);
      if (partition.account !== accountIdentity.account) {
        throw new Error("A movement has inconsistent partition identity and display name.");
      }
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


  export type GoalFrequency = "none" | "daily" | "weekly" | "monthly";
  export interface GoalSchedule { frequency: GoalFrequency; weekday?: number; monthDay?: number; }
  export interface GoalRecoveryPlan {
    missedDates: string[];
    nextCents: number;
    upcomingDates: string[];
    occurrenceDates: string[]; dueDates: string[]; futureDates: string[]; nextDueDate: string | null;
    remainingCents: number; perOccurrenceCents: number; catchUpCents: number; spreadCents: number; onTrack: boolean;
  }
  function goalDateParts(value: string): [number, number, number] {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) throw new Error("Goal dates must use YYYY-MM-DD.");
    const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) throw new Error("Enter a valid goal date.");
    return [year, month, day];
  }
  function goalDateKey(year: number, month: number, day: number): string {
    return String(year).padStart(4, "0") + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
  }
  export function goalOccurrenceDates(startDate: string, targetDate: string, schedule: GoalSchedule): string[] {
    const [sy, sm, sd] = goalDateParts(startDate), [ty, tm, td] = goalDateParts(targetDate);
    const start = Date.UTC(sy, sm - 1, sd), target = Date.UTC(ty, tm - 1, td);
    if (target < start || !schedule || schedule.frequency === "none") return [];
    const result: string[] = [];
    if (schedule.frequency === "daily") {
      for (let time = start; time <= target; time += 86400000) { const date = new Date(time); result.push(goalDateKey(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate())); }
      return result;
    }
    if (schedule.frequency === "weekly") {
      const weekday = Number.isInteger(schedule.weekday) && schedule.weekday! >= 0 && schedule.weekday! <= 6 ? schedule.weekday! : new Date(start).getUTCDay();
      const offset = (weekday - new Date(start).getUTCDay() + 7) % 7;
      for (let time = start + offset * 86400000; time <= target; time += 7 * 86400000) { const date = new Date(time); result.push(goalDateKey(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate())); }
      return result;
    }
    if (schedule.frequency === "monthly") {
      const requestedDay = Number.isInteger(schedule.monthDay) ? Math.min(31, Math.max(1, schedule.monthDay!)) : sd;
      for (let year = sy, month = sm; year < ty || (year === ty && month <= tm); ) {
        const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate(), day = Math.min(requestedDay, lastDay);
        const time = Date.UTC(year, month - 1, day);
        if (time >= start && time <= target) result.push(goalDateKey(year, month, day));
        month++; if (month === 13) { month = 1; year++; }
      }
      return result;
    }
    throw new Error("Choose a valid goal contribution schedule.");
  }
  /** Rounds a suggested top-up up to a step that suits its size: 5, 10, 50 or 100 pesos. */
  export function roundContribution(cents: number): number {
    const step = cents < 10000 ? 500 : cents < 100000 ? 1000 : cents < 1000000 ? 5000 : 10000;
    return Math.ceil(cents / step) * step;
  }

  export function calculateGoalRecovery(targetCents: number, savedCents: number, occurrenceDates: readonly string[], paidDates: ReadonlySet<string>, today: string, preferredCents = 0): GoalRecoveryPlan {
    if (!Number.isSafeInteger(targetCents) || targetCents <= 0 || !Number.isSafeInteger(savedCents) || savedCents < 0 || !Number.isSafeInteger(preferredCents) || preferredCents < 0) throw new Error("Goal amounts must be non-negative whole cents, with a positive target.");
    goalDateParts(today);
    const remainingCents = Math.max(0, targetCents - savedCents), unpaid = occurrenceDates.filter(date => !paidDates.has(date));
    const dueDates = unpaid.filter(date => date <= today), futureDates = unpaid.filter(date => date > today);
    const perOccurrenceCents = preferredCents || (unpaid.length ? roundContribution(Math.ceil(remainingCents / unpaid.length)) : remainingCents);
    const catchUpCents = Math.min(remainingCents, dueDates.length * perOccurrenceCents);
    const missedDates = dueDates.filter(date => date < today), upcoming = unpaid.filter(date => date >= today);
    const nextCents = Math.min(remainingCents, (missedDates.length + 1) * perOccurrenceCents);
    const spreadCents = upcoming.length ? Math.min(remainingCents, roundContribution(Math.ceil(remainingCents / upcoming.length))) : remainingCents;
    const onTrack = remainingCents === 0 || (futureDates.length > 0 && savedCents + futureDates.length * perOccurrenceCents >= targetCents);
    return { occurrenceDates: [...occurrenceDates], dueDates, futureDates, nextDueDate: dueDates[0] || futureDates[0] || null, remainingCents, perOccurrenceCents, catchUpCents, spreadCents, onTrack, missedDates, nextCents, upcomingDates: upcoming };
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
