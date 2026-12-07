---
inclusion: always
---

# Testing and release acceptance

## Gates

Run all five before any commit. Do not edit source, assertions or configuration only to make a gate pass.

```
pnpm test
pnpm typecheck
pnpm lint
pnpm format:check
pnpm --filter @ghostwriter/web build
```

## Offline by default

The default suite makes no network calls. Live tests are opt-in (`RUN_LIVE_TESTS=1`, or an API key for Gemini and search smoke tests) and are skipped otherwise. Never enable them without explicit user approval. Mock providers record the options they receive (signals, deadlines), so cancellation can be asserted.

## What passing tests do and do not show

Unit and mock-provider tests show the code does what it was written to do. They do not show real-world factual accuracy. Production acceptance needs labelled evaluation sets and approved live runs. Report these separately.

## Required regression coverage

Add targeted tests for any change to:

- Budget and retry logic: reservations, concurrency overshoot, time reserve, backoff, timeout clamping.
- Cancellation: signals reach search, fetch, redirects and model calls.
- Evidence policy: every tier combination for support and contradiction. The matrix must stay symmetrical.
- Reporting: claim-level uncertainty, technical notices, status derivation, API, UI and clipboard agreement.
- Telemetry and logs: a test must prove secrets, prompts, user text and snapshots never appear.
- Prompts that consume external content: an adversarial fixture with a model that obeys the injection.
- Rolling-window reservation, atomic grants, release of framing reservations, and the notice codes for reservation, rate-window and deadline skips.
- Routing: qualification gating, failover, shared budget, breakers, repair, provider exhaustion, confidentiality and cancellation.
- Retrieval: official-host recognition with spoof cases, case-preserving URL identity, scheduling, fetch recovery and corroboration limits.
- Passage selection: offsets, hashes, qualifiers, contradictions and recall.
- Persistence: round trips that compare the retrieved report with the live one field for field (complete, partial, insufficient, failed), and integrity failures for altered snapshots, citations and documents.
- Workspace: unauthenticated, forged and expired sessions, CSRF, IDOR (foreign id identical to missing id), client-supplied owner ids, share expiry and revocation, deletion cascades.
- Jobs: concurrent claims, idempotent submission, lease expiry and recovery, fencing of stale workers, cancellation (queued and running), ledger accounting for uncertain attempts.

## Database tests

The default suite runs on the `pg-mem` emulator from `@ghostwriter/db/testing`. It cannot model concurrent transactions, correlated subqueries or several catalog functions. Behaviour that depends on them is covered by the real-PostgreSQL acceptance run, `pnpm test:real-postgres`. It reads `TEST_DATABASE_URL` (Neon test branch) from `apps/web/.env.local`, refuses a production endpoint, strips production variables from the child environment and runs the acceptance suites with `DB_ACCEPTANCE=real` in throwaway schemas. Run it before committing database, job or workspace changes. Never point it at production. Report emulator and real-PostgreSQL results separately, and say when the real suite was not run.

## Status and coverage

Execution status, evidence coverage, claim-level uncertainty and optional-stage completion are four separate things. A claim whose evidence was never evaluated (budget, time reserve, provider) makes the run EVALUATION_INCOMPLETE and coverage incomplete even though reservation notices are informational. Tests must keep status, `evidenceCoverage` and claim reasons in agreement.

## Evaluation datasets

Datasets in `packages/evaluation` are frozen fixtures. HELD_OUT cases must never be used to tune prompts, thresholds or policy. A digest test fails if a held-out item changes. Mock-model runs prove the contract only.

## Mutation habit

When adding a regression test for a defect, confirm it fails with the defect present.

## Release acceptance (later phases)

Re-run the Eiffel Tower, India population and Titanic cases on production only with user approval, and confirm the deployed commit through `/api/health`.

## Phase 8 coverage

Add targeted tests for any change to:

- Lens eligibility;
- the numerical precision classes;
- Challenge relations and outcomes;
- Challenge limits and accounting;
- Trace integrity (endpoints, de-duplication, caps);
- Challenge result re-verification;
- parent-to-Challenge deletion.

The contract evaluation (`scripts/phase8-eval.ts`) uses label-following mocks. It must never be reported as semantic accuracy.
