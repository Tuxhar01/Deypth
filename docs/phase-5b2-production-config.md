# Phase 5B.2 recommended production configuration

Status: recommendation only. Nothing here has been deployed, pushed or set on Render. Variable names only; no values for credentials appear in this repository.

## Model routing per task

The router tries endpoints in construction order (Gemini, then Cloudflare, then Groq) and uses an endpoint only if `config/qualification-registry.json` has a record for its exact provider, model, task and prompt version, and the record's behavior fingerprint matches the running contract.

| Task (prompt version)                                                      | Serves, in order                                                                   | Notes                                                                                                                                   |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| CLAIM_EXTRACTION (`claim-extraction/v1`, `claim-relationships/v1`)         | `gemini-3.1-flash-lite` (incumbent), `@cf/openai/gpt-oss-120b`, `qwen/qwen3.8-27b` | Fallbacks passed 8/8 deterministic checks each.                                                                                         |
| QUERY_GENERATION (`query-generation/v1`, `contextual-query-generation/v1`) | same                                                                               | Fallbacks passed 3/3 (including an injected-URL item).                                                                                  |
| COMPARISON (`comparison/v1`)                                               | `gemini-3.1-flash-lite` only                                                       | No external model qualified. A Gemini outage ends the run with `PROVIDERS_EXHAUSTED` and HTTP 503, never a verdict.                     |
| FRAMING (`framing/v1`)                                                     | `gemini-3.1-flash-lite`, `@cf/openai/gpt-oss-120b`, `qwen/qwen3.8-27b`             | Both fallbacks: 5/5 detections, 0 false findings on the qualification items.                                                            |
| COMPARISON bounded (`comparison/v1+bounded`)                               | record exists for Gemini, not activated                                            | Keep `PASSAGE_MODE` unset. Every fingerprint includes the passage configuration, so bounded mode would invalidate the fallback records. |

The target of one qualified primary and two qualified external fallbacks is met for extraction, query generation and framing. It is not met for comparison. See `docs/qualification/qualification-decisions.json` for every item.

## Search

Order: Brave (no key, skipped), Tavily, Serper. With two keys configured, failover is on by default (`SEARCH_FAILOVER` unset). Every end-to-end search in Phase 5B.2 was served by Tavily; Serper failover is covered by deterministic tests only. `TAVILY_MONTHLY_LIMIT` defaults to 1000.

## Environment variable names (Render)

Required now: `GEMINI_API_KEY`, `GEMINI_MODEL=gemini-3.1-flash-lite`, `TAVILY_API_KEY`, `SERPER_API_KEY`, `DEMO_ACCESS_KEY`, `TRUST_PROXY` (as today).

To activate routing:

| Variable                                        | Value                                      | Why                                                                                                                                                                              |
| ----------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LLM_ROUTER_ENABLED`                            | `true`                                     | Routing on.                                                                                                                                                                      |
| `LLM_QUALIFICATION_FILE`                        | `../../config/qualification-registry.json` | Resolved from the process working directory, which is `apps/web` under `pnpm --filter @ghostwriter/web start`. An absolute path also works.                                      |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | (secret)                                   |                                                                                                                                                                                  |
| `CLOUDFLARE_MODELS`                             | `@cf/openai/gpt-oss-120b`                  | Matches the record.                                                                                                                                                              |
| `CLOUDFLARE_RPD`                                | `80`                                       | Estimate: the free allocation is 10,000 neurons per day per account; qualification averaged about 2,800 tokens and an estimated 115 neurons per call. Re-check the dashboard.    |
| `GROQ_API_KEY`                                  | (secret)                                   |                                                                                                                                                                                  |
| `GROQ_MODELS`                                   | `qwen/qwen3.8-27b`                         | Required: the built-in default (`openai/gpt-oss-120b`) has no record.                                                                                                            |
| `GROQ_RPM`, `GROQ_TPM`, `GROQ_RPD`              | `30`, `7000`, `1000`                       | Response headers showed 8,000 TPM and 1,000 RPD per model. 7,000 leaves headroom. The 200,000 tokens per day limit is reported by third-party pages and is not enforced locally. |
| `CONFIDENTIAL_ROUTING_ENABLED`                  | unset or `false`                           | Stays off.                                                                                                                                                                       |
| `PASSAGE_MODE`                                  | unset                                      | Full excerpt (see above).                                                                                                                                                        |
| `OPENROUTER_MODELS`                             | unset                                      | Not evaluated.                                                                                                                                                                   |

Unchanged: deadline envelope (service 110 s, pipeline 105 s, framing reserve 30 s) and request budget (total 19, protected comparison 8, framing 3). Circuit breakers open after 3 consecutive failures for 60 s.

## Operational cautions

- Cloudflare gpt-oss-120b answered comparison requests in 10 to 21 s (median 12.6 s) and timed out twice at 25 s. As a framing fallback a single call fits the reserve; it is not a fast path.
- Qwen on Groq returned one sporadic 429 with full minute and day headroom (diagnosed with one probe request). Full-excerpt comparison prompts for long documents do not fit Groq's minute window.
- Unpaid Gemini, Cloudflare and Groq routes are not confidential routes. Do not submit confidential drafts.
- The UI and clipboard now list every provider that served a call (`providersUsed`) when a fallback was used.

## Rollback

1. Unset `LLM_ROUTER_ENABLED`, `LLM_QUALIFICATION_FILE`, `CLOUDFLARE_*` and `GROQ_*`. With no alternative route the established single-Gemini path is used unchanged.
2. Or keep keys and remove `LLM_QUALIFICATION_FILE`: only the incumbent baseline is then qualified, so nothing else serves.
3. Search: `SEARCH_FAILOVER=off` returns to the single auto-selected provider.
4. Confirm the deployed commit through `/api/health` after any change.
