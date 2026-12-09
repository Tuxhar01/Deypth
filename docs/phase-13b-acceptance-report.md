# Phase 13B Acceptance Report — Intelligence, Reliability & UX Correction Sprint

Date: December 9, 2026. Baseline: `fdef9a2` on `master`. Feature and visual design freeze (`Obsidian & Champagne`) preserved. Local only: no production data was modified, no production migrations were applied, no unapproved live AI/search calls were made, and nothing was pushed or deployed.

## 1. Confirmed Root Causes & Implemented Fixes

1. **Review Quota Admission & Numerical Context (`packages/db/src/repositories/pg-job-repo.ts`, `apps/web/src/lib/jobs/workspace-service.ts`, `apps/web/src/lib/review-service.ts`, `packages/pipeline/src/review/triage.ts`, `packages/core/src/analysis/numerical-insights.ts`, `apps/web/src/components/review/ReviewWorkspace.tsx`)**:
   - **Double-counting active `RUNNING` jobs:** `PgJobRepository.submit()` added `activeCount` (`QUEUED` + `RUNNING`) to `provider_dispatch_ledger` (`used`). Because `claimNext()` already inserts a ledger row upon `QUEUED` → `RUNNING`, every running job was counted twice against `maxDailyAttemptsPerOwner`. Fixed by adding only `QUEUED` jobs (`COUNT(*) FILTER (WHERE state = 'QUEUED')`) to `used`, while keeping `activeCount` (`QUEUED` + `RUNNING`) for `maxActivePerOwner`.
   - **Opaque check rejection & lost selection:** `queueReviewChecks()` returned the single generic message `"No check could be queued now. Nothing was checked; queue the checks later."` for all failures (`ACTIVE_JOB_LIMIT`, `DAILY_ALLOWANCE_EXHAUSTED`, `CHECK_DOCUMENT_INVALID`, `IDEMPOTENCY_KEY_REUSED`). Replaced with specific, actionable, sanitized rejection messages and proper HTTP status codes (`422` for `CHECK_DOCUMENT_INVALID`, `409` for `IDEMPOTENCY_KEY_REUSED`, `429` for `ACTIVE_JOB_LIMIT` / `DAILY_ALLOWANCE_EXHAUSTED`). Updated `ReviewWorkspace.tsx` to preserve selected claims on failure (`preserveSelection: true`) and clear stale `"Triage queued..."` notices once a report loads.
   - **Percentage-point vs relative reduction & triage priority:** `pctChange` in `numerical-insights.ts` used `[^.;\d]{0,40}?`, which excluded digits and failed on sentences containing years (e.g. `"from 10% in 2022 to 8% in 2023"`), and only checked `"N%"` stated when `pp` matched, missing the reverse (`"20-percentage-point reduction"` when `20%` is the relative change and `2 percentage points` is the absolute difference). Fixed both regexes and added reverse detection. Updated `prioritizeClaim()` to score causal/consequential assertions (`proves that`, `responsible for`, `therefore`) and distinguish evaluative opinions (`unquestionable success`) as `NOT_A_FACTUAL_ASSERTION`, while `checkBlockText()` preserves surrounding sentence context for fragmented percentage-point/causal claims.

2. **Investigate Comparison Allocation (`packages/pipeline/src/stages/claim-source-comparison.ts`)**:
   - Off-topic lineage links no longer outrank relevant authoritative sources (`lineageScore` reduced from `1000` to `100` when `matchedKeywords === 0 && claimKeywords.length >= 2`).
   - Added budget-aware unresolved-claim prioritization: when `budgetCoordinator` is active and remaining budget is tight, round `1+` comparisons for claims that already have verified eligible support/refutation are yielded (`BUDGET_RESERVED`) so unresolved claims receive comparisons first.

3. **Lens & Framing Integrity (`packages/pipeline/src/stages/statement-framing.ts`)**:
   - `buildUndetermined()` previously retained unverified model `missingContext` and `materialImplication` text on rejected framing outcomes (including `QUOTE_NOT_IN_SNAPSHOT` from fabricated candidate IDs). Cleared `missingContext` to `undefined` and replaced `materialImplication` with a neutral abstention message on rejected outcomes.

4. **Challenge Snapshot Reuse & Incompleteness Disclosure (`apps/web/src/lib/challenge-service.ts`, `packages/pipeline/src/analysis/challenge.ts`)**:
   - `challenge-service.ts` previously populated `comparedSourceIds` using `discoveredForClaimIds`, which excluded parent snapshots that were discovered for a claim but omitted/never compared (`perClaimStatus === undefined` / `'OMITTED'`). Fixed to include only actually compared parent sources, enabling Round 0 snapshot reuse.
   - `ChallengeStage` now records explicit limitation reasons naming which limit caused incompleteness (time/deadline, model request budget, rate window, or provider comparison failure).

5. **Compare Intelligence & Stale State Sync (`packages/pipeline/src/compare/relationships.ts`, `packages/pipeline/src/compare/compare-stage.ts`, `packages/pipeline/src/compare/narrative.ts`, `apps/web/src/components/compare/CompareWorkspace.tsx`)**:
   - `compareNumbers()` now establishes deterministic `RELATIVE_CHANGE` equivalence between relative-percentage and percentage-point claims when compatible baseline/endpoint context (`from X% to Y%`) exists in the claim or same-document claims, and returns `null` when one side is a change metric and the other is a static endpoint value (preventing endpoint vs derived-change conflation).
   - `buildNarrativeObservations()` suppresses misleading `DIFFERENT_TIME_WINDOW` warnings when both documents already cover both time periods, and deduplicates repeated presentation observations.
   - `CompareWorkspace.tsx` clears stale `"Comparison queued..."` notices once a completed report is opened.

6. **Workspace Visual Contrast (`apps/web/src/app/editorial.css`)**:
   - Strengthened light-theme `--text-muted` (`#6c6e76` → `#595b63`), `--text-secondary` (`#62646c` → `#4e5058`), `--accent-primary` (`#80643e` → `#735733`), and `--status-amber` (`#9a5b1f` → `#874d14`), plus dark-theme `--text-muted` (`#868892` → `#9b9da6`), for WCAG AA contrast across elevated ivory/charcoal surfaces.

## 2. `compare-adjudication/v1` Live Qualification Plan (Pending Owner Approval)

No live AI or search calls were run during Phase 13B. Semantic adjudication (`compare-adjudication/v1`) remains qualification-blocked on direct providers. To qualify a fallback/router model using existing frozen `DEV` (24 comparisons) and `HELD_OUT` (14 comparisons) cases in `packages/evaluation/src/datasets/phase9.ts` under fixed acceptance criteria (`falseContradictionRate === 0`, `falseAgreementRate === 0`, `schemaValidRate >= 0.95`), an owner-approved bounded run requires up to **45 model requests** (`24 DEV` + `14 HELD_OUT` + `7` confirmation/retry margin, 0 search requests).

## 3. Verification & Quality Gates

- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`: passed across all 8 workspace projects.
- `pnpm test`: **1,344 passed | 10 skipped** across **109 passed | 2 skipped** test files (`111` total).
  - Phase 13B regression suites: `packages/pipeline/tests/phase13b-regressions.test.ts` (6 passed), `apps/web/tests/phase13b-review-admission.test.ts` (1 passed), `packages/db/tests/workspace.test.ts` (13 passed).
- `pnpm --filter @ghostwriter/web build`: passed (`/` 167 kB first load, `/workspace` 177 kB, `/shared` 159 kB).
- `pnpm test:real-postgres` (affected suites against isolated Neon `TEST_DATABASE_URL`, `endpoint#=6af8309dfc`): **5 passed (5 files), 56 passed (56 tests)** (`workspace`, `jobs`, `phase10-review`, `phase9-compare`, `phase8-workspace`), with 5 acceptance schemas dropped cleanly.
- Browser contrast & layout verification (`next start -p 3101` against `TEST_DATABASE_URL`):
  - Light theme WCAG AA contrast: `--text-muted` on elevated `5.7:1`, on surface `6.77:1`; `--status-amber` on elevated `5.7:1`.
  - Dark theme WCAG AA contrast: `--text-muted` on elevated `6.04:1`, on surface `6.57:1`; `--status-amber` on elevated `7.22:1`.
  - Desktop (`1440×900`) `/` had `overflow=0`, `errors=0` (note: `/workspace` and `/shared` were verified at `1440×900` and `390×844` in Phase 13A with `overflow=0`, `errors=0`).
