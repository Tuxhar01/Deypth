---
inclusion: always
---

# Provider constraints

## Runtime resources

- Zero-cost resources only. No paid calls, paid endpoints or quota increases without explicit approval.
- Do not bypass provider restrictions, rotate accounts to circumvent quotas, or weaken evidence standards.
- Kiro development credits are not runtime quotas. Keep them separate in every plan.
- Never run live AI or search calls, or live production investigations, unless the user explicitly asks.

## Qualification before activation

Free-tier or new providers and models must pass semantic evaluation for the exact model and prompt version before they serve any evidence-bearing task (comparison, framing, alignment). Schema validity and quotation containment do not establish semantic correctness. Unqualified models may not be activated. A change of model or prompt version resets qualification.

## Quota facts that shape design (verified December 2026; re-verify before relying)

- Cloudflare Workers AI: the free allocation (10,000 neurons per day) is a single account-level quota shared by every model. Per-model limits do not add capacity.
- Gemini: limits are per project and per model. Unpaid use lets Google use and human-review submitted content. Do not send confidential content to unpaid Gemini.
- Groq: token-per-minute limits are small. Use bounded evidence passages, not maximum excerpts.
- Cerebras has no renewing free tier. SambaNova free access is a preview with very low daily limits.
- GitHub Models was retired on July 30, 2026. Do not plan on it.
- Free tiers can change without notice. Do not invent quotas.

## Confidential routing

Confidential content may only reach services with a verified zero-retention, no-training policy. This covers every external service: LLM, search, embeddings, caches, logs and storage. Search queries derived from a draft are a disclosure to the search vendor. If no verified route exists, refuse explicitly. Never downgrade silently.

## Budget behavior

Fallback attempts count against the same investigation budget. Retries never consume capacity reserved for framing. Framing keeps protected request capacity and wall-clock time. Retry ownership is single: the coordinator retries and the inner provider does not.

## Router (Phase 5B, built)

`providers/src/routing`: capability-aware chains, per-quota-group limiters, circuit breakers, Zod output validation with one counted repair, per-call provenance and an explicit `PROVIDERS_EXHAUSTED` outcome. A model serves a task only with a qualification record for its exact provider, model, task and prompt version. Unknown policy fails closed for confidential content. Do not mix providers silently: the API reports `providersUsed`.

- A QUALIFIED record is bound to a behavior fingerprint (prompts, schemas, passage configuration). It is valid only while the fingerprint matches, and invalid while the contract is not yet computed.
- Live preflights are capped (10 requests: 2 per LLM provider, 1 per search provider), use synthetic input, never retry, stop a provider on authentication, quota, rate-limit or billing signals, and keep no bodies or credentials. They never touch the registry.
- Qualification is activation. Configuring a key never activates a model. Only a reviewed record added to `LLM_QUALIFICATION_FILE` does.
- Cloudflare models share one account limiter. Gemini limits are per model. OpenRouter accepts only `:free` model ids.
- Thresholds in `evaluation/src/qualification.ts` are placeholders until calibrated. A passing run is a proposal.
- Live evaluation and qualification need approval of `docs/live-qualification-plan.md`.

## Qualification state (Phase 5B.2, dataset `2026-12-06.2`)

- Criteria are pre-registered in `scripts/lib/qualification-criteria.ts`; `scripts/qualify-decide.ts` writes `config/qualification-registry.json`. Do not edit records by hand.
- Qualified fallbacks: Cloudflare `@cf/openai/gpt-oss-120b` and Groq `qwen/qwen3.8-27b` for extraction, query generation and framing. Groq Qwen also for `comparison/v1+bounded` (criteria v2, `scripts/qualify-comparison-v2.ts`). Cloudflare is not qualified for comparison.
- Only the comparison fingerprint depends on the passage configuration. The comparison records require `PASSAGE_MODE=bounded` and `PASSAGE_MAX_CHARS=6000`.
- Comparison criteria v2: raw critical errors are baseline-relative (the incumbent itself obeyed an injection); enforcement is absolute (no surviving wrong definitive outcome on any item). Disclosed as adopted after v1 results were known.
- Phase 5B final live work uses its own ledger (`docs/qualification/ledger-final.json`, 60 inference, 10 search).
- Groq has shown sporadic 429s with full minute and day headroom. Full-excerpt prompts on long documents do not fit its minute window.
