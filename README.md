# Wallet Money Tracker

A modern, Android-first personal money tracker built with plain HTML, CSS, and JavaScript. It is designed to launch quickly, work offline, and keep financial records on the device.

## Current foundation

- Imports a user-selected historical Google Sheets plaintext/TSV transaction export locally on first launch; detects and rejects the formula-version export to prevent corrupted imports.
- Discovers **33 user-defined partitions** from the original data; partition names are not hard-coded to Wallet or Vault.
- Preserves linked multi-partition movements under one transaction description.
- Reproduces the spreadsheet's nine physical denominations (₱1,000, ₱500, ₱200, ₱100, ₱50, ₱20, ₱10, ₱5, ₱1) plus the digital amount column.
- Uses the spreadsheet's fallback rule for blank partition cells: the description becomes the partition label.
- Stores transaction data in IndexedDB on the device.
- Exports versioned JSON backups and validates/merges restores by transaction ID, skipping exact matches and rejecting ID conflicts before writing.
- Supports editing and deleting individual transactions, including grouped partition movements and denomination/digital values.
- Offers an eight-second undo action after a transaction is deleted, restoring the exact original record and movements.
- Shows each partition's balance composition as physical denomination counts plus digital value; this is a read-only view of the existing ledger, not a separate mutable balance.
- Provides a non-destructive cash-count reconciliation check: enter all nine physical denomination counts to compare counted cash with the partition's ledger-derived cash value; it does not silently post adjustments.
- Provides a guided digital transfer helper that creates equal-and-opposite source/destination movements in one transaction; physical cash transfers remain available through the denomination-aware manual movement form.
- Suggests up to eight recent distinct transaction descriptions during entry while keeping the description field free-form.
- Includes deterministic Node regression tests for backup validation and ledger accounting, plus static checks for duplicate HTML IDs, unresolved JavaScript ID references, remote app dependencies, and responsive breakpoints.
- Uses a service worker to cache only the app shell; historical export files are not fetched or cached by the app.
- Avoids remote font/CDN dependencies.
- Renders the newest 50 history rows first; older rows load on demand.

## Historical import

On first launch, choose the original plaintext/TSV transaction export from your device. The formula-version spreadsheet export is retained as a reference and is not an import source; the importer detects it and rejects it rather than misreading its multiline formulas as transactions. The app parses it in the browser and stores the resulting transactions in IndexedDB. The selected file is read locally and is not uploaded or sent to a server. Keep the original export outside version control, retain a separate copy, and use JSON backups for ongoing recovery.

## Historical reconciliation

The current importer reads the full original export and identifies **1,440 transaction groups**, **1,986 partition movements**, and **33 distinct partitions**. A calculation check against the spreadsheet's final partition summary matches all **10 partitions with non-zero ending balances**, including the overall total of **₱1,074.15**.

The spreadsheet's date labels do not include a year (for example, `Sun, Jan 4`). The app preserves those labels rather than guessing a year. Historical balances should continue to be checked against the original sheet before relying on the app as the sole accounting record.

## Backup, restore, and transaction maintenance

Use the export control in the header to save a JSON backup outside the browser. Restore validates the complete file before writing, adds records that are not already present, skips matching IDs, and rejects conflicting IDs without applying a partial restore. A restore that includes historical imported records (or runs on a device already marked as imported) preserves the import-complete marker; a backup containing only manual entries leaves the first-time historical import available. Transaction editing uses the same partition-movement form as entry, preserving import/source metadata while recalculating cash and digital totals. Physical denomination counts are signed whole numbers: use negative counts for cash outflows and positive counts for inflows. Digital amounts may also be positive or negative. Deletion requires confirmation and can be undone for eight seconds; retain JSON backups for longer-term recovery.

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
2. Select **Deploy from a branch**.
3. Choose the branch containing the app and **/(root)**, then save.
4. Open the published HTTPS URL on Android Chrome.
5. Use Chrome's **Install app** or **Add to Home screen** action.

## Data and privacy

Imported records and new entries are stored in the browser's IndexedDB on the device. They are not sent to a server. Use **Export backup** regularly; clearing browser site data can erase the local database. The app shell is cached after the first successful online visit. Historical data remains in local IndexedDB; choose the source export once on each device that needs the original ledger.


- Activity supports inclusive calendar date-range filters. Historical imported labels without a year are interpreted as 2026 for filtering only; their original stored/displayed labels and backup data remain unchanged.
## Formula-reference alignment

The restored formula-version export has been reviewed against the app's ledger calculations. Its columns are Date (A), Description (B), Partition (C), nine physical denominations (D:L), digital value (M), calculated Amount (N), and grouped Net Amount (O). The app uses the same denomination order and calculates each movement from the nine signed denomination counts plus the digital amount; transaction totals are derived from grouped movements rather than stored as independent balances.

The sheet uses merged cells to visually group transaction descriptions and, in some rows, combine Description and Partition. The formula explicitly carries Description forward with SCAN, then assigns a blank Partition to that carried-forward Description (`IF(raw_parts="", desc, raw_parts)`). The app's parser mirrors this: blank Description cells continue the current transaction, and a blank Partition falls back to the current Description. This is consistent with a horizontally merged Description/Partition cell. Importantly, the TSV export does not preserve merge-range metadata, so it cannot tell us whether a particular blank Partition was instead caused by a vertically merged Partition cell. The formula itself does not forward-fill Partition values; if vertical merges in column C were used, that part of the formula would not reproduce their displayed meaning. The row-level Amount formula also returns blank when Partition is blank, while the generated partition summary still includes the denomination/digital movement under the Description fallback. Synthetic tests protect the formula's explicit fallback and vertical Description carry-forward. The formula-version export remains a reference only and is rejected as an import source.
