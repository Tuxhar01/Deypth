# Deypth — Phase 11.5 Acceptance Report: Core Intelligence & Reliability Sprint

## Baseline and Constraints

- Starting HEAD: `fba8f4a` (`master`, local changes uncommitted prior to sprint).
- Migrations `001`–`012`: left completely untouched (backward-compatible schema/runtime enhancements).
- Providers / Costs: zero paid infrastructure or live AI/search calls run during automated verification; all automated tests use deterministic mock providers (`MockLLMProvider`, `MockSearchProvider`, `MockContentFetchProvider`).

## Implemented Fixes by Priority Area

### P0 — Compare Correctness (`@ghostwriter/core`, `@ghostwriter/pipeline`)

1. **Opposing directional assertions with and without figures**: `packages/pipeline/src/compare/relationships.ts` (`compareNumbers`, `classifyPair`) now compares explicit predicate directions alongside change values before returning compatibility; opposing factual directional claims (`increased` vs `decreased`, including identical `startValue`/`endValue` pairs) resolve to `DIRECT_CONTRADICTION` with `method: 'DIRECTION'`, surfacing any internal predicate/value inconsistency in the relationship reason. Negated equivalent figures (`numerical.status === 'ESTABLISHED_COMPATIBLE'` / `'CONDITIONALLY_COMPATIBLE'` with `fa.negated !== fb.negated`) also resolve cleanly instead of returning `COMPATIBLE`.
2. **Point-in-time vs change-over-time separation and alignment**: `packages/pipeline/src/compare/features.ts` introduces `assertionKind` (`CHANGE_OVER_TIME`, `POINT_IN_TIME`, `GENERAL`). `packages/pipeline/src/compare/alignment.ts` prioritizes matching `assertionKind` pairs and penalizes cross-pairing point-in-time assertions with multi-period changes. `compareNumbers` abstains from pairing a one-sided change claim against a level claim via arbitrary figure matching.
3. **Equivalent point-in-time population phrasing & sub-sentence grounding**: `packages/core/src/domain/numeric-compatibility.ts` recognizes pre-figure verbs (`stood at`, `reported at`, `estimated at`, `numbered`), `compareScopes` in `features.ts` treats bare `count` vs `count:<noun>` as `UNKNOWN` rather than `DIFFERENT`, and `compare-stage.ts` recovers grounded subject/metric context for narrow sub-spans or isolated atomic subclaims within compound sentences without losing verbatim provenance.
4. **Matrix deduplication & internal numerical notices**: `buildMatrix` in `compare-stage.ts` avoids emitting redundant `UNRESOLVED` or secondary `TEMPORAL_DIFFERENCE` rows when both endpoints already have primary cross-document matches, and `CompareStage` surfaces per-document `INTERNAL_CONSISTENCY` findings from `lens.computations` in `report.notices`.

### P0 — Editorial Review Reliability (`@ghostwriter/pipeline`, `@ghostwriter/web`)

1. **Fragment context preservation & verbatim block attribution**: `apps/web/src/lib/review-service.ts` adds `checkBlockText(claim, draftScopeText)` and updates `checkDocument(claims, draftScopeText)` to append `[Draft context: <sentence>]` inline (single paragraph block, zero newlines) when a triage claim is a dependent sub-sentence fragment. `packages/pipeline/src/stages/claim-extraction.ts` prefers unused verbatim/normalized occurrences before reusing earlier spans and checks `claimText` when `quoteInInput` is absent. `InvestigationPipeline` accepts `reviewCheckBlocks` from `executeWorkspaceAttempt` -> `runInvestigationAttempt` so any selected check block skipped or paraphrased without a verbatim match is deterministically anchored to its exact block span (no fuzzy matching).
2. **Duplicate queueing prevention & safe incomplete recovery**: `apps/web/src/lib/jobs/workspace-service.ts` (`queueReviewChecks`) prevents active (`QUEUED`/`RUNNING`) claims from being re-queued, allows explicit `{ retryIncomplete: true }` recovery for claims whose latest check failed/cancelled/ended incomplete, and passes `loaded.draft.scope.text` to `checkDocument`. `buildReviewView` orders checks chronologically so each claim's status and recommendations derive only from its latest check.
3. **Honest checklist & status UI**: `buildReviewView` marks `"Every selected claim has a finished check"` and `"Contradicted assertions addressed"` `done: true` only when all selected claims are `CHECKED` cleanly (`checkIncomplete === 0`, `awaitingCheck === 0`). `apps/web/src/components/review/ReviewWorkspace.tsx` separates actively running checks from unqueued selections and exposes an explicit `"Retry incomplete checks"` control when incomplete checks exist.

### P1 — Investigation Discovery, Fetch Quality, Credibility & Challenge (`@ghostwriter/pipeline`)

1. **Claim-relevance prioritization before authority**: `packages/pipeline/src/retrieval-scheduling.ts` (`scheduleCandidates`) and `packages/pipeline/src/stages/claim-source-comparison.ts` rank claim-relevant candidates ahead of off-topic authoritative hosts so irrelevant `.gov` pages do not displace relevant evidence under tight budgets.
2. **Restricted academic TLDs & tracking-param normalization**: `packages/pipeline/src/stages/source-quality-analysis.ts` includes accredited academic registries (`.ac.uk`, `.edu.au`, `.ac.jp`, `.ac.in`, `science.org`). `packages/pipeline/src/stages/evidence-collection.ts` (`normalizeUrl`) strips known tracking query parameters (`utm_*`, `fbclid`, `gclid`, `mc_*`, `ref_*`) while preserving case-sensitive paths.
3. **Access-challenge / unusable snapshot filtering**: `detectUnusableSnapshotReason` in `evidence-collection.ts` excludes empty bodies, Cloudflare/CAPTCHA/bot interstitials, and short HTTP error shells before source creation and comparison spending (`FETCH_UNUSABLE_SNAPSHOT`).
4. **Challenge budget completion vs `INCOMPLETE_EXECUTION`**: `packages/pipeline/src/analysis/challenge.ts` stops Round 2 early when configured comparison/snapshot limits are met, interleaves Round 1 candidates round-robin across queries, orders candidates relevance-first, and distinguishes clean limit boundaries (`INSUFFICIENT_EVIDENCE` / `NO_MATERIAL_COUNTEREVIDENCE_IN_SCOPE`) from real provider failures, budget skips, or cancellations (`INCOMPLETE_EXECUTION`).

### P1 — Lens, Exports & Cross-Module Consistency (`@ghostwriter/pipeline`, `@ghostwriter/web`)

1. **Lens insufficient contextual coverage notice**: `packages/pipeline/src/analysis/lens.ts` distinguishes insufficient contextual coverage (`!framingEvaluated` or `contextualCoverageStatus` of `INSUFFICIENT`/`NONE`) from `"No material omission identified within the investigated evidence"`.
2. **Owner-only Markdown, HTML & clipboard exports**: `apps/web/src/lib/report-export.ts` (`investigationMarkdown`) preserves claim assessment notes, uncertainty reasons, duplicate-citation corroboration warnings, `statementFraming` status/explanation/missing context, `lens.findings`, numerical computations + assumptions/rounding, Lens capability scope, separate `Challenges` section (`exportLibraryItem` loads owner-verified Challenges cleanly), and distinct discovered/retained/evaluated/verdict-bearing source counts without exposing snapshots, SHA-256 hashes, request IDs, tokens, or provider internals. `apps/web/src/lib/compare-format.ts` and `apps/web/src/lib/review-format.ts` include document computations, checklists, claim notes/assessments, and evidence titles consistently.

## Verification Results

All automated checks below were executed cleanly against the final Phase 11.5 implementation (with `docs/phase-11.5-acceptance-report.md` formatted cleanly afterwards):

1. **Monorepo Unit & Integration Suite (`pnpm test`)**:
   - **105 passed | 2 skipped** test files (**107 total**).
   - **1,323 passed | 10 skipped** tests (**1,333 total**).
   - Skipped offline by default: `packages/providers/tests/smoke.test.ts` (3 skipped live-provider smoke tests), `packages/db/tests/postgres-integration.test.ts` (6 skipped without `DB_ACCEPTANCE=real`), plus 1 opt-in skip in `packages/db/tests/jobs.test.ts`.
   - New offline regression coverage added in `packages/pipeline/tests/compare.test.ts`, `packages/pipeline/tests/phase11-5-reliability.test.ts` (5 tests), and `apps/web/tests/phase11-5-review-export.test.ts` (3 tests).
2. **Typechecking (`pnpm typecheck`)**: Passed across all 8 workspace projects (`core`, `ingestion`, `db`, `providers`, `evaluation`, `verification`, `pipeline`, `web`).
3. **Lint (`pnpm lint`)**: Passed (`eslint .`, exit code 0).
4. **Formatting (`pnpm format:check`)**: Passed (`All matched files use Prettier code style!`).
5. **Production Web Build (`pnpm --filter @ghostwriter/web build`)**: Passed (`next build` compiled and generated static/dynamic routes with exit code 0).
6. **Real PostgreSQL Integration (`pnpm test:real-postgres` against isolated Neon test endpoint `#=6af8309dfc`)**:
   - Default acceptance suites: **13 passed** test files, **138 passed** tests (`Dropped 12 acceptance schema(s)` cleanly).
   - Dedicated Phase 11.5 Review/Export integration suite (`apps/web/tests/phase11-5-review-export.test.ts`): **1 passed** test file, **3 passed** tests (`Dropped 1 acceptance schema(s)` cleanly).

## Remaining Incomplete / Unverified Scope

- **Live external AI/search runs**: Live `GEMINI_API_KEY` / web search calls were intentionally not executed in this sprint (`smoke.test.ts` remained skipped) per zero-live-call constraints.
- **Browser UI end-to-end interaction**: Interactive rendering of `ReviewWorkspace.tsx` recovery buttons in a live browser was not executed in this sprint (server/service view state and props were verified in tests and Next.js production build).
- **Production deployment / migrations**: Local commit only on `master`; no push, Render deployment, or production database changes performed.
