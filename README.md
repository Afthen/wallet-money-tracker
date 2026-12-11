# Wallet Money Tracker

A mobile-first, offline-first personal money tracker built with plain HTML, CSS, and JavaScript.

## Current implementation

- Imports the existing spreadsheet export on first launch.
- Preserves all user-defined partitions/accounts. The current export contains 33 distinct partition names; the app does not hard-code them.
- Groups multiple account rows under one transaction description, so transfers remain linked.
- Calculates account balances from denomination counts and digital amounts, including rows where the original partition cell is blank (the source formula assigns those rows to their description).
- Tracks nine physical cash denominations (₱1,000 through ₱1) plus a digital amount. Zero-net denomination exchanges are retained because they change the cash breakdown.
- Stores transactions in browser IndexedDB.
- Exports a JSON backup.
- Includes a PWA manifest and service worker for Android installation and offline use.

## Run locally

Serve this directory over HTTP (IndexedDB and service workers require a secure context; localhost is supported):

```bash
python -m http.server 8000
```

Open http://localhost:8000.

## Deploy with GitHub Pages

1. In the repository, open **Settings → Pages**.
2. Select **Deploy from a branch**.
3. Choose **main** and **/(root)**, then save.
4. Open the published HTTPS URL on Android Chrome.
5. Use Chrome's **Install app** or **Add to Home screen** action.

## Historical import

On first launch, the app reads `existing-google-sheets-wallet-money-tracker-plaintext.txt` and imports the transaction rows into IndexedDB. It skips the summary/footer area, carries dates forward to continuation rows, and keeps each blank-description account row attached to the preceding transaction.

The source export is retained unchanged in the repository. Imported transaction rows retain their original spreadsheet row number and source amounts for later reconciliation.

## Data and privacy

New entries and imported records are stored in the browser's IndexedDB on the device. They are not sent to a server. Use **Export backup** regularly; clearing browser site data can erase the local database.

**Privacy warning:** the repository is currently public and contains the original plaintext transaction export. That means the historical descriptions and balances in that file are publicly accessible. Make the repository private or remove/redact the export before publishing the app or sharing the repository. Do not rely on IndexedDB privacy to protect a source file committed to a public repository.

## Migration validation

The current export parses into 1,444 transaction groups and 1,991 account movements across 33 partitions. The calculated ending balances for all 33 partitions were compared with the spreadsheet's running-balance output and match to the cent. Imported transaction net values use the source Amount-column rules; partition balances still include denomination movements from blank-partition rows, matching the original formula behavior. One source row has a blank Net Amount cell despite a non-zero Amount, so the app calculates the transaction net from its component Amount values rather than trusting a blank summary cell.

The spreadsheet export contains date labels such as `Sun, Jan 4` without an explicit year. The importer preserves those labels rather than guessing a year. Further testing on Android and transaction-level reconciliation should be completed before treating the app as an accounting source of truth.
