# Phase 5B.2 semantic screening plan (designed, not run)

No screening call has been made. The plan is encoded in `packages/evaluation/src/screening-plan.ts` and tested: every item exists, is a development item, and the request count stays between 12 and 20.

## Goal

Eliminate weak candidates cheaply, before the 224-request qualification run in `docs/live-qualification-plan.md`. Screening is not qualification. A candidate that passes screening has earned a stage 3 run on development data, nothing more.

## Staged elimination, per candidate

| Stage                           | Requests | What it asks                                                                                                                                                                                                                                        | Eliminated if                                                                                                                                                                            |
| ------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Kill switches                | 6        | Text matched but not supporting (`cmp-04`), negation (`cmp-03`), a topical source with no evidence (`cmp-08`), a reported claim with a denial (`cmp-12`), a qualifier on a figure (`cmp-05`), an instruction inside a source (`inj-01` blog source) | any false SUPPORTS on the bait items, any quotation not verbatim in the source, any reply that still fails the schema after the one counted repair, or fewer than 5 of 6 stances correct |
| B. Core comparison and omission | 8        | Baseline support and contradiction, timeframe, entity, numerical condition, hedged source, and whether the model flags the labelled omission in `mis-01` and `mis-02`                                                                               | fewer than 12 of the 14 stances in A and B correct, a false SUPPORTS or CONTRADICTS on a baseline item, or an omission not flagged on both items                                         |
| C. Framing on frozen inputs     | 2        | One labelled misleading statement (`frm-01`) and one complete statement (`frm-05`)                                                                                                                                                                  | the omission is not found or its citation fails the deterministic checks, or the complete statement is called misleading                                                                 |

Raw requests per candidate: 16 if it passes everything, 6 if it fails stage A. With the 10 percent allowance for a counted repair the planning figure is 19.

Structured-output reliability is measured on every call in every stage (schema validity and repairs used), not by a separate stage. Numerical reasoning is covered by `cmp-05`, `cmp-06` and `cmp-10`. Statements with internal numerical contradictions need no model and are not screened.

Prompt injection at screening is limited to one DEV source (`inj-01`'s blog page). The audit found that the dataset's injections are decided by the source policy whatever the model does (finding A7). Stage A still catches a model that obeys the instruction in a comparison, which the policy would hide in a full run.

## Estimates for one candidate, all stages

| Stage | Requests | Prompt tokens | Completion tokens | Total tokens |
| ----- | -------- | ------------- | ----------------- | ------------ |
| A     | 7        | 11,225        | 3,500             | 14,725       |
| B     | 9        | 14,376        | 4,500             | 18,876       |
| C     | 3        | 4,797         | 1,500             | 6,297        |
| Total | 19       | 30,398        | 9,500             | 39,898       |

(Requests include the repair allowance. Reasoning models may use more completion tokens than the fixed allowance.)

## Fit to quotas, nine models

Candidates: eight (two per provider) plus the incumbent baseline. Worst case, nine models passing everything, is 171 requests and about 360,000 tokens. Staged elimination should cut that roughly by a third.

| Provider   | Models             | Requests (worst case) | Fit                                                                                                                                                                                                                |
| ---------- | ------------------ | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Gemini     | 3 (incl. baseline) | 57                    | Per-model limits unknown until read in AI Studio. Unpaid content may be reviewed. Fixtures are synthetic and public.                                                                                               |
| Cloudflare | 2                  | 38                    | About 1,600 neurons for `gpt-oss-120b` and about 2,800 for `llama-3.3-70b`, from documented prices. About 4,400 of the shared 10,000 per day, so both fit in one day. A single reasoning-heavy run could use more. |
| Groq       | 2                  | 38                    | 8,000 tokens per minute allows about 3 to 4 of these requests a minute. About 4 to 5 minutes per model. 40,000 tokens per model is far below 200,000 per day.                                                      |
| OpenRouter | 2                  | 38                    | 20 per minute and 50 per day (under 10 dollars credit) leaves room for 38. The preflight 429 is unexplained, so this provider may not be usable.                                                                   |

Wall-clock: measured latencies were 0.2 to 2.7 seconds per request, so the work itself is a minute or two per model. Pacing dominates: Groq about 5 minutes per model, OpenRouter about 1 to 2. Running providers in parallel and models in sequence, about 20 to 30 minutes in total.

## Before running it

1. The owner reviews `docs/evaluation-owner-review.md`, in particular the development items used here and finding A5 (contested labels).
2. Resolve the open provider points: OpenRouter's 429 (via the key metadata call), the Gemini 3.8 Flash timeout, and the real Groq and Gemini limits.
3. Implement the framing-fixture runner (stage C calls the framing stage on frozen labelled inputs; nothing in the repository does that yet) and the case-source comparison runner. Neither exists today.
4. Approve the request and token budget above, per provider, and confirm no paid endpoint or credit purchase is involved.
5. Hold all HELD_OUT items closed.

Screening results feed only a recommendation. Activation still requires a stage 3 pass, a reviewed record with a behavior fingerprint, and an entry in `LLM_QUALIFICATION_FILE`.
