# Phase 11 acceptance report: Workspace and Dossiers

Date: December 7, 2026. Baseline: `e744b58`. Local only: no push, deployment, production migration, live AI or search call, new prompt or paid dependency.

## Implemented capabilities and reused infrastructure

- **Unified library** (`GET /api/workspace/library`). One owner-scoped history of investigations, comparisons and reviews, built on the existing jobs, investigations and result tables.
  - Search covers the title and the submitted text. Wildcards are matched literally.
  - Filters: module, status, saved state and creation dates. Pagination uses offset with `nextOffset`.
  - Linked verifications, review checks and Challenges stay with their parent and are not listed.
  - Rename uses `PATCH /library/{id}` with an owner title that is never sent to a provider. Save, unsave, cancel and delete reuse the existing endpoints. Reopen routes to each module's existing view.
- **Dossiers** (`/api/workspace/dossiers`, `/{id}`, `/{id}/items`, `/{id}/items/{investigationId}`). Create, rename and delete dossiers; add, remove and open reports.
  - Only saved reports the owner owns can be added. Composite foreign keys enforce same-owner membership.
  - Deleting a dossier deletes only membership rows. Deleting a report, or letting an unsaved one expire, removes it from every dossier. Retention is unchanged.
- **Manual reinvestigation** (`POST /investigations/{id}/rerun`, Idempotency-Key, confirmed in the UI). A saved, finished investigation is rerun from its original confirmed input as a new ordinary investigation, linked through `investigation_versions`.
  - The input is the stored text, or the stored verified document and selection.
  - The run uses the usual reservation, active-job limit and daily limit. Reruns always link to the original. The original report is unchanged.
  - `GET /investigations/{id}/versions` compares the original with a rerun: claim verdicts, citations added and removed, Lens findings and evidence coverage.
  - Claims match only on identical, unique wording. Duplicates and reworded claims stay unmatched.
  - Every comparison states that a difference reflects what each run retrieved and does not establish a real-world change.
- **Export** (`GET /library/{id}/export?format=md|html`). Owner-only Markdown, plus a print-friendly HTML page for Save as PDF (`default-src 'none'` CSP, escaped text only).
  - Investigation exports include claims, assessments, uncertainty, verified citations with source title and URL, Lens findings, sources, coverage, limitations and timestamps. Comparison and review exports reuse the existing clipboard summaries.
  - Exports exclude snapshot bodies, snapshot and span hashes, ids, request ids, tokens and provider metadata.
  - Sharing is unchanged: investigations can be shared as before, and comparisons and reviews stay private.
- **Migration 012** adds `investigations.display_title`, `dossiers`, `dossier_items` and `investigation_versions`, with a rollback. Migrations 001–011 are unchanged.
- **UI.** A new "Library and dossiers" workspace tab holds filters, a status and timestamp list, item actions (open, rename, save, export, print, versions, rerun with confirmation, add to or remove from a dossier, delete), pagination, empty, error and loading states, and dossier management. It uses existing styles. The Compare and Review views accept an `initialId`, so items open in place.

## Tests and quality gates

- New suites:
  - `apps/web/tests/phase11-workspace.test.ts` (5): unified history, filters, search, rename and pagination; dossier membership, tenancy and deletion; retention; rerun versions, idempotency and quota; export accuracy, private-data exclusion, escaping and sharing compatibility;
  - `apps/web/tests/phase11-version-diff.test.ts` (1): matching, changed verdicts, unresolved duplicates and the notice.
- Mutation checks for the saved-only dossier membership and saved-only rerun were both caught.
- Gates: `pnpm test` 1,313 passed and 10 skipped (103 files). `typecheck`, `lint`, `format:check` and the web build pass. `/workspace` first load is 169 kB.
- Real PostgreSQL (Neon test branch): 138 of 138 across 13 files, including `phase11-workspace` and the 012 rollback with re-apply.

## Limitations and remaining blockers

- Search for comparisons and reviews covers titles and stored labels only, not document content. The UI and API say so.
- There is no server-side PDF. Print uses the browser's Save as PDF on the print view.
- Version matching is deliberately strict, so reworded claims are not compared.
- Unsaving a dossier member lets it expire under normal retention.
- The library UI was not checked in a browser.
- Migration 012 is applied on the test branch only. Production migrations 010–012 need owner approval and a backup. Earlier release blockers are unchanged.
- Commit: local, on top of `e744b58` (see `git log`).
