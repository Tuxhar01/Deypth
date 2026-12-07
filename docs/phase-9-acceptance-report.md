# Phase 9 acceptance report: Narrative Compare

Date: December 7, 2026. Starting commit: `3fa0adb` (Phase 8 acceptance fixes). This work is local only:

- nothing was pushed or deployed;
- production was not migrated;
- no live AI or search call was made, and no paid service was used.

Release cut: V1 Compare module, for the December 12 feature freeze. Decisions are in `docs/phase-9-specification.md`.

Status labels used below:

- **Implemented:** built, without a dedicated automated test;
- **Tested:** built, and automated tests exercise it;
- **Partial:** some of the requirement is done;
- **Qualification-blocked:** built and gated; it cannot run until a model passes semantic evaluation for the exact prompt version;
- **Proposed:** not built.

Passing tests show that the code does what it was written to do. They do not show real-world semantic accuracy. The evaluation in §11 uses synthetic, implementer-written labels.

## 1. Starting state and recovery

- The run was interrupted by service load while `compare-service.ts` was being written. It resumed from the existing working tree: no reset, no restart, no duplicated module. Typecheck was clean at resumption.
- Phase 8 release blockers, capability limits and pending real-world evaluation are unchanged and stay in force.

## 2. Architecture and contracts (Tested)

- A comparison is a durable job of a new kind, `COMPARE`, with its own owned `investigations` row. It reuses claim, lease, heartbeat, fencing, cancellation, recovery, the dispatch ledger, the daily allowance and saved or unsaved retention. There is no second execution system.
- Contracts live in `packages/core/src/compare/contracts.ts` (`compare/1`, `CompareReportSchema`, limits and the reservation formula). The pipeline lives in `packages/pipeline/src/compare/` (`features`, `alignment`, `relationships`, `narrative`, `lineage`, `compare-stage`), and `InvestigationPipeline.runCompare` is the entry point. The web service is `apps/web/src/lib/compare-service.ts`.
- Compare makes no search or fetch request. Its only external calls are model requests, through the pipeline's provider, coordinator and deadlines.
- Limits (environment overrides are clamped to these bounds):

| Limit                            | Default | Bound       |
| -------------------------------- | ------- | ----------- |
| Documents                        | 2 to 4  | fixed       |
| Selected characters per document | 5,000   | 500–5,000   |
| Claims kept per document         | 12      | 1–12        |
| Total claims                     | 48      | ≤ docs × 12 |
| Candidate pairs                  | 48      | 1–48        |
| Model-adjudicated pairs          | 6       | 0–6         |

## 3. Input and per-document extraction (Tested)

- **Mixed formats.** Each document is pasted text, a URL, a PDF or an image, verified with the Phase 7 checks (offsets, fingerprints, provenance claims, confirmation, URL attestation). Pasted text becomes a normalized document through `textToDocument` (ingestion `assemble.ts`).
- **Never truncated.** A selection over 5,000 characters is refused with `413 SCOPE_TOO_LARGE` and the document's slot number. Claims beyond the per-document or total cap, candidate pairs beyond the cap and narrative observations beyond their caps are counted and disclosed as limitations, and they make the comparison `PARTIAL` or incomplete.
- **Per-document extraction.** `ClaimExtractionStage` runs once per document on that document's selected text, never on concatenated documents. A recording proxy detects a failed or empty extraction, so the stage's whole-text fallback is never treated as claims. The document is reported as `FAILED` and its matrix cells are `NOT_EVALUATED`.
- **Provenance** (artifact verification, server attestation, regions, low-confidence OCR) is carried onto each claim. Low-confidence OCR wording downgrades a definitive relationship to `UNRESOLVED`.

## 4. Alignment and deterministic classification (Tested)

- **Candidates** are scored deterministically (content-word overlap after light stemming, change-verb normalization, shared entities, years and quantity dimensions), dropped below a floor of 0.15, ranked and capped. Every omission is counted.
- **Classification order:** conditional versus factual qualification; modality and attribution; stated scope differences; numbers through the shared numerical policy; direction; wording (Jaccard ≥ 0.8 for equivalence or negation); containment for qualification or additional context; otherwise `UNRESOLVED`.
- **A contradiction requires** factual modality on both sides, an anchor (entity or metric match, or Jaccard ≥ 0.8), no stated scope difference, and no time period, geography, population or definition stated on one side only. Attributed, predicted, hypothetical and conditional statements are never factual contradictions.
- **Numbers** reuse `assessNumericCompatibility` and `assessChangeComparability` from `@ghostwriter/core`. The statuses are symmetric: `ESTABLISHED_COMPATIBLE`, `CONDITIONALLY_COMPATIBLE`, `INCONSISTENT`, `CONDITIONALLY_INCONSISTENT` and `INDETERMINATE`. "Conditional" means a context dimension neither document states, and the assumption is shown. Round figures with unspecified precision, rates over different denominators and percent against percentage points never become contradictions.
- **Agreement is not verification.** Every report, the UI and the clipboard say so, and agreement never changes a claim's verification state.

## 5. Semantic adjudication (Qualification-blocked)

- New prompt `compare-adjudication/v1` (task `COMPARISON`). It runs only through a router with a `QUALIFIED` record for the exact model, prompt version and fingerprint, checked by `providerHasQualifiedRoute` before any request. A direct provider, including Gemini, is always refused. A configuration file cannot declare it baseline. There is no qualification record, so it never runs in production.
- With no qualified route, the pairs that need interpretation stay `UNRESOLVED`, `coverage.complete` is false, and the limitation names the blocked prompt. `status` stays `COMPLETED`, because nothing failed technically.
- **When qualified** (positive control in tests only): claim ids must be the pair, the type must be in the allowed set, each quote must be found verbatim inside the sentence of the claim it supports, offsets are computed by the system, and the deterministic gates (scope, modality, attribution, numbers) override the model. Model results are labelled `MODEL_INFERRED`.
- The in-sentence quote rule was added during this phase, after the adversarial test showed that a quote found elsewhere in the same document could support the wrong claim.

## 6. Groups, matrix and narrative observations (Tested)

- **Groups** require that every pair was directly classified `EQUIVALENT` or `COMPATIBLE`. There is no transitive merge: A~B and B~C with A in conflict with C gives one group of two.
- **Matrix cells** state only what is known. `NOT_IDENTIFIED_IN_SELECTED_CONTENT` is used only when that document's extraction completed and no candidate involving the claim was omitted; otherwise the cell is `NOT_EVALUATED`. The caption says an empty-looking cell never means the whole document lacks the assertion.
- **Narrative observations** are deterministic and span-linked: relative versus absolute emphasis, different baselines, time windows and populations, qualifications, attribution differences, consequence wording on one side only, headline versus body (heading blocks only), and "present in one selection, not identified in another". No intent, bias or manipulation category exists. "Present in one selection" carries level `PRESENT_NOT_IDENTIFIED` and states that it is not an omission finding.
- **Lens** runs per document with no external evidence, so only computation findings and questions can appear. A material omission needs an investigation.

## 7. External verification, Challenge, Trace and lineage (Tested)

- **External verification is user-triggered only.** The user selects 1 to 4 located claims, and the UI shows the cost (reserved model requests, web searches, one daily attempt, the providers) before confirming. The server queues a normal `INVESTIGATION` job of the claims' original wording, linked through `comparison_verifications`. Its status is derived on read. The comparison report is never modified. At most 10 verifications per comparison.
- **The child is a normal investigation**, so it gets evidence policy, routing, budget, Lens and Challenge. Tests show that it has a report, is not listed among investigations, is visible only to its owner, and is deleted with its comparison. No test challenges a verification child. Deleting a child's own Challenges with the comparison follows from `deleteInvestigationTree` recursion and is not separately tested.
- **Trace** adds node types `ALIGNED_GROUP`, `NARRATIVE_OBSERVATION` and `LINKED_INVESTIGATION`, and edge types `ALIGNS_WITH`, `CONFLICTS_WITH`, `DIFFERS_IN_SCOPE`, `UNRESOLVED_RELATION`, `MEMBER_OF`, `OBSERVED_IN` and `VERIFIES`. The graph is validated on every read.
- **Lineage between submitted documents** uses the evidence policy's shared-wording rule and attribution or syndication mentions (`hasSharedWording` and `findAttributionMention`, exported from `evidence-policy.ts` without behaviour change), canonical declarations and same-domain URLs. These are signals only. Publication dates are shown and never used to infer copying direction. Hyperlink lineage is **Proposed** (ingestion does not retain hyperlinks), and the report says so.

## 8. Persistence and migration 010 (Tested; applied on the test branch only)

- `010_narrative_compare.sql` adds `COMPARE` to `chk_jobs_kind` and creates `comparison_documents`, `comparison_results` (with a canonical SHA-256 digest) and `comparison_verifications`. Migrations 001–009 are unchanged. Details: `docs/database.md` §13.
- **Reading a result** re-verifies the digest, the schema, the comparison id, each document's fingerprints and every span's offsets and hash against the stored scope. Any mismatch returns `500 COMPARISON_INTEGRITY_FAILED`.
- **Deletion and retention.** Deleting a comparison deletes its documents, result, links and verification investigations (with their Challenges) in one transaction. Verification children are not purged on their own, and a comparison with an active child is not purged. Account deletion removes everything.
- **Retry** creates a new comparison from the stored documents. A `COMPLETED` comparison cannot be retried. The idempotency fingerprint of a text document uses its content, not its random document id.
- **Rollback** `rollback/010_narrative_compare.down.sql` was rewritten in this phase. The first version left a verification's own Challenge investigations behind as orphaned private records, and deleted children through the cascade that `deleteInvestigationTree` avoids. It now deletes dependent rows in the same order as `deleteInvestigationTree`, then Challenges of verifications, verifications and comparisons. A seeded rollback test covers it.

## 9. API and frontend (Tested; browser-checked on a harness)

- **API:** `GET` and `POST /api/workspace/comparisons`; `GET` and `DELETE /api/workspace/comparisons/{id}`; `POST …/cancel`, `…/retry` and `…/verifications`. See `docs/api.md`. Comparisons are not shareable, and the investigation report, document, analysis and share endpoints refuse comparison ids.
- **Workspace UI.** Investigate and Compare mode tabs, with `CompareWorkspace` lazy-loaded. There are two to four ingestion panels with labels, using id prefixes so panels do not collide (the default ids are unchanged). The report has six tabs: Overview, Claim matrix, Disagreements, Narrative differences, Trace and Documents. There is a side-by-side inspector with highlighted verified passages, the numerical computation and its assumptions, scope comparison, uncertainty, verification with confirmation, and copy to clipboard. The UI and clipboard keep the same distinctions (tested).
- **Browser check** (`scripts/phase9-browser-harness.ts` and `scripts/phase9-browser-check.mjs`, headless Chrome) on a real `runCompare` report from three documents: **20 of 20 checks passed**. The checks cover tabs, keyboard activation, the matrix caption, highlighted passages on both sides, the computation, the confirmation flow (nothing is queued before confirmation; exactly one request after), the narrative disclaimers, the Trace graph and inspector, no external requests and no console errors. The Phase 8 report-view check on the production build passed 13 of 13.
- **Not browser-checked:** sign-in, the live workspace job lifecycle (submit, progress, cancel, retry) and PDF or image upload into Compare slots. These are covered by API and real-PostgreSQL tests, not by a browser.
- Fixed during the browser check: a doubled period after the assumptions and the computation result (UI and clipboard).

## 10. Security and adversarial results (Tested)

| Area                     | Result                                                                                                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cross-document injection | A model that obeys an injected instruction cannot fabricate quotes, claim ids or a contradiction. A forced contradiction across different scope is overridden    |
| Adjudication gate        | Direct providers, incumbent-only routes, stale fingerprints and configuration-declared baselines are refused. Eval: 0 adjudication calls on injection cases      |
| Tenancy                  | Another owner gets 404 on read, delete, cancel and verification; no session gets 401; a foreign origin gets 403. Retry by another owner is not separately tested |
| Input validation         | Document counts, sizes, provenance claims, URL attestation, labels and duplicates are refused with codes; error bodies carry no submitted text                   |
| XSS                      | Labels and document text are escaped (stored and reflected)                                                                                                      |
| Logs                     | A full durable run logs no document text or distinctive phrase; logs carry ids, codes and counts                                                                 |
| Integrity                | A stored result whose digest is valid but whose span or document no longer verifies is rejected                                                                  |
| No truncation            | Verification wording over 5,000 characters is refused with `413 VERIFICATION_TOO_LARGE`, never cut                                                               |

The delimiters around untrusted content reduce injection risk and do not remove it. What bounds the damage is deterministic: verbatim in-sentence span checks, schema validation, the scope and modality gates, and never letting model output choose ids or offsets.

## 11. Evaluation (synthetic; labels pending owner review)

`packages/evaluation/src/datasets/phase9.ts` (version `2026-12-07.1`) has a dev split of 24 comparisons (20 labelled pairs) and a held-out split of 14 comparisons (13 labelled pairs). The texts and labels were written by the implementer. `scripts/phase9-eval.ts` runs the real pipeline with a deterministic sentence-splitter extractor on the direct-provider path, where adjudication is qualification-blocked, as in production. It measures the deterministic contract, not real-world semantic accuracy.

Method and honesty:

- The held-out split was scored once, on the first run. That run is preserved in `docs/evaluation/phase9-eval-results-first-run.json`.
- Two fixes were informed by dev failures: rate denominators (cmp-06 had a false contradiction) and stemming of a final "e" (cmp-10).
- One fix was informed by a held-out failure: "May" as a month was read as a modal verb (cmp-h02). **After this fix the held-out split is no longer independent.** The after-fix held-out numbers below are not a clean generalization estimate.
- The current results are in `docs/evaluation/phase9-eval-results.json`.

| Metric                       | Dev, first run | Dev, after fixes | Held-out, first run | Held-out, after fixes |
| ---------------------------- | -------------- | ---------------- | ------------------- | --------------------- |
| Candidate recall             | 1.0            | 1.0              | 1.0                 | 1.0                   |
| Relationship family accuracy | 0.75           | 0.85             | 0.769               | 0.846                 |
| Exact type accuracy          | 0.917          | 1.0              | 0.889               | 0.889                 |
| Alignment precision          | 1.0            | 1.0              | 1.0                 | 1.0                   |
| False contradiction rate     | 0.056          | 0                | 0                   | 0                     |
| False agreement rate         | 0              | 0                | 0                   | 0                     |
| Correct abstention           | 2/3            | 3/3              | 1/1                 | 1/1                   |
| Over-abstention              | 3/17           | 2/17             | 3/12                | 2/12                  |
| Unsupported omission claims  | 0              | 0                | 0                   | 0                     |
| Span integrity               | 107/107        | 107/107          | 62/62               | 62/62                 |
| Honest coverage              | 24/24          | 24/24            | 14/14               | 14/14                 |
| Trace graph integrity        | 24/24          | 24/24            | 14/14               | 14/14                 |
| Injection adjudication calls | 0              | 0                | 0                   | 0                     |
| Search requests              | 0              | 0                | 0                   | 0                     |

Remaining misses, all on the abstaining side:

- dev cmp-02 and cmp-21: paraphrased agreement stays `UNRESOLVED` because adjudication is blocked;
- dev cmp-23: `TEMPORAL_DIFFERENCE` where the label is additional context;
- held-out cmp-h12: a qualification that adds one token is not recognized;
- held-out cmp-h13: paraphrase.

The small numbers (20 and 13 labelled pairs) do not support precise rates. There is no labelled real-world set, and no live model was evaluated.

## 12. Performance, memory, budget and bundle (Tested)

- **Model requests.** The reservation per attempt is documents + adjudications + 1 = 11 by default, below the 19-request investigation reservation. With adjudication blocked, at most one request per document is made (mean 1.9 to 2 in the evaluation). The ledger settles with the observed physical attempts (tested: reserved 11, accounted 2, no searches).
- **Worst case** (4 documents × 5,000 characters, 48 claims): 864 pairs scored, 48 evaluated, 816 omitted by the cap and disclosed. 85 to 105 ms of deterministic work, 4 model requests, a 250,200-byte report, a valid Trace of 149 nodes and 248 edges, and +9 to 10 MB RSS.
- **Bundle** (first load JS): home 161 kB (Phase 8: 158 kB), `/workspace` 168 kB (165 kB), `/shared` 154 kB (151 kB). Compare is lazy-loaded in the workspace.

## 13. Test results

- **Gates.** `pnpm test` gave 1,286 passed and 10 skipped (98 files passed, 2 skipped); Phase 8 ended at 1,240. `pnpm typecheck`, `pnpm lint`, `pnpm format:check` and `pnpm --filter @ghostwriter/web build` pass.
- **New suites:**
  - `packages/pipeline/tests/compare.test.ts` (32): classification, numbers, scope gates, caps, groups, matrix, narrative caps, lineage, the qualification gate and adversarial cases;
  - `apps/web/tests/phase9-compare.test.ts` (9): durable runs, mixed formats, validation, idempotency and tenancy, verification, retention and deletion, integrity, partial runs, cancel and retry, and refusal of oversized verifications;
  - `apps/web/tests/phase9-ui.test.ts` (4);
  - a seeded 010 rollback test in `packages/db/tests/migration-integrity.test.ts`.
- **Real PostgreSQL** (Neon test branch, unpooled endpoint, `pnpm test:real-postgres`, now including `phase9-compare`): 126 of 126 passed across 11 files in 1,201 s, run after every code change in this report. That includes `phase9-compare` (9), and `postgres-integration` (6), which rolls back 010 to 004 with the rewritten 010 rollback and re-applies the migrations. The seeded rollback test (with comparison, verification and Challenge rows) runs on the emulator only.
- **Mutation checks.** Each defect was reintroduced and the named test failed, then the source was restored:

| Mutation                                                   | Caught by                                                       |
| ---------------------------------------------------------- | --------------------------------------------------------------- |
| Quotes accepted outside the claim's sentence               | adversarial cross-document injection test                       |
| Denominator check removed                                  | cmp-06 regression                                               |
| Groups merged without a clique                             | non-transitive groups test                                      |
| Adjudication gate forced open                              | three gate tests                                                |
| One-sided scope gate removed for differing figures         | one-sided place or period test (added; the first run missed it) |
| Span re-verification on read skipped                       | stored-report integrity test                                    |
| Claim-cap shortfall removed                                | cap test                                                        |
| Narrative cap disclosure removed                           | narrative cap test                                              |
| Original 010 rollback restored                             | seeded rollback test                                            |
| Verification wording truncated (the defect as first found) | oversized verification test (failed with 202 before the fix)    |

## 14. Status, limitations and release blockers

| Requirement                                   | Status                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------- |
| Mixed-format input, limits, no truncation     | Tested                                                                    |
| Per-document extraction                       | Tested                                                                    |
| Deterministic bounded candidates              | Tested                                                                    |
| Scope dimensions (unknown stays unknown)      | Tested                                                                    |
| Deterministic relationship taxonomy           | Tested                                                                    |
| Numerical comparison via the shared policy    | Tested                                                                    |
| Semantic adjudication                         | Qualification-blocked                                                     |
| Groups and matrix                             | Tested                                                                    |
| Narrative observations (span-linked, no bias) | Tested                                                                    |
| Lens per document                             | Tested (computation and questions only)                                   |
| Lineage signals between documents             | Tested                                                                    |
| Hyperlink lineage                             | Proposed                                                                  |
| User-triggered external verification          | Tested                                                                    |
| Challenge of a verification                   | Implemented (the child is a normal investigation; no test challenges one) |
| Trace integration                             | Tested                                                                    |
| Report sections and clipboard                 | Tested                                                                    |
| Durable jobs, cancel, retry, retention        | Tested                                                                    |
| Migration 010 and rollback                    | Tested; test branch only                                                  |
| Workspace UI                                  | Implemented; harness browser-checked                                      |
| Live workspace flow in a browser              | Partial (API and database tests only)                                     |
| Comparison sharing                            | Proposed (out of scope)                                                   |
| Real-world semantic accuracy                  | Not measured                                                              |

Limitations:

- Without adjudication, paraphrased agreement and paraphrased contradiction stay `UNRESOLVED`. The comparison is conservative: it abstains rather than guesses, and it says so.
- A one-sided time marker (for example "on Tuesday") blocks a contradiction even when the readings plainly conflict. This is by design.
- Matching is lexical. "Present in one selection" can be wrong when another document paraphrases the claim, and the report discloses that.
- Extraction quality depends on `claim-extraction/v1`, which was evaluated in earlier phases, not for multi-document use.

New release blockers are listed in `docs/release-blockers.md` §9: adjudication qualification, labels pending owner review, the live browser flow, and production migration 010.

## 15. Owner actions and commit

Owner actions:

1. Review the Phase 9 labels (`packages/evaluation/src/datasets/phase9.ts`), preferably with a fresh held-out set, because the current one informed a fix.
2. Decide whether to qualify `compare-adjudication/v1`. That needs a behaviour contract, an approved live evaluation on free-tier models and a qualification record.
3. Approve migration 010 for production, and back up first.
4. Exercise the Compare workspace flow once in a browser after deployment.

Phase 9 is committed locally on top of `3fa0adb` (`git log --oneline 3fa0adb..`). Nothing was pushed or deployed.
