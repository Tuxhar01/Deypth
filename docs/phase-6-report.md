# Phase 6 report: persistence, authentication and durable jobs

_December 6, 2026. Base commit `5c925e5`. Release cut: Workspace foundation, after the Phase 5B evaluation work. It ships disabled until the owner configures a database and OAuth._

Outstanding evidence-quality blockers are recorded in `docs/release-blockers.md`. Phase 6 does not change them.

## 1. Database architecture and migrations

- **Database.** Neon PostgreSQL free plan is the recommended host. The code targets standard PostgreSQL through `pg` (`docs/deployment.md` P6.1 has the evaluation and sources).
- **Migrations.** 004 (identity and ownership), 005 (report fidelity) and 006 (jobs, dispatch ledger, shares) are added. The runner now:
  - stores SHA-256 checksums;
  - refuses edited, unknown or out-of-order history;
  - requires contiguous versions;
  - adopts checksums for older databases;
  - takes a transaction-scoped advisory lock, which is safe behind Neon's transaction-mode pooler.
- **Commands.** `pnpm migrate` and `pnpm migrate --verify` use `MIGRATION_DATABASE_URL` (the direct connection) when set.
- **Rollback.** Down scripts for 004 to 006 live under `migrations/rollback/` with a documented procedure (`docs/database.md` §5.3). They are destructive and never run automatically.
- **TLS.** Certificates are always verified. Production requires TLS, and `sslmode=no-verify` is refused. This replaces `rejectUnauthorized: false` in the app pool and in both migration CLIs.
- **Pooling.** The pool size defaults to 5 and is capped at 20. Idle pool errors no longer crash the process.

## 2. Fidelity results

Before Phase 6:

- Every run was stored as `COMPLETED`.
- Retrieval rebuilt reports with hard-coded `EVALUATED` source status, `hasEvaluatedEvidence: true`, a default model and a 255-character statement.
- Notices, coverage, uncertainty reasons, citation roles and provenance were dropped.

Now:

- **Domain columns.** Claim uncertainty reasons, context notes and order; source contextual flags and discovering claims; and citation stance, verdict role, evidence class and contextual flag are all stored.
- **Report record.** `investigation_reports` stores the API document exactly as served live (without the one-time token). It also stores a canonical digest, the derived status, coverage completeness, notice codes, budget counts, the report schema version, the record format version, the behavior version and the deployed commit.
- **Write path.** Evidence rows, the report record and (for jobs) the fenced completion and ledger settlement commit in one transaction. The status is derived before persistence.
- **Read path.** A report is served only after these checks pass:
  - the digest matches;
  - the schema validates;
  - each citation matches its stored record;
  - each snapshot hash matches;
  - each quotation is still found at its UTF-16 offsets with its span hash.

  Failures return `REPORT_INTEGRITY_FAILED`. Records stored before Phase 6 return `REPORT_NOT_RECONSTRUCTABLE`.

Round-trip tests run deterministic pipelines for `COMPLETED`, `PARTIAL_FAILURE` and `INSUFFICIENT_EVIDENCE`. They compare the retrieved document with the live response field for field, including clipboard text. A technical failure stores no report: the job is `FAILED` with its error code and the report endpoint returns 409.

Further tests cover:

- an incomplete run recorded as `INCOMPLETE` with `metadata.reportStatus`;
- domain columns round-tripping;
- altered snapshot, citation and document detection;
- all-or-nothing writes;
- the access token never being stored.

Mutation check: storing a partial run as `COMPLETED` fails the fidelity test.

These checks establish that stored reports are unchanged and that their quotations are contained in preserved snapshots. They do not establish semantic support or factual accuracy.

## 3. Authentication choice and rationale

- **Choice.** Better Auth 1.7.29, self-hosted, OAuth only (GitHub, optional Google), with database sessions.
- **Alternatives rejected.** Auth.js v5 is in security-only maintenance and its adapters are unmaintained. Neon Auth is managed Better Auth tied to one vendor. Sources are in `docs/security.md` §2.
- **Sessions.** Sessions are server-side rows. The cookie is signed, HTTP-only, `SameSite=Lax`, and `Secure` on https. Sessions last 7 days and slide when used. The cookie cache is off, so revocation takes effect immediately.
- **No passwords.** The database forbids stored passwords.
- **OAuth tokens.** They are encrypted at rest, and implicit account linking is disabled.
- **Allowlist.** It is enforced at signup and on every request. Production requires an allowlist or explicit open signup.
- **Sign-out.** Both single-session and sign-out-everywhere are available.
- **Account deletion.** It requires a session less than 24 hours old and an explicit confirmation header.
- **Tests.** Forged, unsigned, wrongly signed, guessed, expired and revoked cookies were tested against Better Auth itself on the emulator. A test maps every Better Auth table and field to the migrated columns.
- **Not tested.** The OAuth round trip with GitHub was not exercised; it needs owner credentials and live calls.

## 4. Ownership and isolation

- **Owner from the session only.** The owner id comes only from the session. Every workspace query is scoped by owner, and a client-supplied `ownerId` is ignored (tested).
- **No existence leaks.** Another user's id, a missing id and a malformed id produce identical 404 responses for status, report, cancel, share list, share creation and deletion (compared directly in a test).
- **Database constraints.** An `access_mode` CHECK and composite foreign keys tie jobs and shares to `(investigation_id, owner_id)`.
- **Separate demo path.** Owned records are never served by the demo token endpoint, and demo records are never served by workspace endpoints.
- **CSRF.** Same-origin checks protect every mutation (foreign, look-alike and missing origins are tested).
- **Share tokens.** 32 random bytes, returned once and stored as SHA-256. They expire (7 days by default, 30 at most) and are revocable. They travel in the URL fragment and a header, and responses carry `no-referrer`.
- **Mutation check.** Removing the owner filter fails four isolation tests.
- **Not adopted.** Row-level security; the reasons are in `docs/database.md` §6.

## 5. Jobs

- **States.** QUEUED, RUNNING, COMPLETED, PARTIAL_FAILURE, FAILED, CANCELLED, INTERRUPTED, enforced by CHECK constraints, including lease and finished-time consistency.
- **Submission.** Idempotent through a required `Idempotency-Key`. A replay returns the same job; key reuse with a different body returns 409. Submission locks the owner row and checks the active-job limit (default 2) and the daily attempt allowance (default 5) in the same transaction.
- **Claiming.** A compare-and-set `UPDATE … WHERE state = 'QUEUED'` claims a job. It increments the attempt count and a fencing `lease_token`, and runs in the same transaction as the dispatch-intent ledger row.
- **Concurrency.** It is bounded by `MAX_CONCURRENT_INVESTIGATIONS` (shared with the demo endpoint) and a running-lease count.
- **Leases.** 30-second leases with 10-second heartbeats. Every pipeline stage transition is persisted, which gives real stage progress with no percentages.
- **Cancellation.** A queued job is cancelled immediately. A running job is flagged and aborted at its next heartbeat. A crashed job that had a cancellation pending becomes CANCELLED.
- **Completion.** The completion transaction is fenced: a worker that lost its lease writes nothing (tested).
- **Deadlines.** Attempts run under `min(service deadline, job deadline)`. Queued jobs past their deadline fail with `QUEUE_DEADLINE_EXCEEDED`.
- **Retry policy.** Retries happen only after a lost worker. A report with a partial result is stored as PARTIAL_FAILURE and not retried. Technical failures are not retried automatically.
- **No exactly-once.** Exactly-once execution is not claimed.

## 6. Crash recovery and quota accounting

- **Recovery.** Each drain first recovers RUNNING jobs whose lease expired. Such a job is requeued when attempts and deadline remain, cancelled if cancellation was requested, and otherwise marked INTERRUPTED (`LEASE_EXPIRED`).
- **Dispatch intent.** It is committed before any provider call, at the attempt's full model-request reservation (`MAX_TOTAL_BUDGET`).
- **Accounting.** A settled attempt records observed admitted model requests and searches. Unknown observations keep the full reservation. A lost attempt becomes UNCERTAIN and stays at the full reservation.
- **Allowances.** Per-user and all-user (default 25 per 24 hours) allowances count every attempt, including uncertain ones. Deleting an investigation does not restore quota. These allowances survive restarts.
- **Partial results.** A partial report is stored and is final. Resuming from checkpoints is not supported: stage outputs live in memory, so a retry restarts the pipeline. This is documented.
- **Test coverage.**
  - A crashed claim is recovered and retried to COMPLETED with attempt count 2, and the ledger shows UNCERTAIN then SETTLED.
  - A stale worker is fenced out.
  - An expired queue deadline fails the job.
  - An exhausted durable allowance fails the job without running it or writing a ledger row.

## 7. API and minimal frontend

- **Endpoints.** Submit, list, status, cancel, report, delete, share create/list/revoke, shared report, account get/delete, sign out everywhere (`docs/api.md`). Every response is `private, no-store` with `Vary: Cookie`.
- **Report contract.** Unchanged (`schemaVersion` 2.0.0). Stored reports use the same schema as live ones.
- **`/workspace`.** Sign in with the configured providers, queue a statement (one idempotency key per draft), see recorded stages, cancel, open the report (with the existing report component), create a 7-day share link, delete an investigation, delete the account. It states that private storage is not confidential processing.
- **`/shared`.** Reads the token from the fragment, clears it and fetches by header.
- **Not done.** No premium UI work.

## 8. Privacy and deletion

- **Private by default.**
- **Investigation deletion.** Removes evidence, snapshots, report, job and shares in dependency order. This avoids the 001 multi-column `SET NULL` foreign keys.
- **Account deletion.** Removes everything in one transaction.
- **Retention purge.** Runs at most hourly: private reports 90 days (active jobs are skipped), anonymous demo records 30 days, ledger rows 35 days, expired sessions immediately.
- **Logs.** They carry codes, ids, counts and error classes only. A test proves the input text, report text, share token, auth secret, OAuth secret, session value and email never appear in logs. Earlier `console.error(err)` calls in persistence and retrieval were removed.
- **Backups.** Neon free keeps a 6-hour restore window and 1 manual snapshot, so deleted data can persist there. This is documented in `docs/security.md` §9.
- **Provider data handling.** Private storage does not change what reaches the AI and search providers. This is documented, and confidential routing stays off.

## 9. Free-tier limits

- **Render free.** The service spins down after 15 minutes idle, takes about a minute to start, may restart at any time, has an ephemeral filesystem and runs as a single instance. Jobs therefore run in the web process and are triggered by requests: no always-on worker and no keepalives. Queued work waits for the next request. Interrupted attempts are recovered on the next drain.
- **Neon free.** 100 CU-hours and 1 GB per project, 5 GB egress, scale to zero after 5 minutes, and a pooler for up to 10,000 clients. Storage is the binding limit. It was not measured; the estimate is a few hundred to a few thousand investigations.
- **Guarantees.** Achieved and not achieved guarantees are tabulated in `docs/deployment.md` P6.2.

## 10. Required owner credentials and setup

Nothing is enabled yet. To enable, follow `docs/deployment.md` P6.3:

1. Create a free Neon project.
2. Run `pnpm migrate` over the direct URL.
3. Create a GitHub OAuth app with callback `https://<service>.onrender.com/api/auth/callback/github`.
4. In Render, set `DATABASE_URL` (pooled), `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and `WORKSPACE_ALLOWED_EMAILS`.
5. Deploy and check `/api/health`.
6. Run an approved browser smoke test, which makes live calls.

Optional: run the real-PostgreSQL suite with `TEST_DATABASE_URL` against a disposable database or Neon branch. The local PostgreSQL 16 service requires a password that was not available, so this suite was not run.

## 11. Test results, blockers and commit

- **Default suite (offline, emulator).** 1056 passed and 8 skipped (3 pre-existing, plus 5 real-PostgreSQL tests skipped without `TEST_DATABASE_URL`). Typecheck, lint, format check and the web build pass.
- **New suites.** `packages/db/tests/{jobs,workspace,migration-integrity,db-tls-config,postgres-integration}.test.ts` and `apps/web/tests/{persistence-fidelity,workspace-api,auth-session}.test.ts`.
- **Updated tests.**
  - The migration-count assertions were raised from 3 to 6 because there are three new migrations.
  - Two legacy-token tests had asserted the old lossy reconstruction (`submittedText` taken from the 255-character label). They now assert `REPORT_NOT_RECONSTRUCTABLE` for pre-Phase-6 rows.
  - Two new tests serve fully persisted reports through the same route.
- **Not verified.**
  - Real-PostgreSQL behaviour: concurrency under real locks, `FOR UPDATE`, advisory locks, type inference of parameters, cascades and rollback re-application.
  - The OAuth flow against GitHub.
  - Neon connectivity.
  - Any live investigation.
- **Blockers.**
  - Owner credentials (Neon, OAuth) are needed to enable the workspace.
  - Evidence-quality blockers remain open (`docs/release-blockers.md`).
- **Commit.** Committed locally, not pushed or deployed. The hash is in the completion message and `git log`.
