---
inclusion: always
---

# Architecture and technical stack

TypeScript pnpm monorepo. Zod validates at runtime boundaries. Next.js 15 and React 19 for the web app. Vitest for tests. PostgreSQL persistence is optional; production currently runs in transient mode.

## Packages

- `@ghostwriter/core`: Zod domain schemas, numerical reasoning, stage contracts.
- `@ghostwriter/verification`: deterministic span, hash and citation verification.
- `@ghostwriter/providers`: LLM (Gemini), search adapters, SSRF-safe fetch, budget coordinator, failure classification, Phase 5B routing contracts.
- `@ghostwriter/pipeline`: stages, evidence policy, deadline plan, telemetry, status derivation.
- `@ghostwriter/db`: repositories and migrations.
- `@ghostwriter/evaluation`: versioned datasets (36 end-to-end, 16 comparison, 8 framing, dev and held-out), scorers, qualification stages and budget estimator. Runner and CLIs are in `scripts/`. Labels are a DRAFT pending owner review.
- `apps/web`: API routes, investigation service, UI.

## Pipeline

Ingestion, claim extraction, relationship analysis, source discovery, evidence collection, quality and lineage, claim-source comparison, missing-context detection, deterministic verification, statement framing, report reconstruction, persistence. Framing is an OPTIONAL stage: its failure degrades the report and never fails the run.

## Deadline envelope

One resolver, `resolveDeadlineEnvelope`, defines every deadline.

- Service (hard) deadline: callers cancel work and stop waiting. `INVESTIGATION_DEADLINE_MS` is an alias for it.
- Pipeline (soft) deadline: no new model request after it. Default is the service deadline minus 5 seconds.
- Framing reserve (`FRAMING_RESERVE_MS`, default 30000): the tail of the pipeline window that only framing may use.
- Production values: 110s service, 105s pipeline. Do not change the envelope without approval.

## Budgets

The coordinator admits every physical attempt, including retries, with one synchronous check: total budget, request reservation, hard deadline, framing time reserve. Do not increase request budgets or quotas.

## Rules

- Search and fetch accept an `AbortSignal`. New external calls must too.
- Use `classifyProviderFailure` for failure causes. Budget, reservation, deadline and cancellation outcomes are skips, not provider failures.
- All authority and eligibility questions go through `policy/evidence-policy.ts`. Never test trust tiers directly in a stage.
- Report additions are additive and optional. Do not introduce incompatible verdict enums without reviewing every consumer and migration.
- Phase 5B provider routing builds on `routing-contracts.ts`. Do not implement the router inside a stage.

## Phase 5B state

- **Window protection for framing.** Done. `ProviderQuotaLimiter` reserves rolling-window slots for framing (production 1). Grants are recorded atomically and every condition is re-checked after each wait. A window wait that cannot fit before the hard deadline is `RATE_WINDOW_WAIT`, not an exhausted deadline. Reservation-driven skips are `TIME_RESERVED` notices. The coordinator applies the reservation to whatever limiter an attempt uses, including router endpoint limiters (tested in `providers/tests/phase5b-final-routing.test.ts`). An endpoint limiter without a request window (for example `CLOUDFLARE_RPM` unset) has nothing to reserve; set its RPM to get the protection there.
- **Corroboration query (Phase 5B final).** For a claim the single secondary source contradicts, the query uses that source's verified statement. Recovery and corroboration searches ask the search router for the alternate index first (`preferAlternateIndex`); they never add a search.
- **One accounting mechanism.** `dispatchOnce` admits and counts every physical attempt. The router owns retry, repair and failover. Adapters make one request. `releaseFramingReservations` runs only when deterministic analysis shows framing needs no model call (internal numerical contradiction).
- **Corroboration-seeking retrieval.** Done: one bounded search per claim, two per investigation, no model-written query, different registered domain, established or verified-secondary hosts only. Outcome is on the claim (`CORROBORATION_NOT_FOUND`, `CORROBORATION_SEARCH_NOT_RUN`). Counts are in `evidenceCoverage.retrieval`.
- **Provider router.** Built (`providers/src/routing`), wired into the service only when an alternative route is configured or `LLM_ROUTER_ENABLED=true`. Only the incumbent Gemini baseline is qualified. No other model serves any task until a reviewed record exists. Do not implement routing inside a stage.
- **Passage selector.** Built, off by default (`PASSAGE_MODE=bounded` is a separate comparison prompt version). Recommended on (6,000) for the comparison fallback; only the comparison fingerprint depends on it.
- **Persistence fidelity.** Still outstanding. Reports retrieved from the database must match the live response before persistence is enabled in production.

- **Behavior fingerprints.** `computeBehaviorContracts` (pipeline) produces the fingerprints the router checks. Do not hand-edit a record's fingerprint.
- **Status.** `deriveInvestigationStatus` takes `unevaluatedClaimCount`. The pipeline and the web API use `countUnevaluatedClaims` so they agree.

## Mandatory upcoming work (recorded, not yet implemented)

- **Persistence fidelity.** Reports retrieved from the database must match the live response: per-claim uncertainty reasons, technical notices, coverage completeness (including `retrieval`), real source evaluation status and the derived overall status. Today retrieval hard-codes "evaluated" and drops these fields. This must be done before persistence is enabled in production.
- **Live qualification.** Needs owner review of the dataset labels, threshold calibration against the incumbent, and approval of `docs/live-qualification-plan.md`.
- **Confidential routing.** Embeddings, caches, logs and storage are not validated. Keep it off.
