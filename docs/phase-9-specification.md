# Phase 9 specification: Narrative Compare

Baseline `3fa0adb`. Release cut: V1 Compare module (development milestone). Phase 8 release blockers, capability limits and pending real-world evaluation stay in force.

## 1. Repository facts this design depends on

- Ingestion (`@ghostwriter/ingestion`) is single-document. `NormalizedDocument` carries blocks with UTF-16 offsets, pages, boxes, OCR confidence, original and corrected text, `textSha256` and `extractedTextSha256`, provenance (extraction location, artifact and metadata verification levels, URL source) and confirmation. `prepareSubmission` re-verifies every submitted document (offsets, hashes, provenance claims, confirmation, URL attestation) and builds a scope of selected blocks that is refused, never truncated, above 5,000 characters.
- `ClaimExtractionStage` (prompt `claim-extraction/v1`, incumbent baseline) extracts claims from one text and locates a verbatim `quoteInInput` deterministically. It has no claim cap and falls back to the whole text as one claim when the call fails or returns nothing.
- The shared numerical policy is `extractStatedQuantities`, `assessNumericCompatibility`, `findStatedChanges` and `assessChangeComparability` in `@ghostwriter/core`.
- Unqualified prompts are gated by `providerHasQualifiedRoute`. Only `ProviderRouter` can answer yes; a direct provider never can.
- Durable jobs: `investigation_jobs.job_kind` (`INVESTIGATION`, `CHALLENGE`), one `investigations` row per job, the dispatch ledger with a per-kind reservation, fenced completion, recovery, cancellation, retention and `deleteInvestigationTree`.
- Trace is a pure builder in core with exhaustive node and edge enums.
- Shares require an `investigation_reports` row.

## 2. Architecture

A comparison is a durable job of a new kind, `COMPARE`, with its own `investigations` row (owner-scoped, saved or unsaved). Migration 010 adds:

- `comparison_documents`: up to four verified `NormalizedDocument`s with their scope, label, hashes and verification level, written in the submit transaction.
- `comparison_results`: the validated report (`compare/1`) with a canonical SHA-256 digest.
- `comparison_verifications`: links a comparison to a user-triggered child `INVESTIGATION` job for selected claims.

The worker runs `InvestigationPipeline.runCompare`, which uses the pipeline's provider (router or coordinator-wrapped), its budget coordinator and its deadlines. A fresh pipeline (and coordinator) is built per attempt, as for Challenge. Compare makes no search or fetch request.

Pipeline (all in `packages/pipeline/src/compare/`, contracts in `packages/core/src/compare/`):

1. **Per-document extraction.** `ClaimExtractionStage` runs once per document on that document's scope text, never on concatenated documents. A recording proxy detects a failed or empty extraction, so the stage's whole-text fallback is never treated as claims; the document is reported as extraction failed. Claims beyond the per-document cap are excluded and counted, never silently dropped.
2. **Claim features (deterministic).** Original wording at the located span, polarity (negation), modality (factual, prediction, opinion, attributed, hypothetical, conditional), attribution speaker, quantities through `extractStatedQuantities`, years, and an explicit normalized scope (entity, predicate, metric, unit, population, geography, time period, definition, conditions, modality, attribution). Unknown stays unknown.
3. **Candidate generation (deterministic).** Pairs of claims from different documents scored on content-word overlap after light stemming and a small change-verb normalization, shared capitalized entities, shared years, and shared quantity dimension or counted noun. Pairs below a floor are dropped; the rest are ranked deterministically and capped. Every omission is counted.
4. **Relationship classification (deterministic).** Modality and attribution differences first, then numerical comparison through the shared policy, then scope dimensions, then lexical equivalence and negation. Contradiction needs compatible scope on every known dimension, factual modality on both sides and no attribution difference. Everything else that needs interpretation stays `UNRESOLVED`.
5. **Semantic adjudication (qualification-blocked).** New prompt `compare-adjudication/v1` (task `COMPARISON`). It runs only through a qualified route, for at most the adjudication cap, only on `UNRESOLVED` candidates. Every claim id and quotation is validated deterministically, offsets are computed by the system, and deterministic gates (scope, modality, attribution, numerical policy) override the model. With no qualified route the report says semantic adjudication is unavailable.
6. **Groups and matrix.** A group is a set of claims whose every pair was directly classified `EQUIVALENT` or `COMPATIBLE`; there is no transitive merge. Matrix rows are groups, other relationships and unmatched claims. Each cell states what is known: agreement, contradiction, qualification, different scope, unresolved, not identified in the selected content (only when that document's extraction was complete and no candidate was omitted) or not evaluated.
7. **Narrative observations (deterministic, span-linked).** Relative versus absolute emphasis, different baselines, time windows and populations, qualifications, attribution differences, causal or consequence wording on one side only, headline versus body (only when heading blocks exist), and context present in one selection but not identified in another (with completeness disclosure). No intent, bias or manipulation category exists.
8. **Lens.** `buildLensAnalysis` runs on each document's scope text. With no external evidence, only its computation findings and questions can appear; material omission needs an external investigation. Capability disclosure is preserved.
9. **Lineage between submitted documents.** Shared wording (the evidence policy's shingle rule), attribution or syndication statements naming another document's declared site name, canonical declarations matching another document's URL, and the same registered domain for two fetched URLs. Publication dates are shown and never used to infer direction. Hyperlinks are not retained by ingestion, which is disclosed.
10. **Report.** Coverage, capability status and a deterministic summary. `FAILED` when fewer than two documents were extracted. `PARTIAL` when a document's extraction failed or did not run, claims or candidate pairs exceeded a cap, an adjudication was skipped for budget or time, or the run was cancelled. Otherwise `COMPLETED`. Qualification-blocked adjudication does not change `status`, because nothing failed and nothing was cut: the pairs stay `UNRESOLVED`, `coverage.complete` is false and the limitation names the blocked prompt.

External verification is a separate user action. The user selects one to four claims and the server queues a normal investigation of their original wording, linked to the comparison. Its status is derived on read. It uses the existing discovery, evidence, citation, policy, routing, budget and ledger, and it can be challenged through the existing Challenge module. The comparison report itself is never modified.

## 3. Limits

| Limit                            | Default | Bound        |
| -------------------------------- | ------- | ------------ |
| Documents                        | 2 to 4  | fixed range  |
| Selected characters per document | 5,000   | 500 to 5,000 |
| Claims kept per document         | 12      | 1 to 12      |
| Total claims                     | 48      | 4 × 12       |
| Candidate pairs                  | 48      | 1 to 48      |
| Model-adjudicated pairs          | 6       | 0 to 6       |

Model-request reservation per attempt: documents (4) + adjudications (6) + 1 margin = 11, below the 19-request investigation reservation. With adjudication blocked, at most four requests are made. Each extraction prompt is about 2,000 input tokens (5,000 characters plus instructions), within the existing extraction contract. Four sequential calls fit the 110-second service deadline and a rolling window of 12 requests per minute.

## 4. Persistence and lifecycle

- Deleting a comparison deletes its documents, result, links and linked verification investigations (with their own Challenges) in one transaction.
- Verification children follow their comparison: they are not listed as investigations, are not purged on their own, and a comparison with an active child is not purged.
- Account deletion removes everything.
- Comparisons are not shareable in this phase. Existing share, report, document and analysis endpoints refuse comparison ids.
- Reading a result re-verifies digest, schema, identity, document fingerprints and every span against the stored document scope.

## 5. Out of scope

Automatic investigation of disagreements, comparison sharing, product-wide redesign, embeddings or vector stores, and activation of the adjudication prompt.
