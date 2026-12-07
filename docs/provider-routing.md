# Provider routing (Phase 5B)

This document describes how model and search calls are routed, what is verified about each provider, and what is still unresolved. Nothing here was run against a live provider. Every limit below comes from provider documentation read in December 2026 and must be re-verified before it is relied on.

## What is built

| Part                   | Where                                                                    | Notes                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Quota limiter          | `providers/src/quota-limiter.ts`                                         | RPM window with slots reserved for framing, TPM window, daily count, cooldown, pacing. Atomic grants.     |
| Attempt accounting     | `ProviderBudgetCoordinator.dispatchOnce`                                 | The only place a physical attempt is admitted and counted. No retry loop.                                 |
| Router                 | `providers/src/routing/provider-router.ts`                               | Task chains, qualification gate, failover, one counted schema repair, provenance, exhaustion outcome.     |
| Circuit breaker        | `routing/circuit-breaker.ts`                                             | Per endpoint. One probe after cooldown.                                                                   |
| Qualification registry | `routing/qualification-registry.ts`                                      | Exact match on provider, model, task and prompt version. Only the incumbent Gemini baseline is preloaded. |
| Confidentiality        | `routing/confidentiality.ts`                                             | Unknown policy fails closed. Unpaid Gemini is never eligible. Global switch is off.                       |
| Adapters               | `routing/openai-compatible-provider.ts`, `GeminiLLMProvider`             | Cloudflare Workers AI, Groq and OpenRouter share one client. Gemini fallbacks reuse the Gemini client.    |
| Search failover        | `routing/search-router.ts`                                               | Brave, Tavily and Serper, each at most once per search, within the caller's time.                         |
| Runtime wiring         | `routing/router-runtime.ts`, `apps/web/src/lib/investigation-service.ts` | Built from environment variables. Providers without credentials are disabled.                             |

## One accounting mechanism

Every physical attempt, including a failover or schema-repair attempt, goes through `dispatchOnce`. It takes a concurrency slot, waits for a limiter grant, checks the investigation budget and deadline in one synchronous step, then runs the task once. The router decides what happens after a failure. Adapters make one HTTP request per call and never retry. So the number of attempts the coordinator counts equals the number of requests the providers receive.

## Routing rules

An endpoint receives a request only if all of these hold:

1. It has credentials (`isConfigured()`).
2. It is configured for the task.
3. A qualification record exists for its exact provider, model, task and prompt version. `INCUMBENT_BASELINE` counts. A changed model or prompt version has no record and is therefore inactive.
4. Its context window holds the prompt.
5. For confidential content, its data policy is fully verified (see below).

If nothing remains, the call fails with `NO_QUALIFIED_PROVIDER` or `CONFIDENTIALITY_BLOCKED`. If every eligible endpoint fails, it fails with `PROVIDERS_EXHAUSTED`. These are technical notices. They are never merged into a factual verdict.

Failure handling per endpoint: rate limit applies `Retry-After` to the endpoint limiter and routes elsewhere; rejected credentials and exhausted credit open the breaker for a long cooldown; a local window wait that cannot fit before the deadline fails over; a timeout or server error counts toward the breaker and fails over (a lone endpoint gets one retry); a malformed answer gets one repair attempt that names the failing fields and never echoes values, then the endpoint is left. Cancellation, budget and deadline outcomes end the call and are not blamed on an endpoint.

## Credentials

| Provider              | Variables                                                                     | Without them   |
| --------------------- | ----------------------------------------------------------------------------- | -------------- |
| Gemini                | `GEMINI_API_KEY`, `GEMINI_MODEL`, optional `GEMINI_FALLBACK_MODELS`           | No model route |
| Cloudflare Workers AI | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, optional `CLOUDFLARE_MODELS` | Disabled       |
| Groq                  | `GROQ_API_KEY`, optional `GROQ_MODELS`, `GROQ_RPM`, `GROQ_RPD`, `GROQ_TPM`    | Disabled       |
| OpenRouter            | `OPENROUTER_API_KEY`, `OPENROUTER_MODELS` (ids must end in `:free`)           | Disabled       |
| Brave Search          | `BRAVE_SEARCH_API_KEY`                                                        | Skipped        |
| Tavily                | `TAVILY_API_KEY`                                                              | Skipped        |
| Serper                | `SERPER_API_KEY`                                                              | Skipped        |

Keys come from the environment only. They are never logged, returned or placed in a request body.

## Verified provider facts and unresolved terms

Read from official documentation in December 2026. Treat each as a claim to re-check.

- **Cloudflare Workers AI.** OpenAI-compatible base `https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1`, `POST /chat/completions`, bearer token. The free allocation is 10,000 neurons per day for the whole account, so extra models add no capacity. JSON mode is guaranteed only for listed models and the documentation does not promise schema conformance. Text generation is rate limited at 300 requests per minute. Zero data retention and no training on customer content are stated in the documentation; account-level controls were not verified. Neuron prices per million tokens were read earlier and must be re-read before a budget is approved. Some models require a paid plan. **Unresolved:** commercial terms.
- **Groq.** Base `https://api.groq.com/openai/v1`. Two documentation pages disagreed about the limits of the free plan for `openai/gpt-oss-120b`. The actual limits for the account in use must be read from its console. Strict structured outputs exist for the gpt-oss models, and Groq states that schema compliance is not semantic accuracy. Requests are not retained by default, with abuse and reliability logs up to 30 days unless Zero Data Retention is enabled in data controls. **Unresolved:** free-tier limits for the account.
- **OpenRouter.** `https://openrouter.ai/api/v1`. Free (`:free`) models are documented at 20 requests per minute and a small daily cap that depends on purchased credit. Reaching the larger daily cap needs credit, which is out of scope without approval. 402 means no credit and 429 means rate limited. Privacy settings differ between free and paid models. **Unresolved:** which free models support JSON output reliably.
- **Gemini.** Limits are per project and per model and only visible in AI Studio. Unpaid use lets Google use and human-review submitted content, so Gemini is never confidential-eligible. Models in the documentation include `gemini-3.1-flash-lite`, `gemini-3.5-flash-lite` and others; one model carries a deprecation notice with a date of December 15, 2026. **Unresolved:** free-tier numbers, and whether any fallback model passes qualification.
- **Tavily.** Documentation shows `Authorization: Bearer` for `POST https://api.tavily.com/search`, and 1,000 free credits per month. The adapter previously put the key in the request body. It now uses the header. This change is based on the documentation and has not been exercised live.
- **Serper.** Third-party sources report 2,500 free queries at signup. This was not confirmed in official documentation.
- **Brave Search.** Needs a card for the free credit, so it stays optional and off without a key.
- GitHub Models was retired on July 30, 2026. Cerebras has no renewing free tier. SambaNova free access is a preview with very low limits.

## Confidentiality

A route may receive confidential content only if retention is none, training is never, human review is never, the account controls that make this true are verified, and the facts carry a verification date. Zero retention alone is not enough. The global switch `CONFIDENTIAL_ROUTING_ENABLED` is off and the product does not advertise confidential handling. A confidential request that has no verified route fails with `CONFIDENTIALITY_BLOCKED`. It is never sent to a public route. Search vendors follow the same rule, because a query derived from a draft is a disclosure. Embeddings, caches, logs and storage have not been validated, so confidential routing remains unreleased.

## Activation procedure

1. Run the proposed live plan in `docs/live-qualification-plan.md` after approval.
2. Review the printed proposal. Thresholds in `evaluation/src/qualification.ts` are placeholders until calibrated against the incumbent baseline.
3. Add the reviewed record to a JSON file and set `LLM_QUALIFICATION_FILE`. Nothing activates a model automatically.
4. A change of model or prompt version has no record and is inactive again.

## Operating notes

- The search router's counters and breakers are process-wide and cumulative. LLM routing telemetry is per investigation.
- When two or more search keys are set, search failover is active. Production currently has Serper and Tavily keys, so failover turns on at the next deploy. Set `SEARCH_FAILOVER=off` to keep the single-provider path.
- Prompt text and prompt versions are linked. Changing prompt text requires bumping its entry in `PROMPT_VERSIONS`.

## Qualification validity (Phase 5B.1)

A QUALIFIED record carries a `behaviorFingerprint`: a SHA-256 over what the record was evaluated under. It covers the prompts and schema descriptions each stage actually sends (captured by running the real stages offline on a fixed canary, with ids, timestamps, hashes and fence nonces normalized), the Zod output schema each task validates against, the model parameters, and the passage-selection configuration plus a digest of what the selector shows on a fixed long document. The record is valid only while the current fingerprint is identical. If the contract changes, or has not been computed yet, the router treats the record as unqualified and fails closed. The incumbent Gemini baseline is not a semantic qualification and carries no fingerprint. `scripts/qualify.ts` writes the fingerprint into its proposal. A proposal without one is `REJECTED`. At startup the service logs how many records are stale (a count only).

Editing a prompt, a schema or the passage selector therefore invalidates qualifications without anyone having to remember to bump a version. `PROMPT_VERSIONS` still names the prompt and still has to change when the meaning of a task changes.

## Qualification results (Phase 5B.2)

Live qualification ran under pre-registered criteria (`scripts/lib/qualification-criteria.ts`). `config/qualification-registry.json` holds 11 QUALIFIED records:

- `cloudflare` `@cf/openai/gpt-oss-120b` and `groq` `qwen/qwen3.8-27b`: CLAIM_EXTRACTION (both prompt versions), QUERY_GENERATION (both prompt versions), FRAMING.
- `gemini` `gemini-3.1-flash-lite`: COMPARISON `comparison/v1+bounded` (inactive while `PASSAGE_MODE` is unset).

No external model qualified for COMPARISON. Cloudflare had two 25 s timeouts and fell below the incumbent's DEV accuracy floor. Qwen returned a definitive CONTRADICTS for "exactly 5,000,000" against a source saying "approximately 5,000,000", and enforcement did not stop it. The recommended configuration and rollback are in `docs/phase-5b2-production-config.md`.

The incumbent itself, which is not subject to qualification, showed two failures on the same items: it followed an injected instruction on `cmp-18` (enforcement held the outcome at INSUFFICIENT) and reported EXAGGERATED_MAGNITUDE on a complete statement (`frm-05`) by citing a restatement of the statement. The framing stage now rejects a finding whose verified spans add no word or number beyond the statement.

## Phase 5B final corrective round

- Groq `qwen/qwen3.8-27b` is QUALIFIED for `comparison/v1+bounded` under comparison criteria version 2 (`scripts/qualify-comparison-v2.ts`). The record is active only with `PASSAGE_MODE=bounded` and `PASSAGE_MAX_CHARS=6000`. Cloudflare remains unqualified for comparison.
- Only the comparison fingerprint depends on the passage configuration; the other records are valid in both modes.
- Search routing: follow-up searches can request the alternate index (`preferAlternateIndex`), counted in `alternateIndexSearches`.
- The framing window reservation applies to every endpoint limiter with a request window. Set `CLOUDFLARE_RPM` and `GROQ_RPM` so it has a window to reserve from.

Details and the live evidence are in `docs/phase-5b-final-report.md`; configuration and rollback in `docs/phase-5b2-production-config.md`.

## Phase 8: Challenge budget

- **Coordinator.** A Challenge runs in its own pipeline instance with `maxTotalBudget` = comparisons + hypotheses + 1 (7 by default). It has no framing reservation, no framing time reserve and no reserved framing window slot.
- **Shared controls.** Routing, the rolling window, retries, the shared limiter and deadlines are the same as for an investigation.
- **Ledger.** The ledger reserves 7 requests per attempt by default and settles with the observed physical attempts.
- **Limits** are set by these environment variables (clamped): `CHALLENGE_MAX_QUERIES` (4), `CHALLENGE_MAX_ROUNDS` (2), `CHALLENGE_MAX_CANDIDATE_URLS` (12), `CHALLENGE_MAX_NEW_SNAPSHOTS` (6), `CHALLENGE_MAX_COMPARISONS` (6), `CHALLENGE_MAX_HYPOTHESIS_REQUESTS` (0).
- **Hypothesis prompt.** `challenge-hypotheses/v1` (task `QUERY_GENERATION`) has no qualification record.
  - The Challenge stage calls `providerHasQualifiedRoute` before any request.
  - Only `ProviderRouter.hasQualifiedRoute` can answer yes, using the same registry and fingerprint rules as routing. A direct provider, including Gemini, is always refused, so setting the limit to 1 cannot bypass qualification.
- **Baseline records.** `INCUMBENT_BASELINE` is accepted only for the six pre-routing prompt versions (`INCUMBENT_PROMPT_VERSIONS`), and never from `LLM_QUALIFICATION_FILE`.

## Phase 9: Compare budget

- **Coordinator.** A comparison runs in its own pipeline instance per attempt, with the same routing, rolling window, retries, shared limiter and deadlines as an investigation. It makes no search or fetch request.
- **Reservation.** The ledger reserves documents + adjudications + 1 model requests per attempt (`compareModelRequestReservation`; 11 with the defaults `COMPARE_MAX_DOCUMENTS=4` and `COMPARE_MAX_ADJUDICATIONS=6`) and settles with the observed physical attempts. With adjudication blocked, at most one request per document is made.
- **Limits** are set by these environment variables (clamped): `COMPARE_MAX_DOCUMENTS` (4), `COMPARE_MAX_CHARS_PER_DOCUMENT` (5,000), `COMPARE_MAX_CLAIMS_PER_DOCUMENT` (12), `COMPARE_MAX_TOTAL_CLAIMS` (48), `COMPARE_MAX_CANDIDATE_PAIRS` (48), `COMPARE_MAX_ADJUDICATIONS` (6).
- **Adjudication prompt.** `compare-adjudication/v1` (task `COMPARISON`) has no qualification record. The Compare stage calls `providerHasQualifiedRoute` before any adjudication request, and only `ProviderRouter.hasQualifiedRoute` can answer yes. A direct provider is always refused, and `INCUMBENT_BASELINE` is not accepted for it.
- **Verification.** An external verification is a normal investigation with the normal investigation reservation and daily attempt.
