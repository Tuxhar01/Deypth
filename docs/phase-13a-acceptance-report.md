# Phase 13A Acceptance Report — Comprehensive Release Qualification

Date: December 9, 2026. Baseline: `d4e8c59` on `master`. Feature and visual design freeze (`Obsidian & Champagne`) preserved. Local only: no production data was modified, no production migrations were applied, and nothing was pushed or deployed.

## 1. Regression Baseline & Quality Gates

- `pnpm format:check`: passed.
- `pnpm lint`: passed.
- `pnpm typecheck`: passed across all 8 workspace projects.
- `pnpm test`: **1,336 passed | 10 skipped** across **107 passed | 2 skipped** test files (`109` total).
  - Intentional opt-in skips: `packages/providers/tests/smoke.test.ts` (3 live-provider tests) and `packages/db/tests/postgres-integration.test.ts` + 1 real-DB test in `packages/db/tests/jobs.test.ts` (7 DB tests).
- `pnpm --filter @ghostwriter/web build`: passed cleanly (`/` 167 kB first load, `/workspace` 177 kB, `/shared` 159 kB).

## 2. Real PostgreSQL & Migration Verification

- `pnpm test:real-postgres` against isolated Neon testing branch (`endpoint#=6af8309dfc`, `pooled=false`): **13 passed (13 files), 138 passed (138 tests)**, including:
  - Empty-DB migrations with 64-char SHA-256 checksum verification (`postgres-integration.test.ts`).
  - TLS certificate validation and untrusted-CA rejection.
  - Concurrent duplicate submission idempotency and concurrent job claiming.
  - Account deletion cascades and migration rollback (`012` → `004`) + re-apply.
  - All 12 throwaway acceptance schemas dropped cleanly after completion.
- Upgrade path on `test` (`pnpm migrate --target=test`): applied pending migrations `8_submitted_documents`, `9_analysis_modules`, `10_narrative_compare`, `11_editorial_review`, and `12_workspace_dossiers`; `pnpm migrate --target=test --verify` confirmed all migrations and checksums match.
- Read-only production check (`pnpm migrate --target=production-pooled --verify`, `endpoint#=16166f699e`): verified all migrations applied and checksums match.

## 3. Intelligence Engine, Evaluation Integrity & Memory Bounds

- `scripts/evaluate.ts --mode mock --behavior GOLD --split all`: all contract & comparison checks passed (`comparison.total: 16`, `stanceAccuracy: 1`, `falseSupportRate: 0`, `falseContradictionRate: 0`, `quoteContainment: 1`, `schemaValidRate: 1`, `mismatches: []`).
- `scripts/phase8-eval.ts` (`docs/evaluation/phase8-eval-results.json`):
  - Dev: Lens findings `3/3` (`precision: 1`, `recall: 1`), Lens questions `4/4` (`precision: 1`, `recall: 1`), Numeric `8/8`, Lineage `4/4`, abstention on ineligible/irrelevant `4/4`.
  - Held-out: Lens findings `1/1`, Lens questions `2/2`, Numeric `4/4`, Challenge outcomes `4/4`, proposals `4/4`, relation `1/1`, citationIntegrity `1/1`, Lineage `2/2`.
- `scripts/phase9-eval.ts` (`docs/evaluation/phase9-eval-results.json`):
  - Dev (24 comparisons): `candidateRecall: 1`, `relationshipFamilyAccuracy: 0.85`, `exactTypeAccuracy: 1`, `falseContradictionRate: 0`, `falseAgreementRate: 0`, `spanIntegrity: 107/107`, `coverageHonest: 24/24`, `graphIntegrity: 24/24`, `injectionAdjudicationCalls: 0`.
  - Held-out (14 comparisons): `candidateRecall: 1`, `relationshipFamilyAccuracy: 0.846`, `exactTypeAccuracy: 0.889`, `falseContradictionRate: 0`, `falseAgreementRate: 0`, `spanIntegrity: 62/62`, `coverageHonest: 14/14`, `graphIntegrity: 14/14`.
  - Performance (4 docs × 5,000 chars, 48 claims): `95.8 ms`, RSS increase `8.6 MB`.
- `scripts/qualify-comparison-v2.ts`: `groq-qwen` `QUALIFIED` (`criteria: v2`, `devCorrect: 7/8`, `heldCorrect: 9/9`, `schemaValid: 17/17`, `confirmationRawAgreement: 8/8`); `cf-gptoss120` remains `NOT QUALIFIED` (`schemaValid: 15/17`).
- `scripts/test-offline-memory.ts`: Startup RSS `98.26 MB`, Peak RSS `98.26 MB`, Post-execution RSS `104.84 MB` (`413.74 MB` safety headroom under Render's `512.00 MB` limit).
- Owner-review dataset (`docs/evaluation-owner-review-v2.md`) remains `DRAFT_PENDING_OWNER_REVIEW` with dev vs held-out splits and zero label leakage.

## 4. Bounded Live Provider Qualification (11 Requests Total)

- `PREFLIGHT_ALLOW_LIVE=1 pnpm exec tsx scripts/preflight.ts --live`: **9 requests** made (cap 10):
  - `gemini:gemini-3.5-flash-lite`: `OK` (`200`, `12,943 ms`, `structuredOk: true`); `gemini-3.8-flash`: `FAILED` (`REQUEST_TIMEOUT`).
  - `cloudflare:@cf/openai/gpt-oss-120b`: `OK` (`200`, `2,436 ms`, `structuredOk: true`); `@cf/meta/llama-3.3-70b-instruct-fp8-fast`: `OK` (`200`, `1,352 ms`, `structuredOk: true`).
  - `groq:openai/gpt-oss-20b`: `OK` (`200`, `649 ms`, `structuredOk: true`); `qwen/qwen3.8-27b`: `OK` (`200`, `198 ms`, `structuredOk: true`).
  - `openrouter:google/gemma-4-31b-it:free`: `FAILED` (`429 RATE_LIMITED`); `nvidia/nemotron-3.5-super-vl:free`: `SKIPPED` (`STOPPED_AFTER_RATE_LIMITED`).
  - `tavily`: `OK` (`200`, `2,244 ms`, `3` results, `Bearer`, `keyInBody: false`).
  - `serper`: `OK` (`200`, `1,786 ms`, `3` results, `API-KEY-HEADER`, `keyInBody: false`).
- `packages/providers/tests/smoke.test.ts` (live opt-in): **2 passed | 1 skipped** (`Live Gemini Provider Smoke Test` `1,147 ms`, `Live Search Provider Smoke Test` `1,607 ms`).

## 5. Local Production Build & Browser Verification

- Ran `next start -p 3100` against `TEST_DATABASE_URL` (`endpoint#=6af8309dfc`, `DATABASE_URL_UNPOOLED` cleared):
  - `GET /api/health` → `200 {"status":"healthy","service":"deypth-web","version":"0.1.0","database":"connected"}`.
  - Unauthenticated `/api/account` → `200` with `signedIn: false, user: null`; `/api/workspace/library` → `503` (auth/workspace disabled without live OAuth session).
  - Playwright Chromium (Edge) across `/`, `/workspace`, and `/shared` at `1440×900` and `390×844`: `overflow=0`, `errors=0` across all 6 route/viewport checks.

## 6. Known Limitations & Release Recommendation

- **Recommendation: CONDITIONAL GO (V1 Core Ready; Manual Owner Actions Required)**
  - **Code & Infrastructure:** All 5 quality gates, 138 real PostgreSQL integration tests, migration checksums (test + prod), SSRF/tenant/auth boundaries, bounded live provider checks, and offline production browser checks passed with zero code regressions.
  - **Remaining Non-Automated / Intentional Boundaries:**
    1. Interactive GitHub OAuth login in a live browser requires manual owner sign-in verification (API/DB auth & session isolation tests passed against Neon test DB).
    2. `docs/evaluation-owner-review-v2.md` labels remain `DRAFT_PENDING_OWNER_REVIEW` pending independent owner review.
    3. `compare-adjudication/v1`, Challenge hypotheses, and broader Review wording remain intentionally qualification-blocked on the direct-provider path.
