"use strict";
var WalletHistoryNavigationController;
(function (WalletHistoryNavigationController) {
    function localDateString(date) {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, "0");
        const day = String(date.getDate()).padStart(2, "0");
        return year + "-" + month + "-" + day;
    }
    function monthKey(date) {
        return localDateString(date).slice(0, 7);
    }
    function rangeForPeriod(period, now = new Date()) {
        const today = new Date(now);
        today.setHours(12, 0, 0, 0);
        let start = new Date(today);
        let end = new Date(today);
        if (period === "week") {
            const mondayOffset = (today.getDay() + 6) % 7;
            start.setDate(today.getDate() - mondayOffset);
            end.setDate(start.getDate() + 6);
        }
        else if (period === "month") {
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
    WalletHistoryNavigationController.rangeForPeriod = rangeForPeriod;
    function rangeForMonth(value) {
        if (!/^\d{4}-\d{2}$/.test(value))
            return null;
        const year = Number(value.slice(0, 4));
        const month = Number(value.slice(5, 7));
        if (!Number.isInteger(year) || month < 1 || month > 12)
            return null;
        const start = new Date(year, month - 1, 1, 12);
        const end = new Date(year, month, 0, 12);
        if (start.getFullYear() !== year || start.getMonth() !== month - 1)
            return null;
        return { start: localDateString(start), end: localDateString(end), month: value, activePeriod: null };
    }
    WalletHistoryNavigationController.rangeForMonth = rangeForMonth;
    function shiftMonth(value, offset, now = new Date()) {
        if (!Number.isInteger(offset))
            return null;
        const selected = value ? rangeForMonth(value) : null;
        const base = selected ? selected.start : localDateString(now).slice(0, 7) + "-01";
        const year = Number(base.slice(0, 4));
        const month = Number(base.slice(5, 7));
        const date = new Date(year, month - 1 + offset, 1, 12);
        return monthKey(date);
    }
    WalletHistoryNavigationController.shiftMonth = shiftMonth;
    function navigationFromCustomRange(start, end) {
        const month = start && end && start.slice(0, 7) === end.slice(0, 7) ? start.slice(0, 7) : "";
        return { month, activePeriod: null };
    }
    WalletHistoryNavigationController.navigationFromCustomRange = navigationFromCustomRange;
})(WalletHistoryNavigationController || (WalletHistoryNavigationController = {}));
globalThis.WalletHistoryNavigationController = WalletHistoryNavigationController;
