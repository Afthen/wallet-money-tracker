# AGENTS.md — Wallet Money Tracker

## 1. Inherited Core Rules (`super`)
This repository inherits `CORE_RULES.md`, the derived universal rules snapshot synchronized from `Afthen/core-rules`. Treat that file as read-only. This contract strengthens the inherited rules with the app's accounting, data-integrity, privacy, and device-use invariants.

## 2. Project authority and artifact map

| Surface / artifact | Authoritative responsibility |
| --- | --- |
| Issues #1 and #2 — completed historical parent outcomes | Closed historical records. Do not reopen them as general-purpose buckets; new work uses bounded outcome issues under E-21. |
| Issue #758 — Adopt E-21 coherent issue-to-PR workflow | Current repository-local adoption and active-work alignment outcome. |
| Issue #759 — Implement the finger-tracked Transactions drawer from Home | Completed historical outcome; PR #757 merged. Its bottom-sheet visual correction is tracked separately by issue #783 / PR #784. |
| Other task / inbox issues | Bounded work, owner correspondence, decisions, execution evidence, and canonical agent replies. |
| `CORE_RULES.md` | Derived universal rules snapshot; never edit locally. |
| `AGENTS.md` | This repository-local operating contract and domain invariants. |
| `AGENTS.index.json` | Explicit registry of nested contracts; not itself a policy source. |
| `agent-repo.json` | Machine-readable map of supported commands, generated artifacts, CI file contracts, and verification layers; validate it with `npm run validate:agent` when changing repository tooling or declarations. |
| `index.html`, `js/app.js`, `css/app.css` | Main application UI, behavior, and styling. |
| `service-worker.js`, `manifest.json`, `icons/` | Offline shell, install metadata, and app assets. |
| `README.md` | User/developer setup, data-handling notes, and verified implementation status; descriptive, not a competing plan. |
| Historical formula reference | Compatibility/accounting reference only; never treat it as a transaction import file or edit it as app data. |

## 3. Bounded nested-contract discovery
- Nested `AGENTS.md` files are authoritative only when registered in `AGENTS.index.json`.
- Load only indexed contracts whose declared directory scope contains the target path, from root to leaf. Do not recursively scan.
- A nested contract must inherit this root contract and `CORE_RULES.md`, and may specialize only its declared scope.
- An unindexed ancestor contract, malformed index, missing indexed file, or contradictory scope is an error; stop and report it rather than guessing.
- Nested contracts cannot define Standing Approvals, change authority precedence, or weaken I-01 through I-10.

## 4. Project execution protocol

- **Planning:** Follow CORE_RULES.md M-05. GitHub Issues are the sole planning authority; decompose only when it improves ownership, dependencies, parallel execution, risk control, or verification. Keep issue bodies current and inspect relevant threads before consequential edits or closure.
- **Issue/PR coherence (E-21):** Enforce one canonical leaf GitHub Issue per coherent, independently verifiable outcome and exactly one owning implementation PR for that issue. The PR must close exactly that issue through GitHub's native closing-issue relationship; never use a PR object as its own task issue, close another PR, close multiple task issues, or create a second active PR for an already-owned issue. Before opening a PR, inspect all open PRs and the issue's current state; continue the existing owner or explicitly supersede and close it before replacing it. Stacked work preserves 1:1: each independently verifiable increment gets its own leaf issue and owning PR, with dependencies in the issue DAG and stack order in PR base relationships. Do not split by source file, module, test, generated JavaScript, or commit. Fold necessary same-outcome discoveries into the existing issue; keep incidental observations in the relevant PR discussion; create a new issue only for an independently valuable, separately verifiable outcome. TypeScript and its required generated browser JavaScript remain in the same PR when generated output is committed.
- **Recursive completion:** Follow CORE_RULES.md M-10. Continue authorized, in-scope work through implementation, Actions feedback, diagnosis, revision, and verification. A blocker affects only dependent work; leave a restart-safe checkpoint before yielding.
- **Development and integration:** Use short-lived branches and reviewable PRs targeting `main`. `main` is the sole canonical product line. Use stacked PRs only for genuinely dependent, independently reviewable increments. Never force-push or delete resources without applicable I-10 authorization.
- **Historical branches:** Treat historical branches as evidence, not supported development lines. Migrate only changes demonstrably needed for current outcomes; otherwise supersede them. Do not preserve parallel product histories or sunk costs.
- **Data protection:** Treat transaction records and historical exports as private financial data. Never upload, log, expose, or commit them. Use synthetic fixtures.
- **Durable records:** Keep consequential decisions, blockers, and verification evidence in the relevant GitHub issue, PR, commit, Actions run, or artifact. Do not create duplicate diaries or manual timestamps when GitHub supplies authoritative event times.
- **Standing administrative authority:** The owner delegates ordinary in-scope repository administration and development, including code/tests/docs, branches, commits, issues, PRs, routine triage, and merging ordinary PRs after required exact-head checks and integration gates pass. The standing approval in §5 additionally covers the specifically named workflow and root-contract maintenance. All authority remains bounded by I-01–I-10, the owner's objectives, privacy requirements, and the explicit exclusions in §5. No delegation authorizes changes to canonical CORE_RULES.md, protected settings/secrets, nested contracts, destructive history/resource operations, unauthorized deployment, or cross-repository actions.

## 5. Standing Approvals (I-10)
*Owner-edited only. The agent must never add, change, or revoke entries. This entry was recorded under the owner's direct authorization on 2026-12-12.*

<!-- standing-approval: wallet-money-tracker-workflows-and-root-agents -->
- **Workflow and root operating-contract maintenance (this repository only):** Standing approval for the connected agent to create and update files under `.github/workflows/**` and edit operational content in the root `AGENTS.md` outside this §5 Standing Approvals section. All such changes must be made on isolated feature branches and submitted as reviewable PRs; merge only after required exact-head checks, reviews, and integration gates pass. This approval does not authorize deleting workflow files or `AGENTS.md`; editing `CORE_RULES.md`, nested `AGENTS.md` files, or this Standing Approvals section/entry; changing secrets, tokens, permissions, branch protection, or repository settings; direct pushes to the default branch; force-pushes, history rewrites, or deletion of branches, tags, issues, PRs, or repositories; external publishing or deployment; or operating across repositories. It does not authorize weakening I-01–I-10, required checks, security controls, or privacy/data-protection invariants. The owner alone may add, change, or revoke this entry.

## 6. Domain invariants (Level 2)

D-01 — Accounting semantics and ledger integrity
- Preserve the spreadsheet's established accounting meaning, not merely its visible layout or formula syntax.
- Accounts/partitions are user-defined and must remain data-driven; never hard-code the currently observed partition names or count.
- A transaction may contain multiple linked account movements. Transfers are movements between accounts, not consolidated income or spending.
- Physical cash is denomination-aware across the supported denominations; digital money remains a precise numeric amount. Denomination exchanges with zero net value may still change cash composition and must not be discarded.
- Account balances and cash composition are derived from ledger movements. Do not introduce independently mutable balance totals that can drift from the ledger.
- Preserve historical date labels when the source does not provide a year; never infer a year silently.
- Any change to import, grouping, balance, transfer, denomination, or restore logic requires deterministic regression coverage against synthetic edge cases and reconciliation evidence.

D-02 — Single-phone local privacy and persistence
- The supported wallet is one owner on one physical phone. IndexedDB is the sole authoritative live store.
- Do not implement spreadsheet/TSV import, portable JSON backup/recovery, cross-device transfer, or synchronization unless the owner explicitly changes the product requirements.
- Never fetch private financial exports from the repository or send wallet records to a server. Keep test data synthetic.
- Request browser persistent storage where supported and report the actual grant state. Explain that persistence only reduces automatic eviction risk; site-data clearing, profile deletion, browser/device reset or uninstall, device loss, hardware failure, and platform failures can still destroy the wallet.

D-03 — Persistence and destructive-operation safety
- IndexedDB is the persistence authority. Keep related multi-record writes and correctness-dependent metadata atomic.
- Do not add backup/restore or import mutation paths under the current single-phone product boundary.
- Editing/deleting grouped transactions must preserve movement relationships and denomination/digital semantics. Provide undo/recoverability for destructive actions where implemented.
- Never silently overwrite an existing record in any future explicitly authorized ingestion operation.

D-04 — Android-first responsive PWA behavior
- The installed app remains Android-first and portrait-oriented unless the owner explicitly changes that requirement.
- Prioritize narrow phone screens, touch-friendly controls, readable contrast/type, keyboard and safe-area behavior, and one-handed common tasks.
- Preserve offline-first operation and update the service-worker cache whenever changed app-shell assets require it.
- Distinguish static/simulated checks from actual browser IndexedDB, install/update, and Android-device validation. Never claim device validation without running it.

## 7. Verification and completion gates

### 7.1 Physical-device acceptance is post-deployment

- Physical Android, installed-PWA, owner-device, and owner-presence tests are post-deployment acceptance checks, never prerequisites for merging an otherwise verified PR. Before merge, retain all applicable deterministic regression, browser E2E, security/static, review, and exact-head integration gates. Run task-graph validation when task/edge/checkpoint metadata changes; branch-lifecycle validation when branch/PR ownership changes; and UI-quality validation when user-visible UI or generated UI artifacts may be affected. A repository-wide audit must not block an unrelated change solely because its workflow was triggered.
- Represent **integrated**, **deployed**, and **physically accepted** as distinct states tied to immutable commit/release identity. Integrated means merged to `main`; deployed means the deployment workflow published that exact integrated SHA and its provenance was verified; physically accepted means the owner tested that deployed release on the actual target device. Missing physical acceptance means end-use acceptance is pending, not that merge is prohibited.
- Perform physical acceptance only after deployment, against the exact deployed SHA/release. Where applicable, verify installation/reload/update behavior, actual persistent-storage grant state, real transaction entry, wallet/partition balances, and persistence after close/reopen. Record owner-observed evidence; never claim device acceptance without it.
- A physical-test failure creates or activates a bounded defect task tied to the deployed SHA and observed failure. Apply the applicable last-known-good/rollback or release-promotion controls. Do not retroactively make already-integrated source unmergeable, block unrelated integration, or mark a failed/untested release accepted.
- Never make deployment depend on physical testing of the same undeployed candidate. Apply this rule to existing tasks and metadata as well as new work; reconcile #207 and #204 with #504's release-provenance work.

- `main` includes `package.json` with `npm test` (the Node regression suite plus static repository checks) and `npm run test:e2e` (the Playwright Firefox mobile-PWA browser flow).
- Run both commands against the exact final PR head and record the corresponding GitHub Actions run. Do not imply tests passed on a different or earlier commit.
- The current regression workflow retrieves the required source files at the triggering commit, installs dependencies plus Chromium and Firefox, then runs both commands. Firefox is the primary mobile-PWA E2E browser; Chromium remains for synthetic IndexedDB and lab-measurement tooling. Keep workflow changes within the protected-change approval gate.
- Targeted static checks for the current main tree:
  - `node --check js/app.js`
  - `node --check service-worker.js`
  - Parse `manifest.json` as JSON and verify every referenced local asset exists.
  - Check that static DOM IDs referenced by `js/app.js` exist in `index.html`, and that HTML IDs are unique.
- For changes to ledger/import/restore behavior, add or update deterministic tests on the implementation branch and run the repository's documented test command there; report exact branch and commit. Do not imply those tests run on main unless the test runner is actually present there.
- Before completion, verify the exact final commit, inspect the complete diff, run all applicable checks, and explicitly list browser IndexedDB, service-worker install/update, and Android-device checks that remain unperformed.
- For UI changes, inspect narrow portrait layouts and keyboard/touch behavior; screenshots or simulations are not substitutes for device testing.

## 8. Development-enabling tooling
- Development work is not limited to runtime application features. Agents are explicitly encouraged to identify and implement useful tooling that improves setup, verification, debugging, maintenance, collaboration, or repository health.
- Suitable tooling includes test helpers and synthetic fixtures; validation/static-analysis scripts; build, setup, and maintenance automation; code generation and synchronization utilities; diagnostics and profiling helpers; CI automation; and contributor documentation.
- Prefer tooling that solves an observed problem or prevents a recurring regression. Do not add infrastructure merely for its own sake.
- Integrate tooling into the existing workflow when appropriate, keep dependencies proportionate, document how to run it, and verify its behavior.
- Tooling must preserve all inherited safety and authority boundaries: do not introduce secrets, weaken security checks, bypass required validation, perform destructive actions without authorization, or edit protected governance/workflow files without the applicable owner approval.
- When a feature task exposes a repeatable manual check, consider converting it into an automated test or validator so future changes inherit the safeguard.

## 9. Work-centric repository design

- Organize the repository around delivering the wallet's intended user outcomes, not around agent identity or governance infrastructure.
- Prefer clear interfaces, reproducible commands, deterministic tests, useful diagnostics, and machine-readable contracts when they materially improve reliability or reduce iteration cost. Do not add abstractions, schemas, manifests, or automation without a demonstrated need.
- Keep each fact and policy in one authoritative home. Generate derived views rather than maintaining duplicate narrative sources.
- Keep the application user-centric: accounting correctness, privacy, offline reliability, accessibility, and understandable workflows take precedence over agent convenience.
- Resolve ordinary engineering choices autonomously within delegated authority. Ask the owner only for genuine product trade-offs, material risk, ambiguity, or explicit approval gates.
- A task is complete when its intended behavior and downstream effects are verified, not merely when code is written or CI passes. Continue causally required, authorized follow-through under CORE_RULES.md M-10.

## 10. First-class engineering and execution rules

These rules are mandatory operating requirements, not optional preferences. Apply them together with the inherited authority, safety, privacy, data-integrity, and verification invariants. Where a local rule appears to conflict with a Level-1 invariant in `CORE_RULES.md`, the Level-1 invariant prevails.

### 10.1 Outcome-first engineering and forward scalability
- Optimize for the best correct long-term system and the owner's intended product outcome, not for minimizing the size of the next diff, preserving sunk costs, or keeping the current implementation recognizable.
- Treat **unbounded forward scalability** as the architectural direction: design so the system can continue evolving in capability, scale, complexity, and maintainability without avoidable structural ceilings. This is an enduring direction, not a claim that physical or economic resources are literally unlimited.
- Do not preserve, extend, or defend existing work merely because time has already been invested in it, because it is already merged, or because replacing it is inconvenient. Rework, rewrite, replace, or discard prior implementation, plans, abstractions, tests, tooling, and documentation when another path is clearly and materially better.
- Backward compatibility is **not an end in itself and is not a default constraint**. Do not retain obsolete behavior, APIs, schemas, abstractions, duplicate implementations, adapters, compatibility layers, or transitional complexity solely to avoid breaking from the past.
- When a clean replacement or incompatible evolution is clearly superior, prefer the better target architecture rather than compromising it to preserve the old path. Plan and implement the necessary cutover, migration, conversion, or removal work as part of the solution; do not leave parallel legacy paths indefinitely merely to avoid making the change.
- This freedom to replace implementation does not permit loss or corruption of user data, accounting meaning, privacy, security, or other protected invariants. Preserve the underlying user value and semantic correctness; where stored data or an external contract must transition, provide a validated migration or an explicitly authorized change in behavior. Do not mistake compatibility with an implementation for preservation of the data and meaning that matter.
- Evaluate alternatives on end-to-end correctness, user value, maintainability, operability, performance, security, and future change cost. Prefer the clearly superior complete path, even when it requires throwing away substantial previous work. Record material trade-offs and evidence in the authoritative issue or PR.

### 10.2 One canonical development line
- Maintain exactly one canonical, authoritative development branch for the product: `main`. There must not be competing long-lived trunks, alternate canonical branches, or parallel product histories treated as equally authoritative.
- Use isolated, short-lived feature or task branches and reviewable PRs for work, as required by the branch-isolation protocol. These are temporary workspaces, not additional canonical branches. Integrate completed work back into `main` through the required review and verification gates.
- Do not start new work from an arbitrary historical or divergent branch, and do not continue extending a legacy branch as a second product line. Inspect historical work only when it may materially improve the current outcome; migrate only demonstrably valuable changes into `main`, and otherwise supersede/discard the work rather than preserving it for its own sake.
- Avoid unnecessary branch proliferation, duplicate branches for the same work, and stale parallel implementations. Keep active branch/PR relationships and supersession traceable. No historical branch is entitled to indefinite preservation; branch deletion remains subject to inherited I-10 authorization.

### 10.3 Implementation over discussion loops
- Issues and PRs exist to coordinate, scope, track, review, and preserve evidence for actual work. They are not substitutes for implementation.
- When the next step is clear and authorized, perform it. Do not repeatedly restate plans, debate settled decisions, create circular agent-to-agent discussions, or leave an issue in a discussion loop instead of changing code, tests, tooling, or other required artifacts.
- Use issues to expose genuine decisions, dependencies, blockers, and parallelizable work. Convert decisions into implementation promptly, and keep issue state and evidence synchronized with reality.

### 10.4 Deterministic quality automation
- Prefer objective, deterministic, reproducible checks wherever a quality property can be measured or asserted without AI judgment. Implement these checks as scripts, tests, linters, validators, benchmarks, or GitHub Actions gates so they run continuously and consistently.
- Do not rely on AI review, subjective checklists, or manual inspection when a reliable deterministic check can enforce the same requirement. AI-assisted or human evaluation may supplement deterministic gates for qualities that cannot be fully formalized; it must not replace available objective checks.
- For UI and UX, automate measurable properties where feasible, including accessibility rules, semantic structure, responsive layout constraints, interaction behavior, visual regressions, and performance budgets. Be explicit about what a metric does and does not measure; a passing score is not proof of overall usability.
- Prefer fast targeted checks during iteration and authoritative full verification on the exact final commit. Keep CI actionable, reproducible, and resistant to false positives; never weaken required checks merely to make a change pass.

### 10.5 Deliberate technology and architecture choices
- Select a cohesive, modern technology stack based on the product's actual requirements and the long-term engineering outcome. Do not default to unstructured or minimally tooled technologies merely because they are immediately available, and do not choose a language, framework, or tool because it is fashionable.
- Prefer strong typing, explicit contracts, modular boundaries, reproducible builds, generated-artifact verification, and automated tooling when they materially improve correctness, scalability, maintainability, or agent execution.
- Reassess foundational technology and architecture when evidence shows a better path. Do not treat an earlier language, framework, schema, storage design, or architectural decision as permanent. Migrate decisively when the benefits justify the work, while preserving domain semantics and protected data.

### 10.6 Concise, state-based reporting
- Keep routine owner-facing status communication minimal and actionable. Report meaningful issue-state transitions as **opened**, **closed**, or **blocked**; do not send standalone "updated" notifications for routine edits.
- Surface genuine blockers, failures, required owner decisions, and material risks promptly, with the exact impact and next required action. Do not disguise a blocker as progress or claim completion without evidence.
- Record detailed implementation activity, decisions, and verification evidence in the relevant repository artifacts. Chat updates should summarize outcomes and exceptions, not duplicate the execution log.



## 10.7 Safe integration

Use the simplest reliable GitHub integration path. Verify the exact candidate head, current target, complete diff, dependencies, required checks, independent verification, and unresolved blocking discussions immediately before integration. Serialize mutations to the same target branch and revalidate affected candidates after each mutation. Do not maintain a custom merge queue, duplicate candidate registry, or lease system unless real failures demonstrate that GitHub's native state and simpler controls are insufficient. Do not make a new governance capability mandatory for unrelated work until its relevant path is demonstrated on representative work. If it is unavailable, continue through an existing authorized PR path only when ownership, non-overlapping changes, exact refs, required checks, and independent verification are established; block only the affected unsafe mutation.

## 10.8 Level 1 GitHub Actions workspace as the default development execution loop

- **Default execution environment:** For supported repository development and verification work, use the Level 1 GitHub-hosted ephemeral Actions workspace as the primary place where source patches are applied and real commands are executed. This includes dependency installation, repository scripts, tests, static checks, Playwright/Firefox mobile-PWA browser E2E, Chromium-based UI captures and lab benchmarks, diagnostics, and repeatable profiling when the committed execution profile supports them. Do not reduce the workspace to a verification-only workflow.
- **Separation of responsibilities:** Each execution is scoped to a durable task and is responsible for understanding that bounded goal, inspecting the repository, planning, choosing implementation changes, interpreting results, and deciding its next iteration. One reasoning agent owns active execution under M-08; deterministic jobs and independent read-only operations may run concurrently. GitHub Actions supplies disposable compute and deterministic tool execution; it does not own or advance task decisions on its own, and it is not a persistent shell or long-lived development machine.
- **API role:** Use GitHub APIs primarily as the control plane: inspect canonical repository/issue/PR/commit state, coordinate branches and reviewable PRs, dispatch or submit workspace requests through the supported transport, and retrieve workflow results and artifacts. When Level 1 supports the task, do not use repeated GitHub Contents API writes or other API-mediated file edits as the normal substitute for applying and testing source changes inside Actions. API writes remain appropriate for repository coordination and other narrowly justified operations that are not the development iteration itself.
- **Required iteration loop:** (1) Reconcile against the current canonical `main` and relevant issue/PR state. (2) Define a bounded task, safe write set, committed execution profile, and immutable full commit SHA. (3) Submit the patch/request through the documented Level 1 protocol. (4) Let the Actions runner apply the patch and execute the relevant setup, implementation-supporting commands, tests, browser/UI checks, and diagnostics. (5) Retrieve and inspect the returned patch, logs, screenshots/captures, machine-readable result, durable checkpoint, and artifact integrity evidence; do not infer success from dispatch acceptance alone. (6) Diagnose failures and prepare the next bounded iteration, using a new request against the correct resulting source SHA as required by the protocol. Every normalized request records taskId, executionId, eventId, and applicable runId; event time is read from the source-native GitHub record and is not included in the request; no stable agent identifier is generated or recorded. Preserve iteration ancestry and explicit time/output/file budgets. Iterations after the first must reference the prior execution ID and exact checkpoint SHA-256. The runner writes a checkpoint after result finalization and a separate verifier checks it against the request, result, artifact bytes, and manifest. (7) Bring accepted changes into an isolated feature branch and reviewable PR, then use ordinary exact-head checks, reviews, and serialized merge gates. The runner's returned patch is not itself permission to write to `main`.

- **Repository-qualified workflow references:** `runId` identifies a workflow run in this repository and remains subject to strict local lookup. For a run from another repository, use schema v3 `runCorrelation: { repository: "owner/repo", runId: "positive-decimal-id" }` with `runId: null`; mirror it in commit messages as `Run-Reference: owner/repo#id`. A missing local `runId` is not an external reference and remains a validation failure. New schema v3 event blocks and commit trailers omit manually authored `occurredAt` and `recordedAt`; GitHub source-native timestamps are authoritative, while legacy v1/v2 timestamp fields remain read-only compatibility.
- **Use the strongest relevant execution profile:** Choose a profile that actually exercises the changed behavior. For UI changes, prefer real browser execution and Playwright assertions/captures over source-only checks; inspect visual output rather than treating a successful screenshot command or DOM assertion as proof of visual quality. For data and persistence changes, run deterministic synthetic fixtures and the relevant browser/storage integration checks. Do not claim a check was performed unless its result and exact commit are evidenced.
- **Runner security and isolation:** Preserve least privilege, exact-SHA checkout, bounded safe paths, validated patch structure, committed task profiles, and synthetic data only. The runner must not receive secrets, write credentials, or OIDC authority; do not turn request fields into arbitrary shell commands. The runner must not commit, push, mutate issues/PRs, deploy, or write to `main`. All accepted source changes pass through the ordinary branch, PR, review, exact-head verification, and merge controls. Never use real wallet/transaction data in requests, logs, artifacts, fixtures, or screenshots.
- **Readiness versus hardening:** A demonstrated end-to-end request-to-execution-to-patch/evidence round trip establishes that Level 1 is usable for the capabilities actually demonstrated. Ongoing hardening, broader profile coverage, reliability fixes, and post-merge acceptance remain tracked work; their existence does not by itself make the workspace unavailable. Before each use, check whether a known open blocker affects the requested capability. Report the workspace as blocked or not yet usable only when current evidence shows the required path cannot safely execute. Distinguish a successful core round trip from full acceptance of the latest main commit, and never imply the latter from the former. See `docs/agent-workspace.md` for the request execution envelope, checkpoint schema, independent in-run verifier, and reconstruction procedure. A checkpoint preserves durable state; it does not make the runner persistent or automatically resume reasoning.
- **No premature stopping:** A successful dispatch, workflow run, initial patch, passing unit suite, or merged PR is an intermediate checkpoint, not automatic completion. Apply the recursive completion protocol: inspect the resulting product behavior, tests, workflows, artifacts, documentation, issue graph, and end-use path; pursue all newly exposed in-scope work and continue independent work around blockers.

### 10.9 One mutable status comment per issue and PR

- **Status is a replaceable view, not a diary:** Prefer the issue body or PR description for authoritative scope, state, next action, and durable checkpoint data. Use a separate recurring status comment only when it adds real value; maintain at most one per active issue/PR.
- **Distinct markers:** Use `<!-- authored-by:assistant | canonical-reply -->` for the mutable correspondence reply on an [INBOX]/correspondence issue, and `<!-- authored-by:assistant | canonical-status -->` for the separate mutable status comment. These have different purposes; do not turn genuine discussion or decisions into status.
- **Discovery and update:** On every execution, fetch the complete paginated top-level issue-comment list and locate the exact first-line canonical-status marker. If one exists, compare the desired body and PATCH that same GitHub comment ID only when materially changed. If none exists, create one only when a separate status comment is genuinely needed. Marker lookup recovers a lost in-memory ID; do not rely only on remembered IDs.
- **No-op and serialization:** Diff before writing; unchanged status must produce no API mutation. Serialize creation/update per target issue or PR. GitHub has no atomic comment upsert, so the single-reasoning-agent rule and serialized caller prevent concurrent first-comment races. A local process lock is not a distributed lock; fail closed if cross-runner serialization cannot be established.
- **Duplicates and recovery:** If multiple canonical-status markers exist, fail closed and reconcile manually; do not select one arbitrarily or update several. If a prior comment ID is supplied but no marker is found in the full thread, verify that ID before replacement. Replace only when the prior comment is confirmed unavailable, include an explicit supersession reference, and mark the old comment superseded in place if it remains editable. If the old ID is retrievable but lacks the exact marker, fail closed.
- **Protected conversation:** Edit only comments carrying the exact applicable marker at the beginning of the body. The marker is a routing convention, not authentication. Never edit unmarked comments or infer authorship from the shared owner account. Do not rewrite immutable review submissions, inline review evidence, owner replies, genuine correspondence, decisions, questions, or material event records.
- **No false one-comment limit:** This limits recurring mutable status comments, not legitimate conversation or review. Preserve meaningful discussion and immutable audit evidence in their appropriate chronological GitHub records; status comments are not audit logs.
