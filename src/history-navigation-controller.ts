namespace WalletHistoryNavigationController {
  export type HistoryPeriod = "day" | "week" | "month";

  export interface DateRange {
    start: string;
    end: string;
    month: string;
    activePeriod: HistoryPeriod | null;
  }

  function localDateString(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return year + "-" + month + "-" + day;
  }

  function monthKey(date: Date): string {
    return localDateString(date).slice(0, 7);
  }

  export function rangeForPeriod(period: HistoryPeriod, now: Date = new Date()): DateRange {
    const today = new Date(now);
    today.setHours(12, 0, 0, 0);
    let start = new Date(today);
    let end = new Date(today);

    if (period === "week") {
      const mondayOffset = (today.getDay() + 6) % 7;
      start.setDate(today.getDate() - mondayOffset);
      end.setDate(start.getDate() + 6);
    } else if (period === "month") {
      start = new Date(today.getFullYear(), today.getMonth(), 1, 12);
      end = new Date(today.getFullYear(), today.getMonth() + 1, 0, 12);
    }

    const startValue = localDateString(start);
    return {
      start: startValue,
      end: localDateString(end),
      month: period === "month" ? monthKey(start) : "",
      activePeriod: period
    };
  }

  export function rangeForMonth(value: string): DateRange | null {
    if (!/^\d{4}-\d{2}$/.test(value)) return null;
    const year = Number(value.slice(0, 4));
    const month = Number(value.slice(5, 7));
    if (!Number.isInteger(year) || month < 1 || month > 12) return null;
    const start = new Date(year, month - 1, 1, 12);
    const end = new Date(year, month, 0, 12);
    if (start.getFullYear() !== year || start.getMonth() !== month - 1) return null;
    return { start: localDateString(start), end: localDateString(end), month: value, activePeriod: null };
  }

  export function shiftMonth(value: string, offset: number, now: Date = new Date()): string | null {
    if (!Number.isInteger(offset)) return null;
    const selected = value ? rangeForMonth(value) : null;
    const base = selected ? selected.start : localDateString(now).slice(0, 7) + "-01";
    const year = Number(base.slice(0, 4));
    const month = Number(base.slice(5, 7));
    const date = new Date(year, month - 1 + offset, 1, 12);
    return monthKey(date);
  }

  export function navigationFromCustomRange(start: string, end: string): { month: string; activePeriod: null } {
    const month = start && end && start.slice(0, 7) === end.slice(0, 7) ? start.slice(0, 7) : "";
    return { month, activePeriod: null };
  }
}

(globalThis as typeof globalThis & {
  WalletHistoryNavigationController: typeof WalletHistoryNavigationController;
}).WalletHistoryNavigationController = WalletHistoryNavigationController;
