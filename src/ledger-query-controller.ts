namespace WalletLedgerQueryController {
  export interface QueryPage<T> {
    records: T[];
    total: number;
  }

  export interface LedgerQueryRequest {
    query: string;
    startLabel: string;
    endLabel: string;
    account: string | undefined;
    limit: number;
    revision: number;
  }

  export interface Dependencies<T> {
    toDateKey(label: string): string;
    searchTransactions(
      query: string,
      limit: number,
      account: string | undefined,
      start?: string,
      end?: string
    ): Promise<QueryPage<T>>;
    getTransactionsByDateRange(
      start: string,
      end: string,
      account: string | undefined,
      limit: number
    ): Promise<QueryPage<T>>;
    getRecentTransactionsByAccount(account: string, limit: number): Promise<T[]>;
    getRecentTransactions(limit: number): Promise<T[]>;
    getAccountTransactionCount(account: string): number;
    getTotalTransactionCount(): number;
  }

  export interface LedgerQueryResults<T> {
    kind: "results";
    records: T[];
    total: number;
    revision: number;
  }

  export interface InvalidDateRange {
    kind: "invalid-range";
    message: string;
    revision: number;
  }

  export type LedgerQueryOutcome<T> = LedgerQueryResults<T> | InvalidDateRange;

  export async function queryLedger<T>(
    request: LedgerQueryRequest,
    dependencies: Dependencies<T>
  ): Promise<LedgerQueryOutcome<T>> {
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

    let page: QueryPage<T>;
    if (dateBounded && request.query) {
      page = await dependencies.searchTransactions(
        request.query,
        request.limit,
        request.account,
        start,
        end
      );
    } else if (dateBounded) {
      page = await dependencies.getTransactionsByDateRange(
        start,
        end,
        request.account,
        request.limit
      );
    } else if (request.query) {
      page = await dependencies.searchTransactions(
        request.query,
        request.limit,
        request.account
      );
    } else if (request.account) {
      page = {
        records: await dependencies.getRecentTransactionsByAccount(request.account, request.limit),
        total: dependencies.getAccountTransactionCount(request.account)
      };
    } else {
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

  export function isCurrentRevision(
    result: LedgerQueryOutcome<unknown>,
    currentRevision: number
  ): boolean {
    return result.revision === currentRevision;
  }
}

(globalThis as typeof globalThis & {
  WalletLedgerQueryController: typeof WalletLedgerQueryController;
}).WalletLedgerQueryController = WalletLedgerQueryController;
