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

## Router design (Phase 5B)

Build on `routing-contracts.ts`: capability-aware chains, per-provider limiters, circuit breakers, structured-output validation, per-call provenance, and an explicit outcome when every provider is unavailable. Record provenance per call. Do not mix providers silently in a report.
