# Outstanding release blockers

Recorded at the start of Phase 6 (December 6, 2026), carried over from the Phase 5B final round (`5c925e5`). None of these is resolved by Phase 6. Persistence, authentication and durable jobs do not change evidence quality, and a persisted report carries the same limitations as a live one.

Each item blocks a claim of production-grade factual accuracy. None of them blocks the Phase 6 engineering work.

## 1. Numerical precision inference

Numerical precision must not be inferred solely from trailing zeros. Exact integer counts must remain distinguishable from approximate measurements.

The numeric compatibility gate (`packages/pipeline/src/numeric-compatibility.ts`) still uses surface form, including trailing zeros, as one precision signal. For example, "1,500 passengers" (possibly exact) and "1,500 km" (possibly rounded) can receive the same tolerance. The fix needs an explicit precision model that separates:

- an exact count: an integer the source presents as a tally;
- a rounded or approximate value: marked by words such as "about" or "roughly", or by measurement units;
- a range.

The fix also needs labelled fixtures for each case.

## 2. Provisional qualification of the Qwen comparison model

The comparison qualification criteria (v2) were adopted after the v1 results had been observed. The Groq Qwen record for `comparison/v1+bounded` therefore remains provisional pending independent held-out validation. That means a labelled set that was not used to design the criteria, scored once, without re-tuning.

Until then, a report served through the Qwen fallback carries provisional semantic qualification. The per-call provenance (`modelProvenance.providersUsed`) shows when that happened.

## 3. Lexical framing grounding

Narrative grounding (`narrative-grounding.ts`) checks that each narrative segment is anchored to verified spans through lexical overlap and number matching. A lexical anchor does not establish that the segment's meaning follows from the span. Paraphrase, negation and scope changes can pass. Framing findings remain bounded by the existing established-source eligibility rule, but the narrative text is not semantically verified.

## 4. Pattern-based injection defenses

The untrusted-content defenses have three parts:

- fencing with `fenceUntrusted` and `sanitizeInlineUntrusted`;
- the evidence-consistency injection scan;
- adversarial fixtures.

All three are pattern-based. They reduce risk and do not eliminate it. Paraphrased, encoded or novel instructions can evade the patterns.

The controls that actually bound damage are unchanged and deterministic:

- verbatim span verification;
- schema validation;
- stance gating;
- tier eligibility;
- model output never choosing URLs, tiers, offsets or hashes.

## 5. Degraded comparison fallback throughput

When the primary comparison provider is rate limited, the fallback chain runs with smaller token-per-minute allowances (Groq) and bounded passages. Investigations that fall back complete fewer comparisons within the 105 s pipeline window. They report this through `evidenceCoverage.isComplete = false` and technical notices rather than through a factual verdict. Throughput under fallback has not been measured against a labelled load profile.

## 6. Labels pending owner review

The evaluation labels in `docs/evaluation-owner-review-v2.md` have not been reviewed by the owner. Every metric computed from them (screening, qualification and end-to-end acceptance) is provisional until that review is complete.

## What Phase 6 does not change

- A persisted report is a faithful copy of what the pipeline produced. Persistence does not re-verify semantics and does not upgrade a provisional result.
- Private storage is access control, not confidential AI processing. Confidential routing remains disabled. A private investigation still sends its text and derived search queries to the same providers as a public demo run. See `docs/security.md`.

## 7. Phase 7 ingestion: browser verification and real-world extraction quality

- The PDF and OCR paths run in the browser and have been verified only through their Node equivalents and a successful production build. They must be exercised once in a real browser before release.
- Extraction was evaluated on 21 synthetic fixtures only. There is no labelled set of real scans, photos or complex layouts, so real-world error rates are unknown. A confidently misread word (high OCR confidence, wrong text) is not caught by the low-confidence policy.
- One URL extraction peaks about 180 MB above the process baseline. It is limited to one at a time per process, but has not been measured on the Render instance next to a running investigation.

## What Phase 7 does not change

- The Phase 5B blockers above are unchanged. Ingestion adds input formats; it does not change evidence policy, qualification or framing.
- A document is the subject of an investigation, never evidence for its own claims.
- PDF and image content is what the user's browser reported. The server verifies the document's internal consistency, not its origin.

## 8. Phase 8 status and new items

- **Blocker 1 (numerical precision) is partially addressed.**
  - Quantities now carry an explicit precision class (`EXACT_STATED`, `APPROXIMATE_STATED`, `DECIMAL_STATED`, `INTEGER_STATED`, `ROUND_UNSPECIFIED`, `SCALED`, `RANGE` or `BOUND`). A round count with no marker no longer agrees with a nearby figure through assumed rounding, and measurements keep conventional rounding.
  - The unit-carrying defect in the internal-contradiction pathway (`from 300 metres to 5 people`) is fixed. The factual pathway and Lens now share one compatibility policy (`packages/core/src/domain/change-compatibility.ts`), and incompatible or ambiguous quantities never produce a contradiction.
  - It stays open because there are no labelled real-world fixtures. Semantic accuracy on real text is unmeasured.
- **Challenge hypotheses prompt.** `challenge-hypotheses/v1` has no qualification record. It is off by default (`CHALLENGE_MAX_HYPOTHESIS_REQUESTS=0`). Even when enabled, it runs only through a router with a QUALIFIED record for the exact model, prompt version and fingerprint. No direct provider, including Gemini, can serve it. A configuration file cannot declare it baseline. Activating it needs a behaviour contract and a passed semantic evaluation.
- **Lens coverage.** Five taxonomy categories have no detector: scope mismatch, selective evidence, unsupported generalization, unrepresentative example and ambiguous definition. They are disclosed as not analyzed in the API, UI and clipboard, and no finding or question is ever produced for them.
- **No live evaluation** of Lens or Challenge. Phase 8 metrics come from label-following mocks.
- **Phase 8 labels** were written by the implementer and are pending owner review.

## What Phase 8 does not change

- Evidence policy, qualification, framing eligibility and the deadline envelope are unchanged.
- A Challenge never modifies a stored report. Lens questions and model-inferred Trace relationships never change a verdict.

## 9. Phase 9 status and new items

- **Compare adjudication prompt.** `compare-adjudication/v1` has no qualification record. It runs only through a router with a QUALIFIED record for the exact model, prompt version and fingerprint. No direct provider, including Gemini, can serve it, and a configuration file cannot declare it baseline. Until it is qualified, paraphrased agreement and contradiction stay `UNRESOLVED` and every affected comparison is reported incomplete. Activation needs a behaviour contract, an approved live semantic evaluation and a qualification record.
- **Phase 9 labels** (`packages/evaluation/src/datasets/phase9.ts`) were written by the implementer and are pending owner review. One fix was informed by a held-out failure, so the held-out split is no longer independent. A fresh held-out set is needed for an unbiased estimate. There is no real-world labelled set.
- **Live browser flow.** The Compare report view was checked in headless Chrome on a harness built from real pipeline output. Sign-in, the live job lifecycle and PDF or image upload into Compare slots were not exercised in a browser.
- **Migration 010** is applied on the Neon test branch only. Production needs owner approval and a backup first.
- **Hyperlink lineage** between documents is not implemented, because ingestion does not retain hyperlinks. This is disclosed in every report.

## What Phase 9 does not change

- Evidence policy, qualification, framing eligibility and the deadline envelope are unchanged. `hasSharedWording` and `findAttributionMention` were exported from `evidence-policy.ts` without behaviour change.
- Agreement between submitted documents is never verification, and a comparison never says which document is correct. External verification is a separate, user-triggered investigation.

## 10. Phase 10 status

- **Migration 011** is applied on the Neon test branch only.
- **Review UI** was not checked in a browser.
- **No evaluation set** exists for triage priority or recommendation quality on real drafts.
- **Suggested wording** is limited to established Lens clarifications. Anything broader needs a new prompt, and that prompt would need qualification.
- **Quota.** With the default limits (5 daily attempts, 2 active jobs), one review of 12 claims uses the full daily allowance. Checks past the limits are reported and left unqueued, never forced.

## 11. Phase 11 status

- Migration 012 is applied on the Neon test branch only.
- The library UI was not checked in a browser.
- Search for comparisons and reviews covers titles and labels only.
- PDF output uses the browser's print to PDF.

## 12. Phase 13 release acceptance

- **Live runs** (production configuration; JWST, Titanic and India): fail-closed and correct. Every run exhausted the 19-request budget. One decisive Titanic citation verified by containment did not semantically state its claim (a comparison-model weakness, related to blocker 3). See `docs/phase-13-acceptance-report.md`.
- **Production database** is at migration 007; 008–012 are pending. Apply them with a backup before deploying the Workspace modules.
- **Recommendation:** CONDITIONAL GO.
