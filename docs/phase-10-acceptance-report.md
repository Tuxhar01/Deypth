# Phase 10 acceptance report: Editorial Review

Date: December 7, 2026. Baseline: `0fc6c60`. Local only: no push, deployment, production migration, live AI or search call, or paid service. Release cut: V1 Review module.

## 1. Implemented capabilities and architecture reuse

- **Triage (durable job kind `REVIEW`).** The draft is ingested as text, URL, PDF or image through the Phase 7 checks, with a review limit of 20,000 selected characters. A larger selection is refused with `413 SCOPE_TOO_LARGE`, never truncated. `ReviewTriageStage` (`packages/pipeline/src/review/triage.ts`) splits the scope into contiguous segments of at most 5,000 characters, cutting at block ends first and then sentence ends, so every character is in exactly one segment. The existing `claim-extraction/v1` runs once per segment. Claims keep verified draft offsets, SHA-256 hashes and block regions. The extraction fallback is never treated as claims. At most 40 claims are listed, and any beyond that are counted and disclosed.
- **Prioritization.** The score is deterministic and explainable. Points: statistic 3, causal claim 2, comparative or superlative 2, absolute wording 1, named entity or date 1, attributed statement −1. A claim that is not a factual assertion, or whose wording was not located, scores 0 and cannot be suggested (unlocated claims cannot be selected at all). Up to 12 claims are suggested. The author edits the selection, and it is frozen once checks are queued.
- **Checks reuse investigations.** Selected claims are grouped, up to 3 per check, with joined wording of at most 5,000 characters. Each group's original wording becomes an ordinary `INVESTIGATION` job with a TEXT submitted document of one block per claim, linked through `review_checks`. Results map back to review claims by block id, deterministically. Each check uses the existing pipeline, qualified prompts, evidence policy, routing, budget, ledger and daily attempt. Checks are opened, challenged and traced through the existing investigation endpoints and report view.
- **Recommendations** (`apps/web/src/lib/review-recommendations.ts`) are derived on read, deterministically, from verified check reports:
  - inaccurate → correct the assertion;
  - conflicting or partial → investigate;
  - accurate → add the supporting evidence;
  - unverifiable → reconsider only after a complete evaluation, otherwise investigate;
  - established Lens finding → add context, or clarify numerical scope.

  Each recommendation carries the original passage, the check and claim ids, the factual status, evidence ids with quotations, Lens finding ids and uncertainty. **Suggested wording** appears only as an established Lens clarification grounded by evidence or a deterministic computation. It is never written for a contradicted claim, and the draft is never rewritten. Accepted, dismissed and pending states are stored separately and never change an assessment.

- **Persistence.** Migration `011_editorial_review.sql` adds `review_drafts` and `review_results`, which are immutable (the result carries a digest), plus `review_selections`, `review_checks` and `review_recommendation_states`. Reads re-verify the digest, schema, identity, draft fingerprint and every span. Deleting a review deletes its checks (with their Challenges). Checks are not listed or purged independently. The rollback deletes dependent rows in the same order as `deleteInvestigationTree`. Migrations 001–010 are unchanged.
- **API.** `/api/workspace/reviews` (GET, POST) and `/{id}` (GET, DELETE), plus `/cancel`, `/selection` (PUT), `/checks` (POST, user-triggered, Idempotency-Key) and `/recommendations` (PUT).
- **UI.** The workspace has a "Review a draft" tab (lazy-loaded `ReviewWorkspace`). It shows:
  - the cost disclosure before triage, and a confirmation with check count and reservation before checks;
  - draft overview and coverage;
  - claims with status (not selected, selected, queued, running, checked, check incomplete) and priority reasons;
  - prioritized findings with passage, instruction, suggested wording or its absence, an evidence inspector and uncertainty;
  - "Open check" for Lens, Challenge and Trace;
  - unresolved and resolved items, a checklist, and a copyable summary.

  No view calls a draft safe or ready to publish.

## 2. Tests, gates and real PostgreSQL

- New suites:
  - `packages/pipeline/tests/review-triage.test.ts` (7): segmentation and provenance, caps, failed segments, cancellation, prioritization;
  - `apps/web/tests/phase10-recommendations.test.ts` (7): evidence links, no fabricated or ungrounded wording, numerical and unverifiable safeguards, the clipboard summary;
  - `apps/web/tests/phase10-review.test.ts` (7): triage, ledger and logs, refusal over the limit, selection, checks and recommendations, active and daily limits with deferred checks, cancellation, tenancy, deletion, integrity.
- Mutation checks were caught for Lens grounding of suggested wording, check queuing past the active limit, and the non-factual suggestion gate. The non-factual gate needed a stronger fixture first.
- Gates: `pnpm test` 1,307 passed and 10 skipped (101 files). `typecheck`, `lint`, `format:check` and the web build pass. `/workspace` first load is 169 kB (168 kB in Phase 9).
- Real PostgreSQL (Neon test branch): 133 of 133 across 12 files, including `phase10-review` and the 011 rollback with re-apply.

## 3. Resource consumption and performance

- Triage reserves 5 model requests (4 segments + 1) and makes no search. It costs one daily attempt.
- Each check is an investigation with the normal reservation (19), web searches and one daily attempt. Twelve claims at 3 per check need 4 checks. With the defaults (5 daily attempts, 2 active jobs), one full review uses the whole daily allowance, and checks past the active limit are left unqueued and reported. The author queues them later. Limits are never bypassed.
- The four sequential extractions fit the 110-second deadline, as validated for Compare in Phase 9. Deterministic triage work is milliseconds.

## 4. Partial or qualification-blocked

- No new semantic prompt was added. Suggested wording beyond established Lens clarifications is not generated (Proposed). It would need a new qualified prompt.
- Checks re-extract claims from the claims' own wording, which costs one extraction request per check. Passing pre-extracted claims into an investigation would need a pipeline change.
- The Review UI was not checked in a browser; it is covered by typecheck, lint, the build and the API tests. No seeded rollback test exists for 011 (the empty-schema rollback runs on real PostgreSQL).
- Recommendation and priority quality on real drafts is unmeasured. There is no labelled evaluation set.

## 5. Remaining blockers

The Phase 9 blockers still apply. Migration 011 is applied on the test branch only. Activation needs owner approval of production migrations 010 and 011, a browser check of the Review flow, and an evaluation set for real-draft triage and recommendations. The commit is local on top of `0fc6c60` (see `git log`).
