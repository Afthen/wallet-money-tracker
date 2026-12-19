"use strict";
var WalletLedgerQueryController;
(function (WalletLedgerQueryController) {
    async function queryLedger(request, dependencies) {
        const start = request.startLabel ? dependencies.toDateKey(request.startLabel) : "";
        const end = request.endLabel ? dependencies.toDateKey(request.endLabel) : "\uffff";
        const dateBounded = Boolean(request.startLabel || request.endLabel);
        if (start && request.endLabel && end < start) {
            return {
                kind: "invalid-range",
                message: "Start date must be on or before end date.",
                revision: request.revision
            };
        }
        let page;
        if (dateBounded && request.query) {
            page = await dependencies.searchTransactions(request.query, request.limit, request.account, start, end);
        }
        else if (dateBounded) {
            page = await dependencies.getTransactionsByDateRange(start, end, request.account, request.limit);
        }
        else if (request.query) {
            page = await dependencies.searchTransactions(request.query, request.limit, request.account);
        }
        else if (request.account) {
            page = {
                records: await dependencies.getRecentTransactionsByAccount(request.account, request.limit),
                total: dependencies.getAccountTransactionCount(request.account)
            };
        }
        else {
            page = {
                records: await dependencies.getRecentTransactions(request.limit),
                total: dependencies.getTotalTransactionCount()
            };
        }
        return {
            kind: "results",
            records: page.records,
            total: page.total,
            revision: request.revision
        };
    }
    WalletLedgerQueryController.queryLedger = queryLedger;
    function isCurrentRevision(result, currentRevision) {
        return result.revision === currentRevision;
    }
    WalletLedgerQueryController.isCurrentRevision = isCurrentRevision;
})(WalletLedgerQueryController || (WalletLedgerQueryController = {}));
(globalThis).WalletLedgerQueryController = WalletLedgerQueryController;
