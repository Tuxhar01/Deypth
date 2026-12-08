# Phase 11.6 Acceptance Report — Unified Product Experience & Usability

**Baseline commit:** `fe40c00` (`Phase 11.5: core intelligence and reliability sprint`)  
**Scope:** Local implementation & offline verification only (no push, deploy, production migration, live AI/search calls, or Phase 12 visual redesign).  
**Database migrations:** None (`001`–`012` untouched).

---

## 1. Objectives & Delivered Changes

### A. Unified Product Architecture & Navigation

- **`apps/web/src/components/AppHeader.tsx`**: Unified workspace navigation links around **Investigate**, **Compare**, **Review**, **Library** (`/workspace?mode=...`), and **Public Demo** (`/#workspace`), keeping **Lens**, **Challenge**, and **Trace** contextual within opened investigation reports rather than top-level entry points.
- **`apps/web/src/components/WorkspaceClient.tsx`**:
  - Synchronized active workspace mode (`investigate | compare | review | library`) with `?mode=` query parameters via `history.pushState` and `popstate` listeners so browser Back/Forward restores workspace modes cleanly.
  - Added `ArrowLeft`/`ArrowRight` keyboard navigation across `#workspace-mode-*` tabs (`role="tablist"`).
  - Preserved strict separation between the unauthenticated public demo (`/`), workspace sign-in gate, and authenticated workspace routes.

### B. Focused Workflows & State Preservation

- **Investigate (`WorkspaceClient.tsx`)**: Separated `input` vs `report` (`investigateSubView`) so `IngestionPanel` and `Your investigations` do not stack underneath open reports, while preserving the loaded report and open job ID across tab switches with `← Back to Investigate` and `Resume open report →`.
- **Compare & Review (`CompareWorkspace.tsx`, `ReviewWorkspace.tsx`)**: Separated setup/processing history from open reports (`← All comparisons & new setup`, `← All reviews & new draft`), fixed duplicate `id="review-heading"` collision using `idPrefix="review-draft"`, and kept unrelated modules isolated.
- **Contextual Discovery (`ReportExperience.tsx`, `InvestigationSummary.tsx`)**: Surfaced stored-data contextual actions directly in Overview (`Inspect claims`, `Context & calculations in Lens` / `Missing context & math in Lens`, `Test counterevidence in Challenge`, `Explore graph in Trace`) and added `ArrowLeft`/`ArrowRight` keyboard tab navigation across report views while preserving exact tab button labels.

### C. Progressive Disclosure & Plain-English Labels

- **`apps/web/src/components/InvestigationSummary.tsx`**: Placed verbose evidence citations (`Show N verified citation passage(s) and exact offsets`), retrieved web source cards (`Show N retrieved source snapshot(s)`), and technical telemetry (`Technical metadata & status codes`) inside native accessible `<details>` disclosures while keeping verdict badges, evidence coverage, incomplete-evaluation alerts, budget notices, and uncertainty notes visible above the fold.
- **`apps/web/src/lib/status-labels.ts`, `WorkspaceLibrary.tsx`, `ReviewWorkspace.tsx`, `ChallengePanel.tsx`**: Added `PERSISTENCE_STATUS_LABEL`, `humanizeEnumCode`, and `humanizeWorkspaceJob(state, resultStatus, module)` so Editorial Review triage finishing reads `"Triage ready (select claims to check)"` (or `"Partial triage (select claims to check)"`) rather than `"Completed"`, and incomplete investigations read `"Finished · Evaluation incomplete"`.
- **`apps/web/tests/investigation-ui.test.ts`**: Updated assertion at line 876 (`MISLEADING OMISSION` → `Misleading Omission`) to match the canonical plain-English `FRAMING_STATUS_META` label.

### D. Interaction Reliability & Duplicate-Action Prevention

- Added in-flight ref/state submission guards across:
  - `IngestionPanel.tsx` (`isSubmitting` + `submittingRef`, disabling submit while showing `"Queuing…"`)
  - `WorkspaceClient.tsx` (`busyJobId` / `busyJobRef`)
  - `CompareWorkspace.tsx` (`isSubmitting` / `submittingRef` / `busyActionId`)
  - `CompareReportView.tsx` (`isVerifying`)
  - `ReviewWorkspace.tsx` (`isQueueing` / `queueingRef` / `busyAction`)
  - `ChallengePanel.tsx` (`isStarting` / `startingRef`)

### E. Phase 11.5 Guard Inspection & Hardening

- **`packages/pipeline/src/compare/compare-stage.ts`**: Tightened `groundedSubclaim` feature substitution to require matching polarity (`isNegated(c.claimText) === isNegated(sentence)`) and presence of every numeric token (`\b\d+(?:\.\d+)?\b`) from `c.claimText` within `sentence`.
- **`packages/pipeline/src/stages/claim-extraction.ts` & `packages/pipeline/src/investigation-pipeline.ts`**: Added `ClaimExtractionRuntimeOptions.excludeContextRanges` and computed `[Draft context: ...]` suffix ranges from `reviewCheckBlocks` so sibling fragment context parentheticals are excluded from cross-attribution as checkable subclaims.
- **Tests**: Added targeted regression cases in `packages/pipeline/tests/compare.test.ts` and `packages/pipeline/tests/phase11-5-reliability.test.ts`.

---

## 2. Offline Verification Summary

### Unit, Integration & UI Suites

- **Pipeline reliability & Compare guards:** `packages/pipeline/tests/compare.test.ts` (`35` tests) and `packages/pipeline/tests/phase11-5-reliability.test.ts` (`6` tests) passing (`41/41`).
- **Phase 11.6 UX regression suite (`apps/web/tests/phase11-6-ux.test.ts`):** `7/7` tests covering plain-English status humanization, `AppHeader`/`SiteHeader` boundaries, `WorkspaceClient` SSR safety, `IngestionPanel` multi-format tabs, contextual Overview discovery + `<details>` progressive disclosure + uncertainty notice ordering, and isolated workspace module rendering.
- **Full Vitest monorepo gate (`pnpm test`) & Real Postgres Note:**
  - Verified against full monorepo Vitest suite and 5 quality gates (recorded in Section 3 after final edits).
  - Live AI/search calls: `0` executed.
  - Real PostgreSQL integration tests remain skipped by default (`RUN_REAL_POSTGRES_TESTS` unset) because no DB migrations or persistence changes were made in Phase 11.6.

### Headless Browser Check (Microsoft Edge, Offline)

Executed against the local production Next.js server (`http://localhost:3011`, `DATABASE_URL=postgresql://none:none@127.0.0.1:1/none`) with local route mocks for `/api/account` and `/api/workspace/*` (`0` external requests, `0` console/page errors, `1440x900` desktop & `390x844` mobile viewports):

- Public demo (`/?demo=d0000001-0000-4000-8000-000000000001#workspace`): `10/10` checks passed (contextual Overview discovery strip, collapsed `<details>` for technical metadata and citations, toggle expansion, Lens tab switching, keyboard `ArrowRight` focus transfer, desktop/mobile overflow `<= 0`, zero console errors, zero external calls).
- Workspace interactive flow (`/workspace`): `18/18` checks passed (incomplete status humanization, collapsed `Account & privacy` disclosure, duplicate-submit guard disabling submit button and limiting to `1` `POST`, Investigate input/report separation, `?mode=` URL synchronization across Compare/Review/Library, `"Triage ready (select claims to check)"` display in Review and Library, hiding `"Your investigations"` on secondary tabs, Browser Back `popstate` recovery, open report preservation across tab switches + `"Resume open report →"`, keyboard `ArrowRight` navigation, desktop/mobile overflow `<= 0`, zero console errors).
- Total headless browser checks passed: `28/28`.

---

## 3. Quality Gates (Verified After Final Edits)

- **`pnpm format:check`**: Passed (`All matched files use Prettier code style!`).
- **`pnpm lint`**: Passed (`eslint .`, exit code `0`).
- **`pnpm typecheck`**: Passed (`pnpm -r run typecheck`, all 8 workspace packages checked with `tsc --noEmit`, exit code `0`).
- **`pnpm test`**: Passed (`Test Files 106 passed | 2 skipped (108)`, `Tests 1332 passed | 10 skipped (1342)`; opt-in skipped suites are `packages/providers/tests/smoke.test.ts` and `packages/db/tests/postgres-integration.test.ts`).
- **`pnpm --filter @ghostwriter/web build`**: Passed (`Compiled successfully`, static pages `11/11` generated cleanly).

## 4. Residual Scope & Next Milestones

- **Phase 12 UI/visual overhaul:** Intentionally deferred; Phase 11.6 focused exclusively on UX flow separation, discoverability, status clarity, duplicate-submit hardening, and progressive disclosure.
- **Deployment / Remote Push / Production Migrations:** Not performed (`master` committed locally only).
