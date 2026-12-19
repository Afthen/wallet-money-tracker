# Wallet Money Tracker

An Android-first personal money tracker built with HTML, CSS, and TypeScript-authored browser logic. It is designed for fast everyday entry, offline use, and private on-device financial records.

## Start with a new wallet

A fresh installation opens directly into an empty wallet. Open **Add**, enter a description and date, select an existing partition or create a new one, and record its physical cash and/or digital value. Save the transaction to create the partition and immediately update the wallet balance and activity.

**Spreadsheet/TSV import and portable backup/restore are not supported user workflows.** The wallet is designed for one owner and one phone; it does not synchronize or transfer wallet data between devices.

## Current capabilities

- User-defined partitions; names and counts are not hard-coded.
- Transactions can contain multiple linked partition movements.
- A unified composition editor keeps physical cash denominations and the precise digital amount available together, without requiring a payment-mode choice.
- Physical denominations are presented vertically in ascending order, with increment/decrement controls and direct count editing.
- Selected partitions remain visible in a horizontal strip; one partition's composition is edited at a time.
- Digital transfers can be created as equal-and-opposite source/destination movements in one transaction. Transfers do not become income or spending in consolidated totals.
- Partition balances and cash/digital composition are derived from ledger movements, not independently mutable totals.
- Activity supports text search, partition filters, date navigation, grouped movement detail, and transaction editing/deletion with an undo window.
- Cash reconciliation compares a physical count with the ledger-derived cash amount; it does not silently post adjustments.
- Recent descriptions are suggested during entry while the description field remains free-form.
- A service worker caches the app shell for offline use. The app avoids remote font and CDN dependencies.

## Accounting and data integrity

Physical cash is tracked by denomination; digital money is tracked as a precise numeric amount. Movement totals must be finite and representable in whole PHP cents. Negative denomination counts and digital amounts represent outflows. A denomination exchange may change physical composition while leaving total value unchanged, so zero-net composition changes are retained.

A transaction's linked partition movements remain grouped under one transaction description. Balances are always derived from the ledger. The app does not infer income or expense categories from movement signs or partition names.

Legacy records may contain date labels without a year. Their original labels are preserved in IndexedDB; date filtering applies the documented legacy-year interpretation without rewriting the stored label.

## On-device storage and privacy

The wallet stores transactions in the browser's IndexedDB database on the phone. IndexedDB is the sole authoritative live wallet store; balances are derived from ledger movements. The app works offline and does not send transaction records to a server.

Where the browser supports it, the app requests persistent storage and checks whether the browser granted it. The app remains usable if the API is unavailable or the request is denied. A granted persistent-storage status reduces the risk of automatic browser eviction; it is not a backup and does not guarantee recovery.

**Important data-loss limitation:** clearing the app's site data, deleting or resetting the browser profile, uninstalling/resetting the browser, losing or damaging the phone, or a browser/platform failure can permanently erase the wallet. There is no built-in export, import, restore, cloud sync, or cross-device recovery mechanism. Keep the phone and its browser profile safe.

## TypeScript runtime and development checks

The maintained TypeScript sources compile to browser JavaScript:

- Domain calculations and validation: `src/domain.ts` → `js/domain.js`
- IndexedDB persistence: `src/storage.ts` → `js/storage.js`
- Rendering and view models: `src/view.ts` → `js/view.js`
- Unified movement composition: `src/movement-form.ts` → `js/movement-form.js`
- Navigation and toast behavior: `src/ui-controller.ts` → `js/ui-controller.js`
- Cash reconciliation: `src/reconciliation-controller.ts` → `js/reconciliation-controller.js`
- Backup and restore: `src/backup-controller.ts` → `js/backup-controller.js`
- Transaction lifecycle: `src/transaction-controller.ts` → `js/transaction-controller.js`
- Offline app shell: `src/service-worker.ts` → `service-worker.js`

Generated browser scripts are compiler-verified in CI. Storage uses DOM/IndexedDB types and the service worker uses the WebWorker type library in separate strict TypeScript configurations. Keep generated files synchronized with their TypeScript sources:

```bash
npm run build:types
npm run typecheck
npm test
npm run test:e2e
```

Run `node scripts/benchmark-backup-format.js` to reproduce the synthetic 1,000-transaction size comparison. These fixtures are synthetic and contain no owner data.

The CI workflow selects verification from the complete changed-file set. The Regression tests workflow always installs dependencies, runs `npm run validate:agent`, and runs `npm test`; the selected scope controls the more expensive checks.

### Verification matrix

| Change scope | Generated TypeScript output | Strict TypeScript | Chromium E2E | Pages artifact | Benchmarks |
| --- | --- | --- | --- | --- | --- |
| Documentation-only | Skipped | Skipped | Skipped | Skipped | Skipped |
| UI, runtime, or PWA | Verified | Run | Run | Built and validated | Skipped |
| Storage or domain | Verified | Run | Run | Built and validated | Run |
| Full / unknown | Verified | Run | Run | Built and validated | Run |

The docs-only path is deliberately narrow: every changed path must be a Markdown/text documentation file or be under `docs/`. It still runs the repository-contract validator and the full Node regression suite. It skips generated-output comparison, strict TypeScript, Chromium installation/E2E, the Pages artifact build, and storage benchmarks.

The workflow fails closed to the full suite when the changed-file list is empty, unsafe, incomplete, or unavailable; when a pull-request file count does not match the complete API result; when a push comparison is invalid, truncated, or incomplete; when a path is unclassified; or when a workflow, manifest, dependency, repository-contract, or change-classifier path changes. Manual dispatches and pushes to `main` always select the full suite. In particular, changes anywhere under `.github/`, to `agent-repo.json`, `AGENTS.md`, `AGENTS.index.json`, `CORE_RULES.md`, package manifests/lockfiles, `.npmrc`, or the CI classifier/tests require full verification.

### Dependency and benchmark caches

- **npm dependencies:** `actions/setup-node` uses its npm cache with `package-lock.json` as the dependency path. A lockfile change changes the cache key; the workflow still runs the dependency-install step on every job.
- **Playwright browser binaries:** the browser cache key is `playwright-${{ runner.os }}-${{ hashFiles('package-lock.json') }}`. It is restored only for UI, storage, and full scopes. Chromium is installed when that exact OS/lockfile cache is absent; browser dependencies are installed for each browser-enabled run.
- **Canonical IndexedDB benchmark evidence:** `.benchmark-cache/result.txt` is keyed by runner OS plus the hashes of `src/storage.ts`, `js/storage.js`, `js/domain.js`, `scripts/benchmark-ledger-indexeddb.js`, `package-lock.json`, and `tsconfig.storage.json`. A change to any input invalidates the cached result and reruns the expensive browser IndexedDB candidate benchmark. A cache hit reuses only that exact-input benchmark result; canonical-ledger representation benchmarks still run whenever the selected scope enables benchmarks.

These caches accelerate repeated equivalent work; they do not replace the required checks or allow stale evidence to stand in for changed inputs.


## Deterministic UI quality gates

The dedicated **Deterministic UI quality** GitHub Actions workflow runs the non-AI UI checks against the exact PR head and every main push:

- **Accessibility:** axe-core WCAG 2.0/2.1/2.2 A/AA scans across the primary screens and representative dialog states. Critical and serious findings block; moderate/minor findings remain visible in the report until explicitly ratcheted down.
- **Responsive geometry:** horizontal-overflow checks and 44px minimum touch-target assertions across 360px, 390px, 768px, 1024px, and 1440px layouts using synthetic long-content data.
- **Visual regression:** deterministic screenshot fingerprints across phone and desktop viewports. The browser, runner, locale, timezone, color scheme, and reduced-motion setting are pinned; visual changes require an intentional baseline update. PR CI compares against the committed 29-state fingerprint baseline and never accepts changes automatically. For an intentional visual change, use the manual workflow-dispatch baseline option, review the uploaded `visual-baseline.json` and screenshot PNGs, then replace the committed baseline explicitly.
- **Lighthouse:** three mobile lab runs with pinned simulated mobile throttling against the built local Pages artifact. The report retains each run and publishes medians for Performance, Accessibility, Best Practices, LCP, CLS, TBT, FCP, and transfer size. Budgets remain report-only until the first three-run baseline is collected on canonical `main`; earlier unthrottled measurements are not used to set mobile thresholds. Lab TBT is not field INP.
- **Markup and assets:** HTML validation, CSS rules, manifest/icon existence, local HTML references, unique IDs, and service-worker precache integrity.

The serialized merge gate requires **Regression tests**, **Agent task graph audit**, **Branch lifecycle audit**, and **Deterministic UI quality** to pass on the exact PR head before integration.

Install the pinned top-level tools and run the checks locally:

```bash
npm run ui-quality:install
npm run ui-quality
```

Machine-readable reports and the captured screenshot PNGs are written under `artifacts/ui-quality/` and uploaded by GitHub Actions, including accessibility findings, 44px target measurements, responsive geometry, visual differences, Lighthouse run details, and markup diagnostics. All browser data is synthetic. These checks do not replace real-user ease/SUS feedback, field Core Web Vitals, or physical Android acceptance.

## Design prototypes

The independently published prototype gallery is available at [Design explorations](./design/index.html). It preserves the original Round 1 concepts and provides a separate set of Round 2 concepts. All preview pages use synthetic sample data and do not read or modify the live wallet.

- Round 1 archive: `design/round-1/choice-1.html` through `choice-4.html`
- Round 2 explorations: `design/round-2/choice-1.html` through `choice-4.html`

Round 2 is checked with prototype-specific Playwright navigation, denomination/Digital total interaction, responsive measurements, and same-viewport screenshot capture. The screenshots are reviewed separately; automated tests do not substitute for design judgment.

## Run locally

Use the built-in Node development server (Node is already required for the project checks):

```bash
npm run dev
```

Open http://localhost:5173. The server binds to localhost, serves only the app assets in agent-repo.json's Pages allowlist, sends no-store responses, and rejects traversal and unlisted paths. It does not serve README files, agent rules, source, tests, or historical reference exports. The production service worker is intentionally not registered on the `localhost` development origin, so edited files are loaded directly rather than from an app-shell cache. Production and the dedicated offline E2E continue to exercise the service worker.

Before pushing, run the local deterministic verification path:

```bash
npm run verify:local
```

This regenerates the committed TypeScript-authored browser runtime, runs all strict TypeScript configurations, executes the Node regression suite, and validates the repository contract. It does not install Chromium or run the larger browser/performance benchmarks; the full GitHub Actions checks remain required.

## Deploy with GitHub Pages

1. In the repository, open **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **GitHub Actions**.
3. Open **Actions → Deploy GitHub Pages** and run the workflow on `main` (subsequent pushes to `main` deploy automatically).
4. Open [the published Wallet Money Tracker](https://afthen.github.io/wallet-money-tracker/) on Android Chrome.
5. Use Chrome's **Install app** or **Add to Home screen** action.

Automated Chromium checks do not establish physical Android installation, keyboard/touch behavior, offline relaunch, service-worker update, or IndexedDB continuity on an actual device.
