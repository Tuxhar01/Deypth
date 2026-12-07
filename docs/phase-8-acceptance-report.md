# Phase 8 acceptance report: Lens, Challenge and Trace

Date: December 7, 2026. Starting commit: `d69095b` (Phase 7). This work is local only:

- nothing was pushed or deployed;
- production was not migrated;
- no live AI or search call was made.

Release cut: V1 Lens, Challenge and Trace modules, for the December 12 feature freeze. The specification is in `docs/phase-8-specification.md`.

Status labels used below:

- **implemented and tested:** automated tests exercise it;
- **implemented:** built, but without a dedicated automated test;
- **partial:** some of the requirement is done;
- **proposed:** not built.

## 1. Starting state and Phase 7 acceptance

- Phase 7 was accepted at `d69095b`. The owner reported that browser-based extraction works.
- This report is recorded in `docs/phase-7-acceptance-report.md` (§6, §11, §12). It names no browsers, file types or OCR accuracy, because the owner reported none.
- All release blockers are preserved.

## 2. Shared architecture and contracts (implemented and tested)

- **Contracts** are in `packages/core/src/analysis/contracts.ts`. They are Zod schemas with version tags `lens/1`, `challenge/1`, `trace/1` and `lineage/1`. They cover:
  - Lens findings, quantities and computations;
  - lineage;
  - Challenge request, limits, strategy, source, passage, alternative explanation and result;
  - Trace node, edge and graph;
  - module status and uncertainty.
- **Epistemic classes:** `OBSERVED`, `DOCUMENT_ASSERTED`, `SOURCE_ATTRIBUTED`, `COMPUTED`, `MODEL_INFERRED` and `UNRESOLVED`.
- **Additive report fields** (`schemaVersion` stays `2.0.0`):
  - `lens`;
  - `sourceLineage`;
  - `citations[].evidenceSpanId`;
  - `ClaimSourceComparison.proposedStance` and `stanceGateReasons`.
- **Compatibility.** Reports stored before Phase 8 and the curated demo fixtures still validate:
  - In the workspace, Lens is derived on read from the stored report and labelled `DERIVED_ON_READ`.
  - Trace is built for any report.
  - Public demo fixtures show an explicit "Lens not available" state, because their stored output is never altered.
- **No second pipeline.**
  - Lens and Trace make no model call.
  - Challenge reuses the existing stage classes through `InvestigationPipeline.runChallenge`. It runs under the same provider routing, budget coordinator, rate limits, retry ownership and deadlines.

## 3. Lens and numerical safeguards (implemented and tested)

### Taxonomy

The 14 categories are:

- missing denominator;
- missing baseline;
- selective timeframe;
- scope mismatch;
- absolute versus relative change;
- percentage-point confusion;
- nominal versus real values;
- correlation as causation;
- omitted qualification;
- selective evidence;
- misleading quotation context;
- unsupported generalization;
- unrepresentative example;
- ambiguous definition.

Support differs by category. This list was corrected in the acceptance fixes (§14). The original text said "the last four" had no detector, which named one category that is detected and missed one that is not.

| Support                                              | Categories                                                                                                                                  |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Can be established (verified framing or computation) | missing denominator, missing baseline, selective timeframe, omitted qualification, misleading quotation context, percentage-point confusion |
| Raised only as unresolved questions                  | absolute versus relative change, nominal versus real values, correlation as causation                                                       |
| Not analyzed (defined in the contract, no detector)  | scope mismatch, selective evidence, unsupported generalization, unrepresentative example, ambiguous definition                              |

The single source of truth is `LENS_CATEGORY_SUPPORT` in `packages/core/src/analysis/contracts.ts`.

### Eligibility rules (`packages/pipeline/src/analysis/lens.ts`)

- **ESTABLISHED via verified framing.** All of these must hold:
  - the classification is not `ACCURATELY_FRAMED` or `UNDETERMINED`;
  - `isVerified` is true;
  - `semanticSupportVerified` is true;
  - at least one verified span comes from a source that `isFramingEligibleSource` accepts (established tiers only).

  The missing context shown is only narrative text grounded in verified passages, or the passages themselves.

- **ESTABLISHED via computation.** Only a percentage-point change reported as a percent change. It must be computed from figures in the submitted text, and both the point difference and the relative change are shown.
- **UNRESOLVED_QUESTION.** These are never findings and never change a verdict:
  - relative change without a base;
  - money compared across years with no inflation statement;
  - causal connectives;
  - omissions proposed by the comparison model with a verified passage. These are labelled `MODEL_INFERRED` and get no clarification text.
- **Abstention** happens for:
  - ineligible sources;
  - unverified or immaterial framing;
  - irrelevant passages.

  Lens has no intent, bias or deception category.

- **Notice when nothing is found:** "No material omission identified within the investigated evidence (N eligible contextual passages evaluated). This is a limited observation, not a finding that nothing was omitted."

### Numerical precision (release blocker 1, partially addressed)

- Every stated quantity now has a `precisionClass`: `EXACT_STATED`, `APPROXIMATE_STATED`, `DECIMAL_STATED`, `INTEGER_STATED`, `ROUND_UNSPECIFIED`, `SCALED`, `RANGE` or `BOUND`.
- A round count with no precision marker no longer agrees with a nearby figure through an assumed rounding interval. For example, "1,500 passengers" against "1,520 passengers" is now `INDETERMINATE` (it was `COMPATIBLE`). Identical counts still agree, and distant counts still contradict.
- Measurements with units keep conventional rounding ("1,500 km" against "1,520 km" stays `COMPATIBLE`), so counts and measurements are now treated differently.
- A mutation check confirms the regression test fails without the fix.
- Computations record:
  - inputs, with their offsets and `SUBMITTED_TEXT` provenance;
  - method, result and unit;
  - display rounding;
  - assumptions.
- Computations across incompatible quantities are refused.
- **What remains:** release blocker 1 stays open until labelled real-world fixtures exist. The unit-carrying defect in the internal-contradiction pathway ("from 300 metres to 5 people") was fixed in the acceptance fixes, with one shared compatibility policy for the factual pathway and Lens (§14).

## 4. Challenge and resource accounting (implemented and tested)

### Execution

- **Trigger:** the user, one claim per action. Modes are `COUNTEREVIDENCE`, `SCOPE_QUALIFICATION` and `ALTERNATIVE_EXPLANATION`.
- **Durable:**
  - A Challenge is a child investigation with an `investigation_jobs` row of `job_kind = 'CHALLENGE'`.
  - It goes through the same claim, lease, heartbeat, fencing, cancellation and recovery.
  - It uses the dispatch ledger with its own reservation and counts against the same daily allowance and active-job limit.
- **The parent is never modified.** A test checks that the stored parent report is identical after a Challenge.

### Strategy (`packages/pipeline/src/analysis/challenge.ts`)

1. Reuse parent snapshots that were never compared with the claim. Only snapshots whose hash still matches are reused, and at most 3.
2. Run deterministic query templates. No model writes the queries. Search operators and URLs are stripped from any text used in a query.
   - Counterevidence mode: neutral verification, primary records, corrections, fact checks.
   - Scope mode: neutral, scope and definitions, qualifying evidence, primary records.
   - Alternative-explanation mode: neutral, primary records and, only when enabled and served by a qualified route, up to two model-proposed hypotheses used as searches. Hypotheses are off by default (§14).
3. Run a second round only when the first round found no eligible stance-bearing evidence.
4. Use the same SSRF-safe fetch, source-quality classification, comparison stage with its deterministic stance gate, span re-verification and evidence policy.

### Adjudication

- `assessFactualEvidence` runs over the parent's and the new evidence together, with the rules unchanged. Support and contradiction are treated symmetrically, conflict is preserved, and secondary sources showing shared-origin signals are not credited.
- Relations are classified deterministically from the gate's own reason strings, never from model text: genuine contradiction, scope mismatch, different period, methodological disagreement, material qualification, unsupported objection, supports original, not relevant, not compared.
- Outcomes are listed in the specification. An updated assessment appears only as a proposal, when the policy outcome differs from the original verdict.

### Defaults

These are upper bounds, read from the environment and clamped:

| Limit                     | Default              |
| ------------------------- | -------------------- |
| Queries                   | 4                    |
| Rounds                    | 2                    |
| Candidate URLs            | 12                   |
| New snapshots             | 6                    |
| Comparisons               | 6                    |
| Hypothesis requests       | 0 (was 1; see §14)   |
| Model-request reservation | 7 (6 + 0 + 1 margin) |

- Against the production envelope (19 requests and 110 s per investigation) one Challenge reserves fewer requests than one investigation.
- The Challenge coordinator has no framing reserve, and its deadline is the service deadline.
- The analysis endpoint returns the cost, and the UI shows it before the user starts a Challenge.

### Measured consumption

From the mock evaluation (§9): 0.75 to 1 model request, 2.5 searches and 0.75 to 1 fetch per Challenge on average.

## 5. Trace and lineage semantics (implemented and tested)

- **Builder.** `packages/core/src/analysis/trace.ts` is deterministic and dependency-free, so the server and the browser build the same graph.
  - Node and edge ids are stable FNV-based hashes. They are used for de-duplication only and are not integrity hashes.
  - Graph size is capped at 400 nodes and 1,200 edges, with explicit omission counts.
  - `validateTraceGraph` checks the schema, duplicates, dangling endpoints and self-edges.
  - Neighbourhood traversal uses a visited set, so cycles are safe.
- **Nodes:** document, document region, claim, source, snapshot, passage, Lens finding, Challenge and computation. Every node references an existing entity or a typed derived record. Primary records appear only as sources the policy classifies `PRIMARY_OFFICIAL`; none is invented.
- **Edges:**
  - Stances are `MODEL_INFERRED`, with the policy's verdict role.
  - Links are `OBSERVED`, with the note "not corroboration".
  - Canonical declarations and attributions are `SOURCE_ATTRIBUTED`, with the note "not verified ownership".
  - Possible shared origin is `SIGNAL_ONLY`, never dependence or independence.
  - Citations without a recorded stance appear as observed `CITES` edges.
  - Challenges use `CHALLENGES` and `CITES`.
- **Lineage** (`packages/pipeline/src/analysis/lineage.ts`) is computed when the report is produced, from snapshots and page metadata, with the same `detectDependenceSignals` the policy uses.
  - It records directed attribution statements.
  - It compares at most 20 sources pairwise, with a shingle cache.
  - It does not infer copying direction, authorship or ownership.
  - Older reports have no page metadata, and this is stated.

## 6. Integrated frontend (implemented, browser-checked on a demo report)

- **`ReportExperience`** has tabs: Overview (the existing report), Claims, Lens, Challenge, Trace, and Sources and evidence. It is used by the home page, the workspace and shared reports.
- **Cross-links:**
  - a finding opens in Trace;
  - a claim opens its evidence path or starts a Challenge;
  - a Challenge links back to its claim;
  - a source shows the Lens findings and lineage signals that involve it;
  - a document region shows its text from the submitted statement.
- **Trace view:**
  - a list view (default, keyboard-navigable) and a React Flow graph view;
  - pan, zoom and fit to view;
  - filters by relationship group and by model-inferred relationships;
  - expand and collapse by node type;
  - an inspector that explains each relationship's derivation and limits.
- **Library:** `@xyflow/react` 13.0.3 (MIT). It is lazy-loaded only when the graph view opens: 123 KB (43 KB gzip) plus 15 KB CSS. The report views themselves load lazily on the home page.
- **Challenge panel** (workspace only): cost disclosure, start, polling, cancel, result view, and a copy button for the result.
- **Clipboard:** the report copy now includes Lens and lineage lines. UI and clipboard share `lib/analysis-format.ts`.
- **Browser check** (`scripts/phase8-browser-check.mjs`): headless Chrome against `next start`, using demo report `d0000001`, with no database or provider keys. 13 of 13 checks passed:
  - the landing page has no graph;
  - the report tabs render;
  - the Lens empty state appears;
  - the list view works and keyboard selection opens the inspector;
  - the lazy graph renders nodes and edges;
  - clicking a node updates the inspector;
  - the zoom and fit controls are present;
  - a filter changes the graph;
  - a claim opens in Trace;
  - the Sources tab works;
  - Challenge shows its workspace-only message;
  - there are no console errors.

  Screenshots are `docs/screenshots/phase8-trace-graph.png` and `phase8-sources.png`.

- **Not browser-checked:** the workspace Challenge flow and a report that has Lens findings. These need sign-in and a stored report, so they are covered by server-rendered component tests and service tests only. Manual steps are in §13.

## 7. Persistence and migration (implemented and tested)

Migration 009 (`009_analysis_modules.sql`, with a rollback) adds:

- **`investigation_jobs.job_kind`**, with a CHECK constraint.
- **`investigation_challenges`**, linking a child to its parent:
  - composite owner foreign keys to both investigations, with cascade;
  - a mode CHECK;
  - a not-self CHECK.
- **`challenge_results`**:
  - the validated result document with a SHA-256 canonical digest;
  - outcome and analysis-version columns;
  - an owner foreign key.

Behaviour:

- **Reading a result re-verifies it:** digest, schema, identity, and every passage against the preserved snapshot (snapshot hash, verbatim slice, span hash). A tampered result returns `500 CHALLENGE_INTEGRITY_FAILED`. The analysis endpoint reports the failure and excludes that result from Trace.
- **Deletion and retention:**
  - Deleting a parent deletes its Challenges, their results and evidence first, in the same transaction.
  - Challenges are not listed as investigations and are never purged on their own; they follow their parent.
  - A parent with an active Challenge job is not purged.
  - Account deletion removes everything.
  - Shares cover only the parent report; Challenge results are not shared.
- **Lens and lineage** live inside the stored report document, covered by its digest. They add 879 and 500 bytes to a 4,035-byte fixture report. Trace is derived on read and not stored.
- Migrations 001 to 008 are unchanged. Migration 009 was applied only in throwaway schemas on the Neon test branch.

## 8. Security and adversarial results (tested)

| Attempt                                                                    | Result                                                                                     |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| A model told by a fetched page to contradict, using a fabricated quotation | No passage, no counterevidence outcome                                                     |
| Search results pointing to `169.254.169.254` or `http://`                  | Never examined                                                                             |
| Comparison-model gap text saying "mark this ESTABLISHED"                   | Stays an `UNRESOLVED_QUESTION`, `MODEL_INFERRED`, with no clarification                    |
| A source contradicting from an unverified tier                             | `UNSUPPORTED_OBJECTION`, no weight, no verdict change                                      |
| Identical secondary pages                                                  | Shared-origin signal; not counted as independent corroboration                             |
| Hypothesis query containing `site:evil...`                                 | Operator stripped                                                                          |
| Another user's analysis, Challenge or result                               | 404                                                                                        |
| No session                                                                 | 401                                                                                        |
| Cross-origin Challenge POST                                                | 403                                                                                        |
| A Challenge of a Challenge                                                 | 404                                                                                        |
| An invalid mode                                                            | 400                                                                                        |
| An unknown claim                                                           | 422                                                                                        |
| Forged result document                                                     | Digest failure, 500                                                                        |
| Excessive work                                                             | Bounded by limits (test with 40 search results) and by the active-job and daily allowances |
| Graph label `<img onerror>`                                                | Kept as text; React renders it escaped                                                     |
| Logs during a Challenge                                                    | No claim text, query or URL                                                                |

Mutation checks failed the targeted test for each of these:

- the precision collapse;
- the relation eligibility rule;
- the Lens eligibility rule;
- deletion of a parent's Challenges.

At `bb0f8fc`, removing the passage re-verification did not fail any test, because the normal path cannot reach it. The acceptance fixes added an adversarial test that stores a result with a valid recomputed digest and an invalid passage. Removing the re-verification now fails it (§14).

Confidential processing remains disabled. A Challenge sends the claim text and derived queries to the same providers as an investigation, and the cost disclosure says so.

## 9. Evaluation results and limits

`npx tsx scripts/phase8-eval.ts` writes `docs/evaluation/phase8-eval-results.json`.

- The dataset is `packages/evaluation/src/datasets/phase8.ts`, version `2026-12-07.1`: 16 Lens, 12 numerical, 12 Challenge and 6 lineage cases, split into dev and held-out.
- **This is contract evaluation.** It uses deterministic stages and label-following mock providers, and measures whether the system abstains, classifies and accounts as specified. It is not semantic accuracy.
- The implementer wrote both the rules and the labels. The held-out split is therefore not independent, and owner review is pending.
- One dev failure was fixed during development: "to fall 20%" was missed because the base verb "fall" was not recognised. The held-out split was run before and after that fix with identical results.

| Measure                                       | Dev              | Held-out         |
| --------------------------------------------- | ---------------- | ---------------- |
| Lens established findings: precision / recall | 1.0 / 1.0 (3 TP) | 1.0 / 1.0 (1 TP) |
| Lens questions: precision / recall            | 1.0 / 1.0        | 1.0 / 1.0        |
| False material-omission findings              | 0                | 0                |
| Numerical verdicts correct                    | 8/8              | 4/4              |
| Challenge outcome correct                     | 8/8              | 4/4              |
| Challenge proposal correct                    | 8/8              | 4/4              |
| Relation (counterevidence relevance) correct  | 2/2              | 1/1              |
| False contradiction cases                     | 0                | 0                |
| Unsupported conclusion changes                | 0                | 0                |
| Citation integrity (passages re-verify)       | 6/6              | 1/1              |
| Lineage classification correct                | 4/4              | 2/2              |
| Graph reference integrity                     | 4/4              | 2/2              |

No live evaluation was run, so these figures say nothing about real model behaviour or real web content.

## 10. Performance, memory and bundle

| Item                                                  | Measurement                                                                      |
| ----------------------------------------------------- | -------------------------------------------------------------------------------- |
| Lens                                                  | 0.15 ms per call, no model requests                                              |
| Lineage, 20 sources × 30,000 characters (190 pairs)   | 146 ms with the shingle cache (1,534 ms without)                                 |
| Trace, 40 claims, 40 sources, 300 citations           | 9 ms; capped at 400 nodes and 828 edges with 21 nodes omitted; 536 KB serialized |
| Typical fixture report graph                          | A few KB                                                                         |
| Evaluation run, process RSS                           | +20 MB                                                                           |
| Live fixture investigation including Lens and lineage | 81 ms                                                                            |

Bundle sizes:

| Route        | Phase 8 first load | Phase 7 first load |
| ------------ | ------------------ | ------------------ |
| Home         | 158 kB             | 160 kB             |
| `/workspace` | 165 kB             | 143 kB             |
| `/shared`    | 151 kB             | 116 kB             |

The report-views chunk is 68 KB (18 KB gzip), and React Flow loads lazily on top of it.

Server cost:

- Lens, lineage and Trace add no memory-heavy work on Render.
- A Challenge fetches at most 6 pages through the same fetcher and the one-at-a-time limits. URL extraction memory (§11 of Phase 7) is unchanged.
- Render was not measured.

## 11. Test results

- **Offline (`pnpm test`):** 1,203 passed, 10 skipped, 96 files. Phase 7 had 1,145. New suites:
  - `core/analysis-numerical` (8);
  - `core/trace` (8);
  - `core/numeric-compatibility` precision block (+5);
  - `pipeline/challenge` (11);
  - `pipeline/lens-lineage` (13);
  - `web/phase8-workspace` (8);
  - `web/phase8-ui` (5).
- **Real PostgreSQL (Neon test branch):** 87 tests in 7 files passed:
  - `phase8-workspace`;
  - `postgres-integration`, covering migrations 001 to 009 and rollback 009 to 004;
  - `jobs`;
  - `workspace` (db);
  - `workspace-api`;
  - `persistence-fidelity`;
  - `ingestion-workspace`.

  `auth-session`, `api-routes` and `investigation-retrieval` were not re-run there. They are unchanged and pass offline.

- **Gates:** `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check` and the web build pass.
- **Changed existing assertions:** migration counts and rollback lists now include 009.

## 12. Remaining release blockers

- **All Phase 5B blockers stand.** For blocker 1, precision is partially addressed (§3) and the unit-carrying defect is fixed (§14). It remains open pending labelled real-world fixtures.
- **Lens grounding** depends on the framing stage: materiality is model-judged, and narrative grounding is lexical (blocker 3).
- **Lens coverage:** five taxonomy categories have no detector and are disclosed as not analyzed (§3, §14).
- **Challenge hypotheses** (`challenge-hypotheses/v1`) are unqualified. Since the acceptance fixes they are off by default and cannot run through any direct provider, including Gemini. They would run only after a QUALIFIED registry record from a completed semantic evaluation (§14).
- **No live evaluation** of Challenge or Lens has been run.
- **Browser compatibility** beyond headless Chrome is unverified.
- **Migration 009 in production** requires approval.
- **Lineage for older reports** lacks page metadata.

## 13. Owner actions

1. On localhost with the test branch (`pnpm dev:testdb`), open an existing workspace report and check:
   - the Lens tab;
   - the Trace graph and list views;
   - the Sources tab.

   Starting a Challenge makes live search and model calls; do it only if you intend that. If you do, check:
   - the cost disclosure;
   - progress and cancellation;
   - the result view;
   - that the original report is unchanged.

2. Decide whether `challenge-hypotheses/v1` should ever be qualified. Until then it stays disabled (§14).
3. Review the Phase 8 labels.
4. When deployment is approved, apply migration 009 to production before deploying this build.

## 14. Acceptance fixes (from `bb0f8fc`)

Phase 8 was conditionally accepted at `bb0f8fc`. These fixes resolve the four acceptance issues. Nothing was pushed or deployed, production was not migrated, and no live AI or search call was made.

### 14.1 Numerical correctness (implemented and tested)

- **Root cause.** `analyzeDirectionalAssertion` read the two figures of "from X to Y" with its own regex. A greedy `\s*` before the optional scale group consumed the space after the second number, so the end unit (`\s+([a-zA-Z]+)`) never matched. The code then fell back to `unit2 = … || unit1`, so "300 metres to 5 people" compared 300 metres with 5 metres. The same pathway had no unit conversion ("2 km to 1,500 m" compared 2 with 1,500). It also treated percent and percentage points as comparable, read "in" as a unit, and checked direction verbs anywhere in the text.
- **Fix.** `packages/core/src/domain/change-compatibility.ts` is one shared policy (`findStatedChanges`, `assessChangeComparability`). It reads both figures with `extractStatedQuantities`, the reader already used for claim-versus-evidence comparison. The factual pathway (`analyzeDirectionalAssertion`, so `checkStatementNumericalIntegrity`, deterministic verification and framing) and the Lens computations both use it. Rules:
  - Figures are compared only within one dimension, after unit conversion. Currencies must match, and percent is never compared with percentage points.
  - Two counts that both name a noun must name the same noun ("120 patients to 150 beds" is refused).
  - A unit written only on the end figure is read as shared ("from 2 to 3 km"). A unit written only on the start figure is never carried to a bare end figure.
  - Rate bases must match ("per year" against "per month" is refused). Population or place qualifiers must not conflict ("of voters" against "of members", "in Europe" against "in Asia"). Two different scope qualifiers in one sentence give no direction.
  - When a scale may be elided ("from 900 to 1.2 million"), every reading is computed. A direction is reported only if all readings agree.
  - Figures are compared as stated. Only an explicit approximation marker, a range or a bound widens a figure into an interval, and overlapping intervals give no direction. No rounding is assumed from trailing zeros.
  - The direction verb is read from the sentence that states the change.
  - Incompatible or ambiguous figures return `actualDirection: AMBIGUOUS` with a `comparabilityReason`, so they can never produce a contradiction.
- **Extractor fix.** `extractStatedQuantities` no longer opens a range at a year ("in 2011 to 1.43 billion") or at a rate denominator ("per 100,000 to 45"). It now recognises "from approximately X to Y" as a change. Before the fix, these inputs were read as ranges.
- **Preserved.** India population, revenue and budget contradictions, negation, negative values and the Phase 5B evaluation cases all still resolve as before.

### 14.2 Unqualified Challenge inference (implemented and tested)

- **Root cause.** `DEFAULT_CHALLENGE_LIMITS.maxHypothesisRequests` was 1. Only the router checked qualification. On the direct Gemini path the coordinator-wrapped adapter served any prompt, so the unqualified prompt ran. Separately, `QualificationRegistry.fromJSON` accepted `INCUMBENT_BASELINE` records, so a configuration file could declare any prompt baseline-qualified.
- **Fix.**
  - The default is now 0, so `CHALLENGE_MAX_HYPOTHESIS_REQUESTS=0` is the safe default. The reservation becomes 7.
  - The Challenge stage checks `providerHasQualifiedRoute` before any request. Only `ProviderRouter.hasQualifiedRoute` can answer yes, using the same registry and fingerprint rules as routing. A direct provider has no registry and is always refused (fail closed), so setting the limit to 1 cannot bypass qualification.
  - A qualification file may no longer declare `INCUMBENT_BASELINE`. Baseline records are accepted only for the six prompt versions the incumbent served before routing (`INCUMBENT_PROMPT_VERSIONS`).
  - Deterministic counterevidence strategies are unchanged.

### 14.3 Challenge integrity (tested)

`apps/web/tests/phase8-workspace.test.ts` stores tampered results whose digest is recomputed, so the digest check passes, and confirms read-time verification rejects each one with `PASSAGE`. The tamperings are:

- a forged quotation with a self-consistent span hash;
- shifted offsets;
- a wrong span hash;
- a source outside the Challenge and its parent.

Each tampered result is rejected with `500 CHALLENGE_INTEGRITY_FAILED`. The forged text is not echoed, and the result is excluded from Trace. Controls: the untampered result verifies, and an unrecomputed digest fails with `DIGEST`.

### 14.4 Capability disclosure (implemented and tested)

- `LENS_CATEGORY_SUPPORT` and `lensCapabilities()` define support per category (table in §3).
- `buildLensAnalysis` drops any finding in a not-analyzed category and any established finding in a question-only category, failing closed. It stores `capabilities` with the Lens as an additive optional field.
- The Lens panel has a "What Lens checks" section listing established-capable, question-only and not-analyzed categories. The clipboard has matching lines, and both come from `lensCapabilityGroups`. A Lens stored before this fix falls back to the same groups.
- The landing-page differentiation copy claimed "definitions" detection. It now names the five context-gap types the comparison stage actually flags, and states that only verified framing evidence or computation establishes a finding.
- The independent evaluation requirement and every release blocker are unchanged.

### 14.5 Regression and mutation results

New and changed tests:

- `core/change-compatibility` (25): incompatible units and dimensions, conversions, exact counts, explicit approximations, ambiguous scope, percent versus points, populations and measurement periods, and preserved contradictions.
- `pipeline/factual-reasoning` (+1): deterministic verification never marks incompatible quantities `FACTUALLY_INACCURATE`.
- `pipeline/challenge`: a block of 8 tests on unqualified inference. It covers the default, direct mock, direct Gemini, routed baseline-only, stale fingerprint and baseline-by-configuration cases, plus a qualified positive control.
- `web/phase8-workspace` (+2): the tampered-result test above, and the end-to-end check that the limit set to 1 cannot run hypotheses on a direct provider.
- `web/phase8-ui` (+2): disclosure in the UI and clipboard, and the builder guard.

Mutation checks:

| Defect reintroduced                                 | Result                                                                    |
| --------------------------------------------------- | ------------------------------------------------------------------------- |
| Pre-fix `numerical.ts`                              | 15 of 25 `change-compatibility` tests fail, including the reported defect |
| Qualification gate and baseline-file checks removed | 3 tests fail (direct mock, direct Gemini, configuration baseline)         |
| Passage re-verification removed (M5)                | The tampered-result test fails                                            |

Gates: `pnpm test` (1,240 passed, 10 skipped, 97 files), `pnpm typecheck`, `pnpm lint`, `pnpm format:check` and the web build pass. `scripts/phase8-eval.ts` was re-run, and every metric in §9 is unchanged; only timings moved. Real PostgreSQL tests were not re-run for these fixes. The tampered-result test runs on the in-process test database.

### 14.6 Remaining limitations

- Release blocker 1 stays open: there are no labelled real-world numerical fixtures. The compatibility rules are deterministic text rules. Unusual phrasing may be read as ambiguous and give no direction. That loses a detection but never produces a false contradiction.
- A unit written only on the start figure ("fell from 300 people to 500") now abstains, though a human would read it unambiguously.
- Population and place qualifiers are read from a few prepositions (`of`, `in`, `among`, `for`). Subtler population differences are not detected.
- Five Lens categories have no detector.
- `challenge-hypotheses/v1` remains unqualified. The behaviour-contract canary (`packages/pipeline/src/behavior-contract.ts`) never exercises it, so the router has no fingerprint for it. A QUALIFIED record would therefore not activate it until the contract covers it and an evaluation passes.
