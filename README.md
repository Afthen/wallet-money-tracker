# Wallet Money Tracker

A modern, Android-first personal money tracker built with plain HTML and CSS, with TypeScript-authored application logic compiled to browser JavaScript. It is designed to launch quickly, work offline, and keep financial records on the device.

## Current foundation

- Starts with an empty wallet; a new user can record a transaction immediately without selecting or importing a spreadsheet. Historical spreadsheet migration is not part of first-use onboarding.
- Supports arbitrary user-defined partitions. The original spreadsheet's 33 partition labels are historical accounting reference, not pre-created defaults in a new wallet.
- Preserves linked multi-partition movements under one transaction description.
- Reproduces the spreadsheet's nine physical denominations (₱1,000, ₱500, ₱200, ₱100, ₱50, ₱20, ₱10, ₱5, ₱1) plus the digital amount column.
- The retained legacy TSV parser preserves the source spreadsheet's fallback rule for blank partition cells: the description becomes the partition label.
- Stores transaction data in IndexedDB on the device.
- Exports compact version-2 backups with a deduplicated account dictionary and browser gzip compression; validates the complete file before merging by transaction ID, skipping exact matches and rejecting ID conflicts before writing.
- Supports editing and deleting individual transactions, including grouped partition movements and denomination/digital values.
- Offers an eight-second undo action after a transaction is deleted, restoring the exact original record and movements.
- Shows each partition's balance composition as physical denomination counts plus digital value; this is a read-only view of the existing ledger, not a separate mutable balance.
- Provides a non-destructive cash-count reconciliation check: enter all nine physical denomination counts to compare counted cash with the partition's ledger-derived cash value; it does not silently post adjustments.
- Provides a guided digital transfer helper that creates equal-and-opposite source/destination movements in one transaction; manual movements support combined cash and digital composition.
- Suggests up to eight recent distinct transaction descriptions during entry while keeping the description field free-form.
- Includes deterministic Node regression tests for backup validation and ledger accounting, plus static checks for duplicate HTML IDs, unresolved JavaScript ID references, remote app dependencies, and responsive breakpoints.
- Uses a service worker to cache only the app shell; historical export files are not fetched or cached by the app.
- Avoids remote font/CDN dependencies.
- Loads Home balances from rebuildable per-account summaries and only the recent activity needed for the screen. Activity uses IndexedDB date/account indexes for bounded queries; the app does not load the entire ledger into memory at startup.

## Starting with a new wallet

A fresh installation opens directly into an empty wallet. Select **Add transaction**, enter a description and date, name a partition, and record its physical cash and/or digital value. Saving the first transaction creates the partition and updates the wallet balance and activity. No spreadsheet or historical export is required.

## Historical spreadsheet migration

The previous local-only TSV parser is retained as migration logic and for deterministic accounting tests, but spreadsheet selection is not part of the current first-use interface and is not a prerequisite for using the app. The formula-version spreadsheet export remains a reference artifact, not a transaction import source; the legacy parser detects and rejects it rather than misreading its multiline formulas as transactions. Any future user-facing migration flow must remain local-only and preserve the source accounting rules. For routine recovery or moving existing records between devices, use version-2 JSON backups.

## Historical source reconciliation (reference)

These figures describe the previously imported source dataset; they are not preloaded into a fresh wallet and are not required to start using the app. The local parser identified **1,440 importable transaction groups**, **1,986 partition movements**, and **33 active partitions** (four zero-value groups were skipped). A calculation check against the spreadsheet's final partition summary matched all **10 partitions with non-zero ending balances**.

The spreadsheet's imported date labels do not include a year (for example, `Sun, Jan 4`). The app preserves those labels in records and backups, but interprets them as calendar year 2026 for filtering only. Historical balances should continue to be checked against the original sheet before relying on the app as the sole accounting record.

## Backup, restore, and transaction maintenance

Use the export control in the header to save a compact version-2 backup outside the browser. Modern browsers gzip the portable `.wmt.gz` file locally; browsers without compression support export the same compact version-2 payload as `.wmt.json`. Restore works offline, validates the complete dictionary and every tuple before writing, adds records that are not already present, skips matching IDs, and rejects conflicting IDs without applying a partial restore. The obsolete version-1 object format is not supported. A restore that includes historical imported records (or runs on a device already marked as imported) preserves the legacy import-complete marker; that metadata does not gate first-use. Transaction editing uses the same composition editor as entry, with a horizontal partition strip, one expanded partition at a time, and cash/digital values available together, while preserving import/source metadata and recalculating totals. Physical denomination counts are signed whole numbers: use negative counts for cash outflows and positive counts for inflows. Digital amounts may also be positive or negative, but each movement total must be finite, representable in whole PHP cents, and within JavaScript's safe cent-precision range. Historical TSV imports and version-2 backup restores apply the same transaction validation before any records are written. Deletion requires confirmation and can be undone for eight seconds; retain version-2 backup files for longer-term recovery.

## TypeScript runtime and development checks

The migrated runtime domain functions—including cash reconciliation, movement and transaction totals, numeric/currency parsing, ledger-derived account composition, transfer construction, movement-type inference for summaries, transaction validation, transaction-edit movement matching, new local transaction construction, backup/restore planning, date normalization/filtering, ledger ordering, legacy TSV parsing, local date formatting, recent-description suggestions, PHP currency formatting, and HTML escaping—are authored in `src/cash-reconciliation.ts` and emitted to `js/domain.js`. The IndexedDB persistence layer is authored in `src/storage.ts` and emitted to `js/storage.js`. Pure account, transaction, movement-card, ledger-view, reconciliation-result, reconciliation-control, partition-detail, dashboard, and dashboard-control renderers are authored in `src/view.ts` and emitted to `js/view.js`. Unified movement composition extraction and denomination stepper behavior are authored in `src/movement-form.ts` and emitted to `js/movement-form.js`. Shared navigation and toast controllers are authored in `src/ui-controller.ts` and emitted to `js/ui-controller.js`. The service worker is authored in `src/service-worker.ts` and emitted to `service-worker.js`. All generated browser scripts are compiler-verified in CI; storage uses the DOM/IndexedDB types and the service worker uses the WebWorker type library in separate strict TypeScript configurations. Keep generated files synchronized with their TypeScript sources:

```bash
npm run build:types
npm run typecheck
npm test
npm run test:e2e
```

Run `node scripts/benchmark-backup-format.js` to reproduce the synthetic 1,000-transaction size comparison. The current CI run measured 852,508 bytes for the old pretty-printed object representation, 168,665 bytes for compact v2 JSON (80.2% smaller), and 7,244 bytes for gzip v2 (99.2% smaller). These are deterministic synthetic fixtures, not owner data.

The CI workflow checks that the committed `js/domain.js`, `js/storage.js`, `js/view.js`, `js/movement-form.js`, `js/ui-controller.js`, and `service-worker.js` exactly match compiler output before running the existing Node and Chromium suites. Generated JavaScript remains necessary for browser execution; TypeScript is the maintained source for migrated logic.

Run the regression tests with Node.js 18 or newer:

```bash
npm test
```

## Run locally

Serve this directory over HTTP (IndexedDB and service workers require a secure context; localhost is supported):

```bash
python -m http.server 8000
```

Open http://localhost:8000.

## Deploy with GitHub Pages

1. In the repository, open **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **GitHub Actions**.
3. Open **Actions → Deploy GitHub Pages** and run the workflow on `main` (subsequent pushes to `main` deploy automatically).
4. Open [the published Wallet Money Tracker](https://afthen.github.io/wallet-money-tracker/) on Android Chrome.
5. Use Chrome's **Install app** or **Add to Home screen** action.

## Data and privacy

Existing imported records and new entries are stored in the browser's IndexedDB on the device. They are not sent to a server. Use **Export backup** regularly; clearing browser site data can erase the local database. The app shell is cached after the first successful online visit. Spreadsheet selection is not required on a new device; use a version-2 JSON backup to move existing records.


- Activity opens on the current month and supports Today / This week / This month, direct month-and-year selection, previous/next month navigation, inclusive custom date ranges, text search, and account filters. Results are grouped by calendar day and loaded through IndexedDB date/account indexes in transparent chunks. Historical imported labels without a year are interpreted as 2026 for filtering only; their original stored/displayed labels and backup data remain unchanged.
## Formula-reference alignment

The restored formula-version export has been compared with the app's ledger calculations. Its columns are Date (A), Description (B), Partition (C), nine physical denominations (D:L), digital value (M), calculated Amount (N), and grouped Net Amount (O). The denomination order and digital column match the app.

The blank cells are consistent with the sheet's merged-cell layout. The Description formula uses SCAN to carry a vertically merged description down its transaction block. When Partition is blank, the summary formula uses that carried-forward Description as the partition label. In the data, 548 rows have a blank Description with a populated Partition (description continuation rows); 19 non-zero movement rows have a populated Description and blank Partition (consistent with horizontally merged Description/Partition cells); and 11 rows have both label cells blank but no movement values. There are no non-zero movement rows with both label cells blank. The app also handles the rarer case safely by using the current transaction description as the fallback partition if a future merged range produces one.

The source contains 1,444 Description blocks; four have no monetary movements and are filtered, leaving 1,440 importable transactions with 1,986 movements. The formula source contains 34 resolved labels, of which 33 have actual movements; the remaining label has only zero-value rows and does not create an empty app account. After evaluating three simple arithmetic expressions in digital-value cells, the reconstructed ledger matches the formula-generated ending summary for all non-zero balances. Those cells are valid formulas, not malformed values.

One spreadsheet formula defect remains in the reference: the row-level Amount formula returns blank whenever C (Partition) is blank, even when B contains the horizontally merged label and D:M contains a movement. The grouped Net Amount formula sums that Amount column, so it omits those movements from the transaction net display. The ending partition summary does not have this defect because it independently sums D:M using the Description fallback. The app computes movement and transaction totals directly from denomination and digital values, so it does not inherit this omission.

A corrected Amount formula should use the same resolved partition rule as the summary, rather than testing C alone:

```gs
=ArrayFormula(LET(
  row_sums, MMULT(N(D3:M), ({1000; 500; 200; 100; 50; 20; 10; 5; 1; 1})),
  raw_desc, TRIM(B3:B),
  desc, SCAN("", raw_desc, LAMBDA(a,b, IF(b="", a, b))),
  raw_parts, TRIM(C3:C),
  all_parts, IF(raw_parts="", desc, raw_parts),
  IF(all_parts="", "", ROUND(row_sums,2))
))
```

This keeps the restored formula export unchanged as historical reference material. The formula-version export remains rejected by the retained legacy parser. Spreadsheet import is not exposed in the current first-use UI; use version-2 JSON backups to move existing records between devices.
