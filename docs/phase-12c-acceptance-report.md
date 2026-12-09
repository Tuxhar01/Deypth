# Deypth — Phase 12C Acceptance Report (Flagship Experience Refinement)

**Date:** 2026-12-09  
**Baseline Commit:** `b4b0f8d`  
**Branch:** `master` (not pushed; no deployment triggered)

---

## 1. Visual & Interaction Refinements Implemented

- **Landing Hero & Stage (`apps/web/src/app/editorial.css`):** Fixed light-mode gradient text washout on `.hero-title` and `.stage-illustration-surface` headings, added copper styling to `.mi-illustrative`, stacked `.mi-stage` cards cleanly on `<= 720px` viewports with zero overlap, and compacted the mobile header (`<= 720px`) so logo mark, theme toggle, primary CTA, and drawer trigger fit on one row.
- **Investigation Trail & Demo Gallery (`apps/web/src/app/editorial.css`):** Normalized `.step-timeline-nav` / `.step-tab-btn` wrapping with zero tab overflow, aligned `.storytelling-sticky-col` cleanly, and polished `.demo-card` & `.btn-load-demo` interactions.
- **Workspace Shell & Quota Clarity (`apps/web/src/components/WorkspaceClient.tsx`):** Replaced bare `2/10` quota fraction with explicit `"Daily allowance · X of Y used"` wording.
- **Balanced Sign-In (`apps/web/src/components/WorkspaceClient.tsx`):** Wrapped sign-in in `.auth-split-shell` combining OAuth buttons + AI-processing disclosure with an illustrative evidence-artifact preview card.
- **Compare & Library (`apps/web/src/components/IngestionPanel.tsx`, `apps/web/src/components/compare/CompareWorkspace.tsx`, `apps/web/src/components/library/WorkspaceLibrary.tsx`):** Added `hideHeading` on `IngestionPanel` to eliminate duplicate nested headings inside Compare panels, and moved `Saved` / `From` / `To` filters in Library into an expandable `More filters (saved & dates)` disclosure.

---

## 2. Verification, Build & Browser Results

- **`pnpm format:check`:** Passed (`All matched files use Prettier code style!`).
- **`pnpm lint`:** Passed (`eslint .`).
- **`pnpm typecheck`:** Passed across all 8 workspace projects.
- **`pnpm test`:** `107 passed | 2 skipped (109 files)` — `1336 passed | 10 skipped (1346 tests)`.
- **`pnpm --filter @ghostwriter/web build`:** Passed (`/` `21.3 kB` / First Load `167 kB`; `/workspace` `11.4 kB` / First Load `176 kB`; `/shared` `910 B` / First Load `159 kB`).
- **Offline Browser Verification (`next start -p 3013`, Edge headless, zero live AI/search/DB calls):**
  - `phase12b-landing-verify.mjs`: **17/17 passed** (`1440px` Light & Dark, `390px` reduced-motion, `--disable-webgl --disable-webgl2`).
  - `phase12a1-verify.mjs`: **32/32 passed** across `1440px`, `768px`, and `390px` (Light & Dark, reduced-motion, zero console/page errors).

---

## 3. Screenshots

Inspected under `C:\Users\Tushar Kumar\.gemini\antigravity\brain\c54555b9-17dc-4d13-82c1-f74e0448d78d\scratch\screenshots\`:

- `landing-hero-{light,dark}.png`, `landing-scrolly-light.png`, `landing-mobile-390.png`
- `auth-{light,dark}.png`, `composer-{light,dark,tablet-768,mobile-390}.png`, `report-{light,dark}.png`, `lens-{light,dark}.png`, `challenge-{light,dark}.png`, `trace-{light,dark}.png`, `compare-{light,dark}.png`, `review-{light,dark}.png`, `library-{light,dark}.png`.

---

## 4. Remaining Limitations

- Live OAuth, live AI/search execution, and production PostgreSQL migrations were not run in this UI refinement phase; visual acceptance remains subject to owner review.
