# AGENTS.md — Wallet Money Tracker

## 1. Inherited Core Rules (`super`)
This repository inherits `CORE_RULES.md`, the derived universal rules snapshot synchronized from `Afthen/core-rules`. Treat that file as read-only. This contract strengthens the inherited rules with the app's accounting, data-integrity, privacy, and device-use invariants.

## 2. Project authority and artifact map

| Surface / artifact | Authoritative responsibility |
| --- | --- |
| Issue #1 — Complete core data-management workflows | Current bounded objective and decomposition for core data-management work; maintain its body as current truth and use its thread for chronological correspondence. |
| Issue #2 — Android-first UI/UX | Product direction and design/implementation follow-up; coordinate with #1 and avoid duplicating its data-integrity scope. |
| Other task / inbox issues | Bounded work, owner correspondence, decisions, execution evidence, and canonical agent replies. |
| `CORE_RULES.md` | Derived universal rules snapshot; never edit locally. |
| `AGENTS.md` | This repository-local operating contract and domain invariants. |
| `AGENTS.index.json` | Explicit registry of nested contracts; not itself a policy source. |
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
- **Planning:** Follow CORE_RULES.md M-05: GitHub Issues are the sole authoritative planning DAG. Use issue #1 as the existing bounded core data-management objective, not as a special root or Master Plan. Maintain each issue body as current truth, use issue threads for chronological correspondence, and re-fetch the latest body/thread before edits. Issue #2 is a separate UX objective and remains linked where its work intersects #1. Create or decompose ordinary issues only when doing so materially improves ownership, parallel execution, risk control, or verification. Do not create separate planning documents, duplicate roots, or artificial hierarchy.
- **Recursive completion / end-to-end execution:** Do not stop merely because the initial task list or explicitly enumerated subtasks are complete. Before declaring a workstream complete, inspect the resulting implementation, tests, CI, documentation, issue/PR graph, and user-facing workflow for newly exposed gaps or dependent work. Create or update the appropriate linked task issues, then execute every newly discovered task that is within the owner's objectives, standing authority, repository scope, and applicable approval gates. Repeat this discovery-and-execution cycle after each meaningful completion until no further in-scope executable work remains. Do not defer actionable follow-through simply because it was not in the original checklist. If a path is blocked by an I-10 approval, missing owner decision, unavailable capability, or external dependency, record the exact blocker and continue with independent executable work; report completion only when all executable work is done and remaining work is explicitly blocked or intentionally deferred with rationale.

- **Branch isolation:** Work on a named, short-lived feature branch and reviewable PR targeting `main`. Do not push directly to `main` or rewrite history. Branch deletion is governed by I-10 authorization; do not interpret this isolation rule as a requirement to preserve stale branches. Keep `CORE_RULES.md` and this root `AGENTS.md` on `main`; their changes require the applicable I-10 approval and review gates.
- **Historical and divergent branches:** `main` is the sole canonical product and integration line. A historical branch—including `app-foundation`—has no presumption of value, authority, or preservation merely because it contains work absent from `main`. Inspect exact heads and diffs only when potentially relevant to an active outcome. Migrate only changes that are demonstrably better or necessary to satisfy current product requirements and invariants; otherwise supersede and discard the work. Never maintain parallel product histories, delay a superior implementation, or retain a branch to protect sunk costs. Record any material reconciliation decision in the owning issue. Branch deletion still requires the applicable I-10 authorization; until then, a stale branch may physically exist but must not be treated as a supported development line.
- **Data protection:** Treat transaction records and historical exports as user financial data. Do not upload, log, expose, or add private transaction datasets to commits, issues, test fixtures, screenshots, or external services. Use synthetic fixtures for tests unless the owner explicitly directs otherwise after disclosure.
- **Execution records:** Keep plans, decisions, blockers, and verification evidence in the relevant GitHub issues/PRs and commits, not chat-only notes or duplicate diaries.
- **Standing administrative authority (owner-delegated):** The owner grants the connected agent standing authority to carry out ordinary repository administration and in-scope development without requesting a separate per-action confirmation. This includes investigating and editing repository code, tests, documentation, and non-protected configuration; creating and maintaining branches, commits, issues, and pull requests; performing routine issue/PR triage and updates; and merging ordinary PRs when all required exact-head checks, reviews, and integration gates pass. Under `CORE_RULES.md` I-10 and the owner-recorded approval in §5, this authority also includes creating and updating files under `.github/workflows/**` and editing operational content in this root `AGENTS.md` outside §5, provided every such change is made on an isolated feature branch and submitted as a reviewable PR. Merge only after required exact-head checks, reviews, and integration gates pass. This delegation is bounded by the current owner-directed project objectives, repository invariants, and the universal authority rules. It does **not** authorize deleting workflow files or `AGENTS.md`; editing `CORE_RULES.md`, nested `AGENTS.md` files, or §5 Standing Approvals or its entries; changing secrets, tokens, permissions, branch protection, or repository settings; direct pushes to the default branch; force-pushes, history rewrites, or deletion; external publishing/deployment; or cross-repository actions. It never authorizes weakening I-01–I-10, required checks, security controls, or privacy/data-protection invariants. All other I-10 approval-gated actions remain subject to explicit current-task owner approval.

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

- Physical Android, installed-PWA, owner-device, and owner-presence tests are post-deployment acceptance checks, never prerequisites for merging an otherwise verified PR. Before merge, retain all applicable deterministic regression, browser E2E, security/static, task-graph, branch-lifecycle, UI-quality, review, and exact-head integration gates.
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

**Primary organizing unit:** durable work with an explicit beneficiary, outcome, scope, owner, dependencies, write set, evidence, and completion criteria. Organize the repository and its engineering system around making that work discoverable, executable, verifiable, recoverable, and integrable. Humans and capable execution agents are supported participants in the work; neither a particular agent identity nor an agent-specific workflow is the repository's organizing principle. The owner supplies product goals, constraints, and decisions and consumes the finished application; routine implementation details remain within delegated execution authority.

### 9.1 Optimize the repository for reliable task execution
- Optimize repository structure and engineering workflows for reliable task discovery, planning, execution, modification, diagnosis, verification, and recovery across supported human and automated workflows.
- Prefer explicit machine-readable contracts, schemas, manifests, dependency maps, structured task records, executable specifications, and deterministic interfaces wherever they improve correctness, traceability, reproducibility, or reduce context and iteration cost.
- **JSON-first machine-readable formats:** Use JSON for machine-readable configuration, requests, fixtures, schemas, and data contracts whenever the consuming system supports it. Use YAML only where a platform or interface requires YAML (for example, GitHub Actions workflow definitions). Do not introduce a YAML parser or YAML-based data contract merely for convenience when JSON is supported; validate JSON with native parsing and structural assertions. Do not convert platform-mandated YAML files into JSON.
- Use the root `agent-repo.json` as the machine-readable operational map for canonical npm commands, generated TypeScript source/config/output relationships, and verification layers. Run `npm run validate:agent` when changing repository tooling or these declarations. Keep policy in `AGENTS.md`/`CORE_RULES.md`; keep `AGENTS.index.json` dedicated to nested policy-contract registration.
- Prefer code and tests that expose clear boundaries, invariants, state transitions, side effects, and failure modes. Favor small independently verifiable units and predictable commands over implicit conventions.
- Make routine setup, build, generation, validation, testing, diagnostics, and maintenance executable through stable scripts or APIs. Every task execution should have explicit commands, expected evidence, failure handling, and recovery steps rather than relying on undocumented sequences or subjective success claims.
- Make generated artifacts reproducible and compiler-/tool-verified. Record provenance and freshness mechanically where feasible.
- Keep the authoritative source of each fact or rule singular. Generate indexes, snapshots, summaries, and other derived views rather than maintaining duplicated narrative sources.
- Minimize redundant prose, decorative documentation, and manual ceremony when executable contracts or automated checks can provide stronger evidence; retain concise human-readable explanations wherever they improve understanding, review, operation, or safe recovery.
- Documentation that remains should help the relevant task participant act: state exact interfaces, constraints, commands, expected outputs, failure handling, and recovery steps. Use concise structured formats and link to canonical sources.
- Build task-oriented diagnostics that identify the violated invariant, exact location, evidence, and actionable remediation. Prefer machine-readable output where tools consume it.
- Reduce iteration cost proactively: parallelize independent checks, cache deterministic work safely, isolate failures, provide fast targeted tests plus authoritative full gates, and avoid unnecessary context loading.
- Treat repository usability as the ability to complete and verify authorized work correctly and independently, with a clear handoff to the next participant.

### 9.2 Keep the product user-centric
- This policy applies to repository engineering and maintenance, not to the wallet application's interaction design.
- The application, its language, accessibility, onboarding, safeguards, visual design, and workflows must serve the actual people managing money. Never expose agent-oriented concepts or internal engineering shortcuts to end users.
- Do not compromise accounting correctness, data integrity, privacy, offline reliability, accessibility, or understandable user-facing behavior for agent convenience.
- Owner-facing communication should focus on delivered product outcomes, meaningful product decisions, material risks, failures, and blockers. Do not ask the owner to inspect code or approve routine implementation details already within delegated authority.

### 9.3 Task ownership and outcome completion
- Each bounded task owns a clear outcome and its complete engineering lifecycle within the owner's objectives and authority. Resolve ordinary engineering choices autonomously; ask the owner only for genuine product decisions, material user-facing trade-offs, or explicit approval gates.
- Use one reasoning agent for this repository. Parallelize deterministic tools, CI jobs, and independent verification where safe; do not introduce peer-agent coordination, agent hierarchies, or multi-agent reservation machinery as a prerequisite for ordinary work.
- A task is complete only after the resulting behavior and downstream effects are verified and newly exposed in-scope work has been pursued recursively. Readability or owner review does not replace tests, static analysis, executable contracts, exact-head CI, or independent verification.
- Keep owner interruptions rare and specific. When a decision is genuinely required, present the consequence, recommended default, and exact choice needed; retain technical evidence in the relevant issue.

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

### 10.2 Persistent autonomous end-to-end execution
- Treat assigned work as an outcome to deliver, not a checklist to mechanically exhaust. Continue through all necessary discovery, design, implementation, tests, tooling, integration, documentation, and follow-up work.
- After each meaningful completion, inspect what the change made possible, exposed, invalidated, or left incomplete. Recursively create or update the appropriate work records and execute all newly discovered work within the owner's objectives, repository scope, standing authority, and applicable approval gates.
- Do not stop at the first passing test, merged PR, closed issue, or completed initial task list when consequential in-scope work remains.
- Do not end an execution cycle or send a completion report while actionable, authorized work remains. If one task is blocked, record the exact blocker and continue with independent executable work. Resume blocked work when its dependency clears, without requiring the owner to repeat the instruction.
- Resolve ordinary engineering decisions autonomously. Ask the owner only when a genuine product decision, material user-facing trade-off, missing requirement, unavailable capability, or explicit approval gate prevents safe progress.
- Stop only when the intended outcome is achieved and no further in-scope executable work remains, or when all remaining work is specifically blocked or intentionally deferred with a documented reason. A status update is never a substitute for execution.

### 10.2.1 Productive waiting

- While a dependency is pending, advance useful independent work only when it is already in scope and does not create conflicting writes or disproportionate context-switching cost.
- Poll at sensible intervals using supported mechanisms; do not busy-loop or impose fixed Fibonacci timing. Resume the blocked critical path when the dependency clears.
- Waiting, polling, and administrative activity are not development progress. If no worthwhile independent work exists, preserve a concise checkpoint and wait or yield honestly.

### 10.3 One canonical development line
- Maintain exactly one canonical, authoritative development branch for the product: `main`. There must not be competing long-lived trunks, alternate canonical branches, or parallel product histories treated as equally authoritative.
- Use isolated, short-lived feature or task branches and reviewable PRs for work, as required by the branch-isolation protocol. These are temporary workspaces, not additional canonical branches. Integrate completed work back into `main` through the required review and verification gates.
- Do not start new work from an arbitrary historical or divergent branch, and do not continue extending a legacy branch as a second product line. Inspect historical work only when it may materially improve the current outcome; migrate only demonstrably valuable changes into `main`, and otherwise supersede/discard the work rather than preserving it for its own sake.
- Avoid unnecessary branch proliferation, duplicate branches for the same work, and stale parallel implementations. Keep active branch/PR relationships and supersession traceable. No historical branch is entitled to indefinite preservation; branch deletion remains subject to inherited I-10 authorization.

### 10.4 Implementation over discussion loops
- Issues and PRs exist to coordinate, scope, track, review, and preserve evidence for actual work. They are not substitutes for implementation.
- When the next step is clear and authorized, perform it. Do not repeatedly restate plans, debate settled decisions, create circular agent-to-agent discussions, or leave an issue in a discussion loop instead of changing code, tests, tooling, or other required artifacts.
- Use issues to expose genuine decisions, dependencies, blockers, and parallelizable work. Convert decisions into implementation promptly, and keep issue state and evidence synchronized with reality.

### 10.5 Deterministic quality automation
- Prefer objective, deterministic, reproducible checks wherever a quality property can be measured or asserted without AI judgment. Implement these checks as scripts, tests, linters, validators, benchmarks, or GitHub Actions gates so they run continuously and consistently.
- Do not rely on AI review, subjective checklists, or manual inspection when a reliable deterministic check can enforce the same requirement. AI-assisted or human evaluation may supplement deterministic gates for qualities that cannot be fully formalized; it must not replace available objective checks.
- For UI and UX, automate measurable properties where feasible, including accessibility rules, semantic structure, responsive layout constraints, interaction behavior, visual regressions, and performance budgets. Be explicit about what a metric does and does not measure; a passing score is not proof of overall usability.
- Prefer fast targeted checks during iteration and authoritative full verification on the exact final commit. Keep CI actionable, reproducible, and resistant to false positives; never weaken required checks merely to make a change pass.

### 10.6 Deliberate technology and architecture choices
- Select a cohesive, modern technology stack based on the product's actual requirements and the long-term engineering outcome. Do not default to unstructured or minimally tooled technologies merely because they are immediately available, and do not choose a language, framework, or tool because it is fashionable.
- Prefer strong typing, explicit contracts, modular boundaries, reproducible builds, generated-artifact verification, and automated tooling when they materially improve correctness, scalability, maintainability, or agent execution.
- Reassess foundational technology and architecture when evidence shows a better path. Do not treat an earlier language, framework, schema, storage design, or architectural decision as permanent. Migrate decisively when the benefits justify the work, while preserving domain semantics and protected data.

### 10.7 Concise, state-based reporting
- Keep routine owner-facing status communication minimal and actionable. Report meaningful issue-state transitions as **opened**, **closed**, or **blocked**; do not send standalone "updated" notifications for routine edits.
- Surface genuine blockers, failures, required owner decisions, and material risks promptly, with the exact impact and next required action. Do not disguise a blocker as progress or claim completion without evidence.
- Record detailed implementation activity, decisions, and verification evidence in the relevant repository artifacts. Chat updates should summarize outcomes and exceptions, not duplicate the execution log.



## 10.8 Serialized target-branch merge queue
- Candidate state is recorded on the owning task issue in its `agent-task:v1` `integration` object. Do not create a second list of candidate records. `agent-merge-queue.json` is policy/configuration only.
- Required candidate fields: `pullRequest`, `targetBranch`, full 40- or 64-character `baseSha` and `headSha`, `status`, `eligible`, `blockers`, `nextTransition`, `mergeGate`, exact-head `checks`, and `reviewState`.
- Before eligibility, fetch the complete PR changed-file inventory; every changed path must be covered by that issue's reserved write set, and the PR base/head/branch must exactly match the candidate record. An incomplete file inventory fails closed.
- Statuses are `blocked`, `queued`, `eligible`, `held`, and `merged`. Gate states are `free`, `held`, and `released`. The validator enforces at most one held gate for `main`.
- A candidate is eligible only when its PR is open, targets `main`, is not draft, is mergeable, its recorded base SHA equals the current `main` SHA, its head SHA equals the current PR head, all required checks are successful on that exact head, dependencies are closed, blockers are empty, review threads are resolved, and no review requests changes.
- **Exact-head check provenance:** Count a required check only when the GitHub check run's `head_sha` exactly equals the candidate's `integration.headSha`. A `workflow_run` wrapper's own run/check is associated with the wrapper's default-branch execution SHA, even when its payload identifies and validates a source PR's exact head; that result is supplemental and cannot satisfy the PR-head gate. Required PR-head checks must be emitted by a trusted direct `pull_request` caller that invokes the canonical reusable core and verifies the caller bytes against the trusted manifest. Never execute PR-controlled workflow code, and do not add `checks:write` merely to make a wrapper appear as a PR-head check; that separate authority remains I-10 gated.
- Acquire the gate only after re-fetching `main`, the PR, the complete diff, dependencies, exact-head checks, reviews, and unresolved discussions. Then write `status: held` and `mergeGate: held` with the exact SHAs and check evidence on the candidate issue.
- **Merge event trailers:** Before invoking the merge API, parse the PR's immutable top-level `agent-event:v1` record and pass the exact `toCommitTrailers` output from `scripts/agent-event-metadata.js` through the merge API's `commit_message` parameter, with a concise `commit_title`. Do not add a timestamp trailer; GitHub commit metadata supplies the authoritative commit time. Preserve taskId, executionId, eventId, runId, and any materially necessary recordedAt. After merge, inspect the actual merge commit message and verify that every trailer exactly mirrors the PR event record before releasing the gate. If GitHub does not preserve the trailers, stop further main mutations and use only the existing owner-directed, exact-SHA history-preserving remediation manifest; never rewrite the merged commit.
- While held, perform at most one `main` mutation. No other merge or main-target write may begin until release.
- Release only after re-fetching `main`, verifying the merge commit and merged PR, and recording `status: merged` plus `mergeGate: released`. Re-fetch every remaining candidate and refresh its base/head SHAs, check evidence, eligibility, blockers, and next transition; stale candidates return to `queued` or `blocked`.
- The task-graph workflow retrieves `agent-merge-queue.json` and current PR/target refs read-only at the triggering commit, then validates queue state. Do not add workflow write permissions, change repository settings, or alter branch protection for this mechanism; those remain I-10 gated.

## 10.9 Level 1 GitHub Actions workspace as the default development execution loop

- **Default execution environment:** For supported repository development and verification work, use the Level 1 GitHub-hosted ephemeral Actions workspace as the primary place where source patches are applied and real commands are executed. This includes dependency installation, repository scripts, tests, static checks, Playwright/Firefox mobile-PWA browser E2E, Chromium-based UI captures and lab benchmarks, diagnostics, and repeatable profiling when the committed execution profile supports them. Do not reduce the workspace to a verification-only workflow.
- **Separation of responsibilities:** Each execution is scoped to a durable task and is responsible for understanding that bounded goal, inspecting the repository, planning, choosing implementation changes, interpreting results, and deciding its next iteration. Multiple task executions may proceed concurrently as equal peers under M-08/E-18; task ownership is bounded responsibility, not authority over other work. GitHub Actions supplies disposable compute and deterministic tool execution; it does not own or advance task decisions on its own, and it is not a persistent shell or long-lived development machine.
- **API role:** Use GitHub APIs primarily as the control plane: inspect canonical repository/issue/PR/commit state, coordinate branches and reviewable PRs, dispatch or submit workspace requests through the supported transport, and retrieve workflow results and artifacts. When Level 1 supports the task, do not use repeated GitHub Contents API writes or other API-mediated file edits as the normal substitute for applying and testing source changes inside Actions. API writes remain appropriate for repository coordination and other narrowly justified operations that are not the development iteration itself.
- **Required iteration loop:** (1) Reconcile against the current canonical `main` and relevant issue/PR state. (2) Define a bounded task, safe write set, committed execution profile, and immutable full commit SHA. (3) Submit the patch/request through the documented Level 1 protocol. (4) Let the Actions runner apply the patch and execute the relevant setup, implementation-supporting commands, tests, browser/UI checks, and diagnostics. (5) Retrieve and inspect the returned patch, logs, screenshots/captures, machine-readable result, durable checkpoint, and artifact integrity evidence; do not infer success from dispatch acceptance alone. (6) Diagnose failures and prepare the next bounded iteration, using a new request against the correct resulting source SHA as required by the protocol. Every normalized request records taskId, executionId, eventId, and applicable runId; event time is read from the source-native GitHub record and is not included in the request; no stable agent identifier is generated or recorded. Preserve iteration ancestry and explicit time/output/file budgets. Iterations after the first must reference the prior execution ID and exact checkpoint SHA-256. The runner writes a checkpoint after result finalization and a separate verifier checks it against the request, result, artifact bytes, and manifest. (7) Bring accepted changes into an isolated feature branch and reviewable PR, then use ordinary exact-head checks, reviews, and serialized merge gates. The runner's returned patch is not itself permission to write to `main`.
- **Use the strongest relevant execution profile:** Choose a profile that actually exercises the changed behavior. For UI changes, prefer real browser execution and Playwright assertions/captures over source-only checks; inspect visual output rather than treating a successful screenshot command or DOM assertion as proof of visual quality. For data and persistence changes, run deterministic synthetic fixtures and the relevant browser/storage integration checks. Do not claim a check was performed unless its result and exact commit are evidenced.
- **Runner security and isolation:** Preserve least privilege, exact-SHA checkout, bounded safe paths, validated patch structure, committed task profiles, and synthetic data only. The runner must not receive secrets, write credentials, or OIDC authority; do not turn request fields into arbitrary shell commands. The runner must not commit, push, mutate issues/PRs, deploy, or write to `main`. All accepted source changes pass through the ordinary branch, PR, review, exact-head verification, and merge controls. Never use real wallet/transaction data in requests, logs, artifacts, fixtures, or screenshots.
- **Readiness versus hardening:** A demonstrated end-to-end request-to-execution-to-patch/evidence round trip establishes that Level 1 is usable for the capabilities actually demonstrated. Ongoing hardening, broader profile coverage, reliability fixes, and post-merge acceptance remain tracked work; their existence does not by itself make the workspace unavailable. Before each use, check whether a known open blocker affects the requested capability. Report the workspace as blocked or not yet usable only when current evidence shows the required path cannot safely execute. Distinguish a successful core round trip from full acceptance of the latest main commit, and never imply the latter from the former. See `docs/agent-workspace.md` for the request execution envelope, checkpoint schema, independent in-run verifier, and reconstruction procedure. A checkpoint preserves durable state; it does not make the runner persistent or automatically resume reasoning.
- **No premature stopping:** A successful dispatch, workflow run, initial patch, passing unit suite, or merged PR is an intermediate checkpoint, not automatic completion. Apply the recursive completion protocol: inspect the resulting product behavior, tests, workflows, artifacts, documentation, issue graph, and end-use path; pursue all newly exposed in-scope work and continue independent work around blockers.

### 10.10 Proportionate post-transition reconciliation

- After a consequential issue, PR, branch-integration, or release transition, reconcile the affected authoritative records and derived state: owning issue, linked PR, exact commit/check evidence, dependencies, and any merge-gate state actually involved.
- After integration, verify the resulting target SHA, record the merge outcome, release any held gate, and refresh only candidates whose base, dependencies, or shared resources were affected. Do not rescan or rewrite unrelated repository state by default.
- Inspect affected documentation, generated artifacts, and tests for drift caused by the transition. Run the relevant task-graph, branch-lifecycle, and exact-head checks when their inputs changed; a failed check must be diagnosed, not suppressed.
- Recurse into newly exposed work that is within the authorized objective. Never infer deletion authority from housekeeping, and never perform an I-10-gated action without its required approval.
- Record material decisions and evidence in their existing authoritative issue/PR/commit/check. Routine housekeeping does not require a separate diary or owner notification.


### 10.11 Source-native event metadata lifecycle
- The top-level `agent-event` block in an issue/PR body identifies that source object's creation event; preserve its identity/correlation fields byte-for-byte when editing the body. New metadata records identity/correlation only; GitHub source-native `created_at`, `submitted_at`, and commit `committer.date` remain authoritative event times. Legacy `occurredAt` in issue/PR/comment/review event blocks is read-only and must equal the source object's native creation/submission time. Legacy `Occurred-At` commit trailers are optional compatibility data: they must satisfy source-specific commit correlation (never later than the commit, and exact-match when mirroring a PR event); new trailers omit them.
- Record later lifecycle events as separate source-native comments or reviews, each with its own event identity. Read comment `created_at` and review `submitted_at` directly from GitHub; do not copy them into event metadata.
- `runId` is either `null` or a decimal **string** copied from the GitHub Actions source. A JSON number is invalid. Do not attach the current workflow run ID to an issue, PR, comment, or review that was not created by that workflow.
- When a merge commit mirrors its PR's event record, copy identity/correlation fields exactly: `taskId`, `executionId`, `eventId`, `runId`, and any materially necessary `recordedAt`. Do not copy or invent a timestamp; the commit has its own GitHub-native `committer.date`.
- Record workflow check evidence against the exact GitHub Actions run attempt. Fetch the requested attempt and store its actual integer `runAttempt`; never infer it from how many rerun actions were issued. If the exact attempt cannot be verified, do not claim that check as successful evidence.

### 10.12 Governance probation and evidence-based authority graduation

- **Separate development from authority:** Governance implementation, governance validation, and governance enforcement are distinct activities. Building a controller, validator, workflow, or policy does not by itself authorize making that mechanism a mandatory prerequisite for unrelated work.
- **Probation by capability:** Treat each newly introduced or materially changed governance capability as probationary until its own critical path has been demonstrated on representative real work. Do not promote an entire governance stack based on one successful synthetic test or an unrelated capability's success.
- **Keep foundational safeguards in force:** Probation does not suspend I-01–I-10, credential and least-privilege protections, branch protection, required security checks, exact-candidate verification, or serialized shared-target mutation. Never use a fallback to grant additional permissions, write directly to `main`, bypass an approval gate, or fabricate ownership/lease evidence.
- **Bounded ordinary-work fallback:** If a governance mechanism is unavailable or unreliable, independent ordinary work may proceed through an already-authorized isolated branch and reviewable PR only when task ownership, a non-overlapping write set and shared resources, exact base/head identity, complete diff, required checks, and integration safety are independently established. If any precondition is unknown, block only the affected mutation and continue independent read-only or non-conflicting work.
- **Record every fallback as evidence:** The owning issue/PR must identify the affected task, unavailable capability and observed failure, why the fallback is within existing authority, the isolated branch and exact SHAs, changed paths/resources, verification performed, and the linked governance remediation. A fallback is task-scoped and temporary; it does not become a second default workflow.
- **Graduate narrowly:** Make a capability mandatory only after its representative real task has passed intake/ownership, isolated execution, exact-head verification, integration, and post-transition reconciliation, including an interruption/recovery path and a safely rejected stale-head or conflicting-write attempt where applicable. Record the tested task class, exact evidence, limitations, and unresolved failure modes. Do not invent aggregate scores or arbitrary success quotas.
- **Fail without deadlocking unrelated work:** A failed audit or orchestration step must identify the precise invariant and affected operation. It may block the unsafe operation, but must not globally halt unrelated work unless the violated invariant genuinely applies to that work.
- **Retire the fallback deliberately:** When a capability graduates, update its task contracts and tests to use the proven path, then remove the corresponding temporary fallback. Do not preserve duplicate paths indefinitely.
- **Owner decisions remain owner decisions:** This section changes operational rollout discipline only. It does not amend canonical universal rules, Standing Approvals, protected settings, or any approval boundary.
