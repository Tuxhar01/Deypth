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
- `@ghostwriter/evaluation`: schema only. Datasets are pending.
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

## Mandatory upcoming work (recorded, not yet implemented)

- **Corroboration-seeking retrieval.** When a single verified secondary source would otherwise decide a claim, run one bounded, budget-counted search for a second qualifying source. Without it, such claims report `UNCORROBORATED_SECONDARY_SOURCE`.
- **Persistence fidelity.** Reports retrieved from the database must match the live response: per-claim uncertainty reasons, technical notices, coverage completeness, real source evaluation status and the derived overall status. Today retrieval hard-codes "evaluated" and drops these fields. This must be done before persistence is enabled in production.
- **Rate-window protection for framing (pending approval).** The framing time reserve does not protect framing from waiting on the rolling provider rate limit. A full window can starve framing even with time reserved. Candidate fix: reserve one rolling-window slot for framing so other priorities cannot fill the window.
