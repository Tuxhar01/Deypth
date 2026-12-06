# Phase 5B recommended production configuration (updated in the Phase 5B final corrective round)

Status: recommendation only. Nothing here has been deployed, pushed or set on Render. Variable names only; no values for credentials appear in this repository.

## What changed in the final round

- Bounded passage selection (`PASSAGE_MODE=bounded`, `PASSAGE_MAX_CHARS=6000`) is now recommended. It is what makes the Groq comparison fallback usable: a full 25,000-character excerpt does not fit Groq's 8,000 tokens-per-minute window.
- Behavior fingerprints for tasks that do not consume passages (extraction, query generation, framing) no longer depend on `PASSAGE_MODE`. Their prompts are byte-identical in both modes (shown by the fingerprint tests), so the existing records stay valid in bounded mode. The comparison fingerprint still depends on the passage configuration.
- Groq `qwen/qwen3.8-27b` is qualified for `comparison/v1+bounded` under comparison criteria version 2 (see `docs/phase-5b-final-report.md`).

## Model routing per task

The router tries endpoints in construction order (Gemini, then Cloudflare, then Groq) and uses an endpoint only if `config/qualification-registry.json` has a record for its exact provider, model, task and prompt version, and the record's behavior fingerprint matches the running contract.

| Task (prompt version)                                                      | Serves, in order                                                                   | Notes                                                                                                               |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| CLAIM_EXTRACTION (`claim-extraction/v1`, `claim-relationships/v1`)         | `gemini-3.1-flash-lite` (incumbent), `@cf/openai/gpt-oss-120b`, `qwen/qwen3.8-27b` | Unchanged.                                                                                                          |
| QUERY_GENERATION (`query-generation/v1`, `contextual-query-generation/v1`) | same                                                                               | Unchanged.                                                                                                          |
| COMPARISON bounded (`comparison/v1+bounded`)                               | `gemini-3.1-flash-lite`, then `qwen/qwen3.8-27b`                                   | Gemini: QUALIFIED bounded record (fingerprint-bound). Qwen: QUALIFIED under criteria v2. Cloudflare: not qualified. |
| FRAMING (`framing/v1`)                                                     | `gemini-3.1-flash-lite`, `@cf/openai/gpt-oss-120b`, `qwen/qwen3.8-27b`             | Unchanged prompt; stricter deterministic checks (evidence-linked narrative, instruction-like spans).                |

In bounded mode the incumbent baseline record (`comparison/v1`) is not used: Gemini comparison depends on its QUALIFIED bounded record, which is honoured only after the behavior contracts are computed at startup. If contract computation failed, comparisons would have no route and runs would end with an explicit `PROVIDERS_EXHAUSTED` notice, not a verdict. The live fallback runs showed the router selecting Gemini for `comparison/v1+bounded`.

## Comparison fallback capacity

With `GROQ_TPM=7000`, Qwen completes about one or two bounded comparisons per minute (about 4,500 tokens each). During a Gemini outage an investigation therefore evaluates only part of its candidate sources before the deadline; the rest are reported as `PROVIDERS_EXHAUSTED` and the run is marked incomplete. This is a degraded mode, not parity with the primary.

## Search

Order: Brave (no key, skipped), Tavily, Serper. With two keys configured, failover is on by default (`SEARCH_FAILOVER` unset). Follow-up searches (authoritative recovery, corroboration) now start from the second configured index (Serper) and fail over to the first. `TAVILY_MONTHLY_LIMIT` defaults to 1000.

Serper evidence: Phase 5B.1 preflight showed connectivity (1 request, 3 results). Phase 5B.2 never used it end to end. In the final round Serper served every search of the fallback runs (Tavily fault-injected): 10 searches, all HTTP 200.

## Environment variable names (Render)

Required now: `GEMINI_API_KEY`, `GEMINI_MODEL=gemini-3.1-flash-lite`, `TAVILY_API_KEY`, `SERPER_API_KEY`, `DEMO_ACCESS_KEY`, `TRUST_PROXY` (as today).

To activate routing:

| Variable                                        | Value                                      | Why                                                                                                                                              |
| ----------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `LLM_ROUTER_ENABLED`                            | `true`                                     | Routing on.                                                                                                                                      |
| `LLM_QUALIFICATION_FILE`                        | `../../config/qualification-registry.json` | Resolved from the process working directory (`apps/web` under `pnpm --filter @ghostwriter/web start`).                                           |
| `PASSAGE_MODE`, `PASSAGE_MAX_CHARS`             | `bounded`, `6000`                          | Required by the comparison records. Another size changes the comparison fingerprint and deactivates both comparison records.                     |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | (secret)                                   |                                                                                                                                                  |
| `CLOUDFLARE_MODELS`                             | `@cf/openai/gpt-oss-120b`                  |                                                                                                                                                  |
| `CLOUDFLARE_RPM`, `CLOUDFLARE_RPD`              | `20`, `80`                                 | RPM gives the router limiter a window, so the framing slot reservation applies on this endpoint. RPD is an estimate from 10,000 neurons per day. |
| `GROQ_API_KEY`                                  | (secret)                                   |                                                                                                                                                  |
| `GROQ_MODELS`                                   | `qwen/qwen3.8-27b`                         | Required: the built-in default has no record.                                                                                                    |
| `GROQ_RPM`, `GROQ_TPM`, `GROQ_RPD`              | `30`, `7000`, `1000`                       | Headers show 8,000 TPM and 1,000 RPD. The reported 200,000 tokens per day is not enforced locally.                                               |
| `CONFIDENTIAL_ROUTING_ENABLED`                  | unset or `false`                           | Stays off.                                                                                                                                       |
| `OPENROUTER_MODELS`                             | unset                                      | Not evaluated.                                                                                                                                   |

Unchanged: deadline envelope (service 110 s, pipeline 105 s, framing reserve 30 s), request budget (total 19, protected comparison 8, framing 3), circuit breakers (3 failures, 60 s).

## Operational cautions

- Cloudflare gpt-oss-120b latency is driven by its output length (correlation 0.81 between completion tokens and latency; about 18 ms per output token; mean 664 output tokens per comparison). Smaller passages do not fix its comparison timeouts.
- A framing finding whose omitted context is not stated by verified passages is withheld (`SEMANTIC_SUPPORT_UNVERIFIED`). Expect fewer framing findings than in Phase 5B.2.
- Unpaid Gemini, Cloudflare and Groq routes are not confidential routes.

## Rollback

1. Comparison fallback only: unset `PASSAGE_MODE` and `PASSAGE_MAX_CHARS`. Gemini comparison returns to the incumbent baseline path and Qwen comparison becomes inactive; extraction, query and framing fallbacks are unaffected.
2. All routing: unset `LLM_ROUTER_ENABLED`, `LLM_QUALIFICATION_FILE`, `CLOUDFLARE_*` and `GROQ_*`.
3. Search: `SEARCH_FAILOVER=off`.
4. Confirm the deployed commit through `/api/health` after any change.
