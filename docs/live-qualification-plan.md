# Proposed live qualification plan (needs approval, not run)

Nothing in this plan has been run. No model or search call was made in Phase 5B. Run it only after explicit approval of the request, token and quota figures below. Kiro development credits are separate from runtime quotas and are not used here.

## What a run is

For one model, one task and one prompt version, `scripts/qualify.ts` runs four stages against frozen fixtures (`packages/evaluation`, dataset `2026-12-06.1`, labels `DRAFT_PENDING_OWNER_REVIEW`). Search and page bodies come from the fixtures, so only the model is called. A pass produces a proposed record. It activates nothing.

| Stage    | What it checks                                                     | Requests (estimate) |
| -------- | ------------------------------------------------------------------ | ------------------- |
| 1        | JSON structured-output smoke, 5 calls                              | 6                   |
| 2        | Semantic screening on 6 DEV comparison fixtures                    | 7                   |
| 3        | 14 DEV comparison fixtures, 24 DEV end-to-end and 6 framing cases  | 211                 |
| 4        | Latency and quota behaviour, taken from the stage 3 calls          | 0 extra             |
| Total    | DEV only                                                           | about 224           |
| Held-out | 2 comparison fixtures, 12 end-to-end and 2 framing cases, run once | about 93            |
| Total    | with held-out                                                      | about 317           |

Estimates include a 10 percent allowance for schema-repair attempts and use fixture sizes with fixed overheads. They are planning figures, not measurements.

| Scope                    | Requests | Prompt tokens | Completion tokens | Total tokens |
| ------------------------ | -------- | ------------- | ----------------- | ------------ |
| One model, DEV           | 224      | 219,662       | 87,359            | 307,021      |
| One model, with held-out | 317      | 305,356       | 122,761           | 428,117      |

With `PASSAGE_MODE=bounded` the end-to-end prompt estimate falls from 182,988 to 171,038 tokens, because only a few fixtures have sources longer than the bound. Bounded mode is a separate prompt version and is qualified separately.

The incumbent Gemini baseline must be run on the same sets to calibrate the thresholds, which doubles the Gemini requests for the first candidate.

## Quota fit per candidate

These figures use documentation read in December 2026 and must be re-verified first.

- **Cloudflare Workers AI (10,000 neurons per day, shared by all models).** At earlier pricing, `gpt-oss-120b` is about 31,818 neurons per million input tokens and 68,182 per million output tokens. One DEV run is about 6,990 neurons for input plus 5,960 for output, so about 12,950 neurons. That is more than one day. Plan two days, or split the stages. `llama-3.3-70b` would need about 23,700 neurons. `gemma-4-26b-a4b-it` would need about 4,400. Only one model can be tried per day without exceeding the account allocation.
- **Groq.** Free-plan limits for `openai/gpt-oss-120b` were contradictory in the documentation (30 requests per minute, 8,000 tokens per minute and 200,000 tokens per day were read on one page). If those hold, a DEV run of 307,000 tokens needs two days, and the per-minute token limit allows roughly five comparison requests per minute, so a stage 3 run takes over an hour. Confirm the real limits in the console before approving.
- **OpenRouter free models.** 20 requests per minute and 50 per day without purchased credit. A DEV run of 224 requests needs five days. A faster run needs credit, which is out of scope without approval.
- **Gemini fallback models.** Limits are per model and visible only in AI Studio. Read them there first. Unpaid Gemini content may be reviewed by humans. The fixtures are synthetic and public, so this is acceptable for qualification, but it is not a route for confidential content.

## Order and stopping rules

1. Run stage 1 and 2 for each candidate. Stop at the first failed stage. A failure costs at most 13 requests.
2. Run stage 3 on DEV only. Do not open the held-out cases until DEV passes.
3. Run held-out once per candidate and prompt version. If it fails, do not tune against it. Changing a prompt creates a new version and a new dataset review.
4. Record stage results with the proposal. Add a record to the registry file only after review.

## Approval checklist

- Dataset labels reviewed by the owner.
- Thresholds calibrated against the incumbent baseline.
- Provider limits re-read for the accounts that will be used.
- Request and token budget per provider and per day approved.
- Confirmation that no paid endpoint or credit purchase is involved.

Live runs need `--mode live`, `EVAL_ALLOW_LIVE=1` and `--confirm-requests N` with `N` at least the printed estimate. The live path is not implemented in this phase, so the commands refuse and exit with code 2.
