# Phase 13 acceptance report: final release acceptance

Date: December 7, 2026. Baseline: `bbfa32d`. Feature and design freeze in effect. Local only: nothing was pushed, deployed or migrated in production.

## 1. Changes

Release-critical code paths needed no change: all three live runs behaved fail-closed, and no application defect required a fix. The changes are surgical UI corrections and harness additions.

- **Bento layout.** The cards are reordered (Investigate + Lens / Challenge + Trace + Review / Compare + Workspace), so every row is complete on desktop. On two-column widths the last card spans the row. Lens is no longer a tall card, which removes the empty preview space.
- **Hero CTA wrapping.** "Open Workspace" and "Investigate a Claim" sit on one row. The sample report is a text link ("or view a sample report").
- **Favicon and app icons.** The existing PNGs were recolored with the same hue shift as the logo, so the geometry is unchanged. `favicon.ico` was rebuilt from them. The manifest colors now use `#070D17`.
- **Sample-report copy.** Internal terms ("Phase 2 diagnostic tests", "deterministic case studies", "UI evaluation") were removed. Each sample still says it is an offline, manually constructed fixture.
- **Wording.** "independent HTTPS sources" and "independent web sources" are now "public sources over HTTPS" and "public web sources".
- **Investigate card.** It now says text can be investigated on the public page, and links separately to the Workspace for URLs, PDFs and images.
- **Contrast.** `--text-muted` was 4.35:1 on the surface color, below AA. It is now `#7d91aa`: 5.31:1 on the surface, 4.80:1 on elevated surfaces and 6.03:1 on the background. Other checked pairs were already at least 6.2:1, including buttons and active tabs.
- **Harness (`scripts/acceptance-e2e.ts`).**
  - New case `J` (JWST).
  - `--production-config` matches `render.yaml`: direct Gemini `gemini-3.1-flash-lite`, no router, budget 19/8/3, 110 s deadline.
  - `--ledger release` uses a fresh ledger capped at 95 model and 40 search requests.
  - Release results are written to `docs/qualification/e2e-release-<case>.json`, so the Phase 5B evidence is not overwritten.
- `scripts/phase12-browser-check.mjs` now scrolls through the cards before counting reveals and tilt, because the last row moved below the fold.

Commit: see `git log` (the commit on top of `bbfa32d`).

## 2. Live acceptance (production configuration)

Three approved runs, no reruns, through the production request path (`executeInvestigationRequest`). Totals: 47 model requests (Gemini only) and 25 searches (24 Tavily, 1 Serper fallback).

| Case                        | Wall time | Model requests                            | Searches            | Outcome                                                                                              |
| --------------------------- | --------- | ----------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------- |
| JWST launch                 | 72.4 s    | 15 (all 200)                              | 9 Tavily            | 2 claims accurate, 1 unverifiable; status COMPLETED; coverage incomplete                             |
| Titanic lifeboats           | 72.8 s    | 16 (14 × 200, 2 × 503 recovered by retry) | 5 Tavily            | 1 accurate, 2 unverifiable; framing UNDETERMINED                                                     |
| India population "decrease" | 77.2 s    | 16 (all 200)                              | 9 Tavily + 1 Serper | Decrease claim FACTUALLY_INACCURATE by deterministic numerical reasoning; 1 accurate, 1 unverifiable |

**JWST.**

- Launch date: accurate. The citation is science.nasa.gov, an established source.
- Ariane 5: accurate. Citations from science.nasa.gov, airandspace.si.edu and bbc.com, all established.
- "From Kourou": unverifiable (`EVIDENCE_TANGENTIAL`), a retrieval limitation.
- Framing: `NO_OMISSION_OBSERVED`, a limited observation over the evaluated sample.
- Coverage: budget exhausted (14 comparisons skipped). Notices: `TIME_RESERVED`, `FETCH_INCOMPLETE`.

**Titanic.**

- "20 lifeboats" and "exceeded the Board of Trade rules": unverifiable, because the only source was ineligible (titanicsurvivors.com). The source policy held.
- "Maiden voyage in 1912": accurate. However, the decisive api.parliament.uk quotation is about lifeboats under davits and does not state the year. Its containment was verified, but its semantic support is weak. The verdict is correct, yet this is a **claim-to-evidence mapping weakness** in the comparison model. It is not a containment defect.
- Framing: `UNDETERMINED / SEMANTIC_SUPPORT_UNVERIFIED`. No missing-context finding was established, and none was forced.
- Two Gemini 503s were retried and recovered within budget. Notices: `TIME_RESERVED`, `SEARCH_INCOMPLETE`, `FETCH_INCOMPLETE`.

**India.**

- "1.21 billion in 2011": accurate. The decisive source is pib.gov.in (established); Wikipedia was eligible but not decisive.
- "1.4 billion in 2023": unverifiable (tangential retrieval).
- "Decreased": inaccurate by deterministic numerical reasoning (`VERDICT_NOT_FROM_SOURCES`). Lens recorded one computation. Framing: `PREMISE_INACCURATE`.

**Classification.**

- Provider failures: two transient Gemini 503s, recovered.
- Retrieval limitations: tangential or ineligible sources (Kourou, 20 lifeboats, 1.4 billion).
- Budget: all three runs exhausted the 19-request budget, so coverage is incomplete, and this is disclosed.
- Application defects: none found. One model-quality weakness was observed (the Titanic citation).
- Status `COMPLETED` with `isComplete: false` follows the existing status rules (these notices do not drive status). The summary says each run was technically incomplete.

## 3. Tests and quality gates

- `pnpm test`: 1,313 passed, 10 skipped (103 files). `pnpm typecheck`, `pnpm lint`, `pnpm format:check` and `pnpm --filter @ghostwriter/web build` pass. First load: home 164 kB, `/workspace` 169 kB.
- Landing UI tests: 34 of 34. One assertion was updated for the sample-report link.
- Browser check (Phase 12 suite): 27 of 27 on the final build, covering desktop, reduced motion and mobile.
- Real PostgreSQL: persistence code is unchanged since Phase 11, so the Phase 11 result stands (138 of 138 on the Neon test branch).
- Production migration state, read-only `pnpm migrate --target=production-pooled --verify`: history and checksums verified; **pending versions 8, 9, 10, 11, 12**.

## 4. Release blockers

Resolved in this phase:

- The UI items listed in the brief.
- The "independent sources" wording.
- The contrast shortfall for muted text.

Unresolved:

- Comparison-model semantic support can be weak (Titanic). Verbatim containment holds, but a decisive citation may not state the claim. This is related to release blocker 3 (lexical grounding) and the provisional Qwen qualification. The router is not enabled in production, so Gemini serves every task.
- Free-tier budget: every run exhausted 19 requests, skipping 2–21 comparisons. Verdicts stay conservative, but recall is limited.
- Blocker 1 (numerical precision on real text) remains partial.
- `compare-adjudication/v1`, Challenge hypotheses and broader Review wording remain qualification-blocked, as designed.
- Migrations 008–012 are not applied in production. Until they are, the Workspace, Compare, Review and Library cannot run in production.
- The authenticated Workspace UI was not checked in a browser. The owner checklist below covers it.
- No real-world labelled evaluation exists for Compare, Review or Lens. The phase 8–10 labels are pending owner review.

## 5. Manual authenticated browser checklist (owner)

Sign in with GitHub as an allowed email, then:

1. **Investigate:** queue a text claim, watch the stages, open the report, and check citations, uncertainty, coverage and technical notices.
2. **Lens:** in the report's Lens tab, check that findings and questions are labelled, and that "not analyzed" categories are disclosed.
3. **Challenge:** start one Challenge. Confirm the cost disclosure appears, and that the original report is unchanged afterwards.
4. **Trace:** in the graph and list views, check that selecting a node updates the inspector and that the filters work.
5. **Compare:** run two short text documents. Check the matrix, the disagreements with highlighted passages, the "adjudication not qualified" disclosure, and that verification asks for confirmation.
6. **Review:** run a short draft. Edit the selection, queue checks (confirm the cost and limit message), then accept or dismiss one recommendation and copy the summary.
7. **Library:** search, filter by module and status, rename, save and unsave, then open each module.
8. **Dossiers:** create one, add a saved report, remove it, then delete the dossier and confirm the report remains.
9. **Rerun:** rerun a saved investigation after confirming. Check the versions view and its "does not establish a real-world change" notice.
10. **Exports:** download the Markdown and open the print view (Save as PDF). Confirm there are no snapshot hashes, ids or tokens.
11. **Sharing:** share an investigation, open the link in a private window, then revoke it.
12. **Account:** sign out everywhere.

## 6. Production migration and deployment (owner only)

Migrate **before** deploying. The new code queries tables added in 008–012; the migrations are additive and safe for the currently deployed code.

1. Back up first. Create a Neon branch (snapshot) of production, or run `pg_dump` against `DATABASE_URL_UNPOOLED`. The 6-hour restore window is not a backup.
2. Check the current state: `pnpm migrate --target=production --verify`. Expect pending 8–12.
3. Apply in order (the runner enforces order and checksums): `pnpm migrate --target=production`.
4. Confirm: `pnpm migrate --target=production-pooled --verify`. Expect no pending versions.
5. Render environment:
   - `DATABASE_URL`: the pooled endpoint.
   - `BETTER_AUTH_URL`: the production origin (`https://<service>.onrender.com`).
   - `BETTER_AUTH_SECRET`: at least 32 characters.
   - `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`, with the GitHub OAuth callback `https://<service>.onrender.com/api/auth/callback/github`.
   - `WORKSPACE_ALLOWED_EMAILS`.
   - `TRUST_PROXY` reflecting Render's proxy.
   - Keep the free-tier values in `render.yaml`: budget 19/8/3, 110 s deadline, 1 concurrent investigation, 5 daily attempts per user and 25 globally.
6. Deploy the release commit. Then check `/api/health`: the deployed commit, status `healthy`, and a database mode other than transient.
7. Run the checklist in section 5.

Rollback:

- **Application:** redeploy the previous Render deploy. The schema stays compatible.
- **Database, emergency only:** restore the Neon backup branch. The scripts in `packages/db/src/migrations/rollback/` run in reverse order (012 → 008); they destroy comparison, review, dossier and challenge data, so take a backup first.

## 7. Recommendation: CONDITIONAL GO

**Go** for the public demo: text investigation, sample reports and the landing page. The live runs show correct, fail-closed verdicts, source-policy enforcement, deterministic numerical contradiction, recovered provider faults, and disclosed incompleteness, with latency well inside the 110 s deadline.

**Conditions** for the Workspace modules in production:

1. Back up, then apply migrations 008–012.
2. Correct the auth and OAuth configuration.
3. Run the owner checklist above without a defect.

Known limitations to disclose in demos:

- Coverage is budget-limited on free-tier quotas.
- Comparison-model semantic support can be weak. Prefer the JWST and India cases over the Titanic citation as exemplars.
- Compare adjudication and broader Review wording remain qualification-blocked.

This is not a claim of full production readiness: real-world accuracy has not been evaluated with labelled data.
