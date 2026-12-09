# Deypth — Phase 12A.1 Acceptance Report (Premium Product Experience Redesign)

**Date:** 2026-12-09  
**Baseline Commit:** `05f05f2`  
**Branch:** `master` (not pushed; no deployment triggered)

---

## 1. Major Design & Workflow Changes

1. **Cohesive Application Shell (`apps/web/src/components/WorkspaceClient.tsx`, `apps/web/src/app/workspace/page.tsx`, `apps/web/src/app/editorial.css`):**
   - Replaced duplicated `<AppHeader>` + horizontal workspace tab bar with one cohesive shell: collapsible desktop sidebar (`ws-sidebar`, `264px` / `68px` toggle) and compact `54px` mobile topbar (`ws-mobile-bar`) + accessible slide-over navigation drawer (`ws-drawer`, `Escape` and backdrop dismiss).
   - Sidebar features prominent **+ New analysis**, **Investigate / Compare / Review / Library** navigation (`aria-current="page"`), **Recent reports** clickable directly into the open report, and compact footer (`account`, `daily allowance`, `ThemeToggle`, `Public Demo`, `Sign out`, `Account & privacy`).
2. **Unified Investigation Composer (`apps/web/src/components/IngestionPanel.tsx`):**
   - Centered welcoming entry view (**"Look beyond the claim."** / **"Check the facts. Discover what's missing."**) supporting pasted text, automatic `https://` URL detection (`Switch to Web page`), PDF, screenshot/image drop & paste, confirmation previews, accessible example chips (`Factual check`, `Missing context`, `Numerical reasoning`), and `"Investigate"` submit label.
3. **Real-Stage Plain-English Progress (`apps/web/src/lib/status-labels.ts`, `apps/web/src/components/InvestigationProgress.tsx`):**
   - Added `PIPELINE_STAGE_LABEL` & `humanizePipelineStage` mapping backend stages (`CLAIM_EXTRACTION` -> `Identifying claims`, `SOURCE_DISCOVERY` -> `Finding relevant sources`, `CLAIM_SOURCE_COMPARISON` -> `Checking evidence`, `MISSING_CONTEXT_DETECTION` / `STATEMENT_FRAMING_SYNTHESIS` -> `Examining missing context`, `REPORT_RECONSTRUCTION` -> `Preparing findings`) with zero simulated percentages.
4. **Signature Investigation Report & Modules:**
   - Structured report overview around the three reader questions (`1. What did Deypth find?`, `2. What evidence supports those findings?`, `3. What remains uncertain or missing?`).
   - Updated `LensPanel.tsx` to humanize framing/outcome codes via `humanizeEnumCode` and show proportional visual tracks (`ratio-visual-track` / `ratio-visual-fill`) for percentage computations.
   - Updated `ChallengePanel.tsx` with approachable choice labels (`Find opposing evidence`, `Check scope and qualifications`, `Explore alternative explanations`), concise daily allowance check, and expandable `Technical request limits`.
   - Updated `CompareWorkspace.tsx` (`Compare documents`), `ReviewWorkspace.tsx` (4-step `1. Draft → 2. Select claims → 3. Check evidence → 4. Review recommendations` stepper, `Analyze draft`), `WorkspaceLibrary.tsx` (prominent `Open` & `Save`/`Unsave`, secondary actions tucked into `More actions`), and signed-out `auth-card-shell`.

---

## 2. Phase 12A Defects Fixed & Root Causes

| Defect                                                                                       | Root Cause                                                                                                                                                                             | Fix                                                                                                                                                                    |
| :------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Near-invisible summary & notice text in Light mode                                           | Hardcoded dark-theme hexes (`#e2e8f0`, `#fbbf24`, `#94a3b8`, `#fef3c7`) in `globals.css` were not overridden in `editorial.css`                                                        | Added semantic `--text-primary` / `--text-secondary` / `--accent-*` overrides in `editorial.css`; verified `rgb(31, 36, 33)` in Light and `rgb(236, 232, 223)` in Dark |
| Stale `"Queued. Track live stage progress below."` banner across completed reports & modules | `WorkspaceClient.tsx` set `message` on submit, never cleared it on `setMode`, `openReport`, or job completion, and rendered it globally above `tabpanel`                               | Cleared `message`/`shareLink` on mode change, report open, new analysis, and when `hasActive` drops to false; scoped banner strictly to Investigate input subview      |
| Ambiguous active/hover/focus tab states & pill clutter                                       | `999px` rounded pill tabs in `editorial.css` + `report.module.css`                                                                                                                     | Switched `[role="tab"]` to crisp editorial underline tabs (`border-bottom: 2px solid var(--accent-primary)`) and toned down status badges to `6px` radii               |
| Duplicate header & mobile topbar overflow (`390px`)                                          | `/workspace` rendered `<AppHeader>` plus `WorkspaceClient` tabs; `.mi-app .header-actions` in `editorial.css` forced `width: 100%` inside `.ws-mobile-bar`, pushing `+ New` off-screen | Unified into `.ws-shell` with a single `54px` `.ws-mobile-bar.site-header` and `.ws-mobile-bar .header-actions { flex: 0 0 auto; width: auto; }` + symbol logo         |
| Overconfident `"Cryptographically Verified"` wording & raw enums                             | `status-labels.ts` labeled `CRYPTOGRAPHICALLY_VERIFIED` as `"Cryptographically Verified"`; `LensPanel.tsx` rendered raw enum codes                                                     | Updated label to `"Exact Quotation Match"` clarifying snapshot containment vs factual truth; humanized `LensPanel` codes                                               |

---

## 3. Verification, Build & Browser Results

- **`pnpm format:check`:** Passed (`All matched files use Prettier code style!`).
- **`pnpm lint`:** Passed (`eslint .`, 0 errors).
- **`pnpm typecheck`:** Passed across all 8 workspace projects.
- **`pnpm --filter @ghostwriter/web build`:** Passed (`/` 19.7 kB, First Load JS 165 kB; `/workspace` 10.1 kB, First Load JS 175 kB; `/shared` 910 B, First Load JS 158 kB).
- **`pnpm test`:** `106 passed | 1 failed | 2 skipped (109 files)` (`1330 passed | 5 failed | 10 skipped`).
  - All Phase 12A.1, Phase 12A (`6/6`), Phase 11.6 (`7/7`), Phase 9 (`4/4`), Phase 8 (`7/7`), and 26/31 tests in `investigation-ui.test.ts` passed.
  - The 5 failing tests in `apps/web/tests/investigation-ui.test.ts` (tests 1, 15, 17, 19, 21) are pre-existing landing-page copy assertions (`"Signature Capability: Structural Context"`, `"Context Gaps"`) against the public landing page (`page.tsx` / `HeroSection.tsx` / `SiteHeader.tsx` / `DifferentiationMatrix.tsx`), which were untouched in Phase 12A.1 and reserved for Phase 12B.
- **Offline Headless Browser Verification (`phase12a1-verify.mjs` against `next start -p 3013`, Edge headless, zero live API/DB calls):**
  - `24/24` assertions passed across **1440px (Light & Dark)**, **768px (reduced-motion)**, and **390px (reduced-motion)**.
  - Verified zero horizontal overflow (`scrollWidth <= innerWidth`), `54px` compact mobile header, `Escape` closes mobile drawer, Light & Dark summary contrast (`rgb(31, 36, 33)` / `rgb(236, 232, 223)`), zero stale queued messages on reports, and zero console/page errors.
  - Screenshots captured and visually inspected in `C:\Users\Tushar Kumar\.gemini\antigravity\brain\c54555b9-17dc-4d13-82c1-f74e0448d78d\scratch\screenshots\`: `auth-{light,dark}.png`, `composer-{light,dark,tablet-768,mobile-390}.png`, `report-{light,dark}.png`, `lens-{light,dark}.png`, `challenge-{light,dark}.png`, `trace-{light,dark}.png`, `compare-{light,dark}.png`, `review-{light,dark}.png`, `library-{light,dark}.png`.

---

## 4. Remaining Limitations & Scope Boundaries

- Public marketing landing page (`/`), 3D hero storytelling, and the 5 pre-existing landing-page copy assertions in `investigation-ui.test.ts` are unchanged and deferred to **Phase 12B**.
- Visual acceptance remains subject to owner review of the rendered application.
- No live AI/search calls, no database migrations, no push to origin, and no Render deployment were performed.
