---
inclusion: always
---

# Architecture and technical stack

TypeScript pnpm monorepo. Zod validates at runtime boundaries. Next.js 15 and React 19 for the web app. Vitest for tests. PostgreSQL persistence is optional; production currently runs in transient mode (no `DATABASE_URL`). Phase 6 persistence, sign-in and durable jobs activate only when the owner configures them.

## Packages

- `@ghostwriter/core`: Zod domain schemas, numerical reasoning, stage contracts.
- `@ghostwriter/verification`: deterministic span, hash and citation verification.
- `@ghostwriter/providers`: LLM (Gemini), search adapters, SSRF-safe fetch, budget coordinator, failure classification, Phase 5B routing contracts.
- `@ghostwriter/pipeline`: stages, evidence policy, deadline plan, telemetry, status derivation.
- `@ghostwriter/db`: repositories, checksummed migrations (001 to 007), report records, job queue, workspace (ownership, shares, deletion, retention). `@ghostwriter/db/testing` holds test-only factories.
- `@ghostwriter/ingestion`: `NormalizedDocument` contract, server re-verification, scope and claim-region mapping, URL extraction (server), PDF and OCR extraction (browser, injected PDF.js and Tesseract). Documents are the subject of an investigation, never evidence.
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
- **Persistence fidelity.** Done in Phase 6 (see below).

- **Behavior fingerprints.** `computeBehaviorContracts` (pipeline) produces the fingerprints the router checks. Do not hand-edit a record's fingerprint.
- **Status.** `deriveInvestigationStatus` takes `unevaluatedClaimCount`. The pipeline and the web API use `countUnevaluatedClaims` so they agree.

## Mandatory upcoming work (recorded, not yet implemented)

- **Live qualification.** Needs owner review of the dataset labels, threshold calibration against the incumbent, and approval of `docs/live-qualification-plan.md`.
- **Confidential routing.** Embeddings, caches, logs and storage are not validated. Keep it off.

## Phase 6 rules (persistence, identity, jobs)

- **Migrations are immutable once applied.** Fix with a new numbered migration. The runner verifies checksums and refuses edited, unknown or out-of-order history. Add a rollback script under `migrations/rollback/` for every new migration. Never run migrations on application start.
- **Stored report = served report.** Persist through `writeReportBundle` (evidence rows + `investigation_reports` in one transaction) and read through `loadVerifiedReport`. Never rebuild a report from rows with defaulted fields. Status is derived before persistence; never store an incomplete run as completed.
- **One attempt runner.** `runInvestigationAttempt` serves both the demo endpoint and the job worker. Do not fork the error mapping.
- **Jobs.** Claims are compare-and-set on `state`; every worker write is fenced by `lease_token`. Dispatch intent (ledger row) commits with the claim, before provider calls. Unknown usage stays accounted at the full reservation. Never claim exactly-once execution. No always-on worker and no keepalive pings on the free tier: drains are request-driven.
- **Ownership.** The owner id comes from the server-side session only. Every workspace query is owner-scoped, and a foreign id must look exactly like a missing one. Owned records never go through the legacy token path.
- **Privacy.** Private storage is access control, not confidential AI processing. Confidential routing stays off.
- **Retention.** Saved investigations are kept until the owner deletes them; unsaved ones expire after `UNSAVED_RETENTION_DAYS` (7). Purges never touch active jobs and re-check the saved flag under a lock.
- **Claims are serialized.** `claimNext` holds an advisory lock for the capacity and allowance checks. Do not move those checks out of the claim transaction.
- **Migrations 001 to 007 are applied to the Neon production branch.** Never edit them; add 008+.

## Phase 8 analysis modules

- **Lens and Trace are deterministic and make no model call.** Lens is in `pipeline/src/analysis/lens.ts`; the Trace builder is in `core/src/analysis/trace.ts`.
- **Lens findings are ESTABLISHED only when:**
  - they come from verified framing with framing-eligible sources, or
  - they come from computation over figures in the submitted text.

  Everything else is an `UNRESOLVED_QUESTION`.

- **Challenge** runs only through `InvestigationPipeline.runChallenge` as a `job_kind = 'CHALLENGE'` child job. It is bounded by `ChallengeLimits` and uses the same coordinator and ledger as an investigation. It never modifies the parent report; verdict changes are proposals.
- **Trace edges** must carry an epistemic class. Hyperlinks, canonical declarations, attributions and text overlap are signals, never dependence or independence.
