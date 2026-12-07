# Phase 8 implementation specification: Lens, Challenge and Trace

Starting point: `d69095b`. This specification was written after inspecting the pipeline. It fixes the decisions that the implementation follows. The acceptance report (`docs/phase-8-acceptance-report.md`) records what was actually built and measured.

## 1. Principles

- One investigation model. Lens and Trace are deterministic analyses over the existing report. Challenge reuses the existing stage classes (discovery, collection, quality, comparison, span verification) and the existing evidence policy under its own budget coordinator. There is no second pipeline.
- Additive contracts. New report fields are optional. `schemaVersion` stays `2.0.0`. Reports stored before Phase 8 stay valid and are analysed on read.
- Epistemic labels on everything: `OBSERVED`, `DOCUMENT_ASSERTED`, `SOURCE_ATTRIBUTED`, `COMPUTED`, `MODEL_INFERRED`, `UNRESOLVED`.
- No new model calls for Lens or Trace. Challenge makes at most a configured number of searches and comparisons, inside the durable job system and its ledger.

## 2. Shared contracts (`packages/core/src/analysis/`)

- `contracts.ts`: Zod schemas for Lens findings, numerical quantities and computations, Lens analysis, Challenge requests, limits, strategies, sources examined, passages, alternative explanations, results, Trace nodes, edges and graphs, module status and coverage, and analysis versions (`lens/1`, `challenge/1`, `trace/1`).
- `trace.ts`: the deterministic graph builder and graph integrity validator. It is pure TypeScript with no Node dependency, so the server and the browser build the same graph from the same report.

## 3. Lens

Inputs: the formatted report (claims, citations, sources, statement framing), the submitted text, and, on the live path, the pipeline's context gaps with their verified spans.

Finding sources:

1. **Statement framing.** A finding is `ESTABLISHED` only when the framing stage verified it: classification not `ACCURATELY_FRAMED` or `UNDETERMINED`, `isVerified`, `semanticSupportVerified`, and at least one verified span from a framing-eligible source (checked through `isFramingEligibleSource` in `policy/evidence-policy.ts`). The category is derived from the classification.
2. **Deterministic numerical analysis** of the submitted text. A percentage-point confusion (a change between two percentages stated as "N percent" where N equals the point difference and not the relative change) is an `ESTABLISHED` `COMPUTED` finding. Internal contradictions from the existing pathway are reported as computations.
3. **Unresolved questions.** Pattern-detected relative-only changes, nominal currency comparisons across years, causal connectives with a quantitative trend, and context gaps proposed by the comparison model are `UNRESOLVED_QUESTION`. A question is never a finding.

Abstention: missing eligibility, unverified spans, or uncertain materiality produce no finding. With no finding, the notice reads "No material omission identified within the investigated evidence", plus the coverage limits.

Numerical precision (release blocker 1): quantities carry a `precisionClass` (`EXACT_STATED`, `APPROXIMATE_STATED`, `DECIMAL_STATED`, `ROUND_UNSPECIFIED`, `RANGE`, `BOUND`, `SCALED`). A round integer count with no marker is not given an approximation interval for agreement: if agreement depends only on its rounding interval, the relation is `PRECISION_INSUFFICIENT`, not `COMPATIBLE`. Measurements with units keep conventional rounding.

## 4. Challenge

- User-triggered, one claim per action, modes `COUNTEREVIDENCE`, `ALTERNATIVE_EXPLANATION`, `SCOPE_QUALIFICATION`.
- Durable: a child investigation row and an `investigation_jobs` row with `job_kind = 'CHALLENGE'` (migration 009). It uses the same claim, lease, heartbeat, cancellation, fencing, ledger and daily allowance. The parent report is never modified.
- Limits (configurable, upper bounds): 4 queries, 2 rounds, 12 candidate URLs, 6 new snapshots, 6 comparisons, 0 hypothesis requests (alternative-explanation mode only; changed from 1 in the acceptance fixes, and served only by a qualified route). Model-request reservation per Challenge attempt: 7 (was 8).
- Strategy: reuse parent snapshots not yet compared with the claim, then deterministic query templates (neutral verification, primary records, corrections and retractions, scope and definitions; alternative-explanation hypotheses in that mode), a second round only when the first found no eligible stance-bearing evidence.
- Adjudication: the comparison gate and `assessFactualEvidence` over existing and new evidence, unchanged. Relations are classified deterministically from the gate's recorded reasons: genuine contradiction, scope mismatch, different period, methodological disagreement, material qualification, unresolved conflict, unsupported objection, supports original, not relevant.
- Outcomes: `MATERIAL_COUNTEREVIDENCE_IDENTIFIED`, `MATERIAL_QUALIFICATION_IDENTIFIED`, `CONFLICTING_ELIGIBLE_EVIDENCE`, `NO_MATERIAL_COUNTEREVIDENCE_IN_SCOPE`, `INSUFFICIENT_EVIDENCE`, `INCOMPLETE_EXECUTION`. An updated assessment is a proposal, made only when the policy outcome over all evidence differs from the original verdict.
- Persistence: new sources, snapshots, spans, verifications, citations and comparisons are written under the child investigation with the existing writer. The result document is stored in `challenge_results` with a SHA-256 digest and re-verified on read.

## 5. Trace

- Nodes: document, document region, claim, source, snapshot, passage, Lens finding, Challenge result, computation. Each references an existing entity id or a typed derived record. Primary records appear only as sources the policy classifies as `PRIMARY_OFFICIAL`.
- Edges: `EXTRACTED_FROM`, `CONTAINS`, `SUPPORTS`, `CONTRADICTS`, `QUALIFIES`, `PROVIDES_CONTEXT`, `LINKS_TO`, `DECLARES_CANONICAL`, `ATTRIBUTES_TO`, `POSSIBLE_SHARED_ORIGIN`, `COMPUTED_FROM`, `CHALLENGES`, `DERIVED_FROM`. Each has an epistemic class, derivation method, evidence references, uncertainty and verification state.
- Lineage: `sourceLineage` in the report, computed at report time from snapshots and page metadata through `detectDependenceSignals`. It records signals, never dependence or independence. Older reports have no page metadata and get a coverage note.
- Integrity: ids are deterministic hashes of their content keys; nodes and edges are de-duplicated; endpoints must exist; the graph is capped (400 nodes, 1,200 edges) with explicit truncation counts; cycles are allowed and harmless because nothing is traversed recursively without a visited set.

## 6. Persistence (migration 009)

- `investigation_jobs.job_kind` (`INVESTIGATION` default, `CHALLENGE`).
- `investigation_challenges`: child id, parent id, owner, target claim id, mode, request. Composite foreign keys to both investigations, with cascade.
- `challenge_results`: child id, owner, parent id, outcome, analysis version, document, digest.
- Deleting a parent deletes its Challenge children first (same transaction). Retention: children follow their parent and are never purged on their own. Children do not appear in the investigation list.
- Lens and lineage are stored inside the report document (covered by its digest). Trace is derived on read and not stored.

## 7. Interface

The report gains tabs: Overview, Claims, Lens, Challenge, Trace, Sources and evidence. Trace is lazy-loaded with React Flow (MIT) and has a keyboard-accessible list view. Challenge is workspace-only and shows its quota cost before it starts.
