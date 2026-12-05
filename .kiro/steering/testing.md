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

## Mutation habit

When adding a regression test for a defect, confirm it fails with the defect present.

## Release acceptance (later phases)

Re-run the Eiffel Tower, India population and Titanic cases on production only with user approval, and confirm the deployed commit through `/api/health`.
