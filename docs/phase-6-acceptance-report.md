# Phase 6 infrastructure acceptance report

_December 6, 2026. Base commit `61d73e4`. Not pushed or deployed. No live AI or search requests were made. No destructive test ran against production._

Evidence-quality release blockers from Phase 5B remain open and unchanged (`docs/release-blockers.md`). The Qwen comparison qualification is still provisional, and confidential routing is still disabled.

## 1. Environment verification

`pnpm env:check` loads `apps/web/.env.local` through `@next/env`, exactly as Next.js does, and prints names, URL shapes and hashed endpoint fingerprints only.

| Check                                                                                     | Result                                                                            |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| All eight new variables present                                                           | Pass                                                                              |
| `DATABASE_URL` uses a pooled (`-pooler`) endpoint, TLS `require`                          | Pass                                                                              |
| `DATABASE_URL_UNPOOLED` uses a direct endpoint on the same production endpoint            | Pass                                                                              |
| `TEST_DATABASE_URL` uses a direct endpoint on a different endpoint                        | Pass                                                                              |
| `BETTER_AUTH_URL` origin `http://localhost:3000` matches `PORT` and `NEXT_PUBLIC_APP_URL` | Pass                                                                              |
| `BETTER_AUTH_SECRET` at least 32 characters                                               | Pass                                                                              |
| `WORKSPACE_ALLOWED_EMAILS` has one well-formed address                                    | Pass                                                                              |
| Provider variables                                                                        | 8 of 9 present (`BRAVE_SEARCH_API_KEY` absent, as before)                         |
| Confidential routing                                                                      | Off                                                                               |
| Git exclusion                                                                             | Both `.env.local` files are gitignored; only the `.env.example` files are tracked |

Loading behaviour:

- The root `.env.local` holds only provider and runtime variables.
- Root scripts and Vitest load no `.env` file. New scripts load the web file explicitly through `scripts/lib/web-env.ts`.
- `NODE_ENV` is set in the env file, but Next.js sets its own value for `dev` and `start`.

`pnpm db:identity` connects read-only to both branches:

- same Neon project, distinct branches;
- PostgreSQL 18.7 on both;
- encrypted sockets with verified certificates on both;
- both were empty before migration.

Neon terminates TLS at its proxy, so the server-side `pg_stat_ssl` reports false. The client socket is the meaningful check.

`DATABASE_URL_UNPOOLED` is now supported explicitly:

- `pnpm migrate --target=production` uses it.
- Without a target, `pnpm migrate` prefers `MIGRATION_DATABASE_URL`, then `DATABASE_URL_UNPOOLED`, then `DATABASE_URL`.
- A pooled URL is refused unless `--allow-pooled` is passed.

## 2. Migration status

| Database          | Status                                                                                                                                                                                                                                    |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Test branch       | Migrations 001 to 007 applied; `--verify` reports every checksum matching. Repeat runs apply nothing.                                                                                                                                     |
| Production branch | Migrations 001 to 007 applied through the direct endpoint after the test branch passed. `--target=production --verify` and the read-only `--target=production-pooled --verify` both report every checksum matching. Schema only, no data. |

Migration 007 (`saved_investigations`) is new in this round. Migrations 001 to 007 are now applied to production and must never be edited. The first migration attempt on the test branch hit a transient connection refusal while the Neon compute woke up. The command now retries the first connection three times.

## 3. Real PostgreSQL test results

The test branch was exercised with `pnpm test:real-postgres`. The runner:

- refuses a production endpoint;
- strips production variables from the child environment;
- uses one throwaway schema per worker, migrated once and truncated before each test;
- gives the rollback tests fresh schemas;
- drops every acceptance schema at the end.

**Final full run:** 96 tests in 8 files, 941 s. 95 passed and 1 failed. The failing test is the lease-takeover test. It raced with the stale worker's own heartbeat over the network, so the takeover sometimes did not happen. This was a test defect: a live lease that is still being renewed must not be reclaimed. The takeover now uses a clock past the lease, and the test passed on both the emulator and the test branch. The restart-simulation test was also re-run alone on the test branch: it passed in 49 s.

| Suite (real PostgreSQL)   | Tests | Result                                                          |
| ------------------------- | ----- | --------------------------------------------------------------- |
| `postgres-integration`    | 6     | Pass                                                            |
| `jobs`                    | 17    | Pass                                                            |
| `workspace`               | 12    | Pass                                                            |
| `persistence-fidelity`    | 11    | Pass                                                            |
| `workspace-api`           | 22    | 21 in the full run; the remaining one passed after the test fix |
| `auth-session`            | 12    | Pass                                                            |
| `api-routes`              | 8     | Pass                                                            |
| `investigation-retrieval` | 8     | Pass                                                            |

Coverage on real PostgreSQL:

- **Migrations:** checksums and repeatability; rollback of 007 to 004 followed by re-application.
- **Transactions:** all-or-nothing report writes with a forced failure.
- **Report fidelity:** round trips for completed, partial and insufficient-evidence reports; detection of a tampered snapshot, citation or document.
- **Database constraints:** foreign keys, the access-mode and password checks, job state, lease and attempt checks, the saved-flag check, composite ownership keys.
- **Job lifecycle:**
  - concurrent claiming with real locks;
  - the capacity and allowance bounds under 12 concurrent claimers;
  - concurrent duplicate submission;
  - leases, heartbeats and fencing;
  - crash recovery, queue deadlines and cancellation;
  - partial-result preservation.
- **Accounting:** the dispatch ledger, including uncertain attempts.
- **Access control:** tenant isolation (identical 404s), share expiry and revocation, cascading investigation and account deletion.
- **Authentication:** Better Auth sessions with schema validation enabled against the real catalog.
- **TLS:** a verified certificate on the socket, and rejection when only an unrelated CA is trusted.

**Offline suite:** 1063 passed, 10 skipped (3 pre-existing, plus 7 that need real PostgreSQL).

## 4. Authentication acceptance

The local server was started with `pnpm dev:testdb`: `next dev` on port 3000, with `DATABASE_URL` replaced by the test branch so production is never touched. `scripts/auth-acceptance.ts` then checked:

- **Initialization.** Better Auth initialized with the GitHub provider, and the workspace reported itself enabled.
- **Redirect generation.** Sign-in returned a GitHub authorize URL:
  - `client_id` equals the configured value (compared, not printed);
  - `redirect_uri=http://localhost:3000/api/auth/callback/github`;
  - `state` is present and the scope is `read:user user:email`;
  - the OAuth state is stored server-side in `auth_verifications`;
  - the state cookie is `HttpOnly` and `SameSite`.
- **Refusals:**
  - a foreign `callbackURL` is refused;
  - a callback with an unknown state redirects on-origin and creates no session cookie or row;
  - a forged session cookie returns 401 from the workspace API, with `no-store`;
  - a cross-origin workspace mutation returns 403;
  - an unknown share token returns 404.
- **Defect found and fixed.** Sign-in started from a foreign origin without cookies was accepted (200), because Better Auth checks the origin only when cookies are present. Every `POST /api/auth/*` now also passes the same-origin check and returns 403 otherwise. A regression test covers foreign and missing origins.
- **Allowlist.** Enforced at user creation, tested through Better Auth's own user-creation path: an unlisted email is rejected and a listed one is created. With the allowlist check disabled, that test fails.
- **Session cookies.** Signed, forged, wrongly signed, expired and revoked session cookies were tested against Better Auth (`auth-session` suite, also on real PostgreSQL).

**Owner verification (interactive): completed.**

The owner ran the interactive check on localhost against the Neon test branch (`pnpm dev:testdb`) after commit `ff97a10` and reported these results:

| Check                                        | Result                                                 |
| -------------------------------------------- | ------------------------------------------------------ |
| GitHub OAuth sign-in                         | Passed                                                 |
| Account recognition and allowlist acceptance | Passed                                                 |
| Session persists after a page refresh        | Passed                                                 |
| Sign-out                                     | Passed                                                 |
| Reauthentication after sign-out              | Passed                                                 |
| `/api/account` after sign-out                | Passed: `signedIn: false`, `user: null`, `usage: null` |

These results are the owner's report of a manual run; no log or recording of that session is stored in the repository. Sign-in with a non-allowlisted GitHub account was not part of the reported run; that path remains covered by the automated allowlist test above. No investigation was queued, so no live AI or search call was made.

## 5. Tenant isolation and security

These behaviours are tested on both the emulator and real PostgreSQL:

- the owner comes from the session only, and client-supplied owner ids are ignored;
- foreign, missing and malformed ids produce byte-identical 404s across status, report, cancel, share list, share creation and deletion;
- the save endpoint is owner-scoped;
- workspace mutations and auth POSTs require the same origin;
- every workspace response is `private, no-store` with `Vary: Cookie`;
- logs never contain input text, report text, share tokens, secrets, session values or emails;
- database TLS verifies certificates.

Mutation checks: removing the owner filter fails four tests, and disabling the allowlist hook fails one.

## 6. Durable jobs and quota accounting

| Behaviour                                                                                                                                                                                              | Result                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Concurrent claims (defect, fixed).** The capacity and all-user allowance checks ran outside the claim transaction. On real PostgreSQL, 12 concurrent claimers claimed 6 jobs against `maxRunning=2`. | Checks and claim now run in one transaction under an advisory lock. With the lock: exactly 2 claimed, and the allowance admits exactly the remaining attempt. Without the lock the test fails (6 claimed).                         |
| **Unconfirmed lease (defect, fixed).** A worker whose heartbeats failed kept running after its lease could have been reclaimed, so two workers could spend quota on one job.                           | The worker now aborts when it cannot confirm its lease for 80% of the lease period. The regression test checks the abort reason and that the attempt stays accounted at its full reservation.                                      |
| Process restarts                                                                                                                                                                                       | Five consecutive simulated process deaths produced 2 executions (`JOB_MAX_ATTEMPTS=2`), 2 ledger rows and an `INTERRUPTED` job. The daily allowance still refused new submissions afterwards. Restarts do not reset durable usage. |
| Crash recovery, fencing, cancellation, partial results, queue deadline, global allowance                                                                                                               | Pass (emulator and real)                                                                                                                                                                                                           |

**Limitations:**

- Execution is not exactly-once.
- A retry restarts the pipeline. Checkpoints record progress for status and accounting only.
- Render's free tier has no always-on worker: queued work waits for the next request.
- Per-IP throttling and the in-process allowance reset on restart. The durable allowances do not.

## 7. Retention policy

Migration 007 adds `investigations.saved_at`.

- **Saved:** kept until the owner deletes the investigation or the account. Only owned investigations can be saved (CHECK constraint).
- **Unsaved:** deleted 7 days after creation (`UNSAVED_RETENTION_DAYS`).
- **Anonymous demo records:** expire after 7 days.
- **Share links:** expire independently (1 to 30 days), can be revoked, and end when their investigation is deleted or expires.
- **Purge rules:**
  - investigations with a queued or running job are never purged;
  - the saved flag is re-checked under a row lock in the deleting transaction;
  - only the owner can save or unsave.
- **Interface:** `POST` and `DELETE /api/workspace/investigations/{id}/save`. The status and list responses now include `saved`, `savedAt` and `expiresAt`, and the minimal UI has Save and Unsave buttons.
- **Backups:** deleted data can persist in Neon's 6-hour restore window and in any manual snapshot (`docs/security.md` §9).

## 8. Defects discovered and corrected

1. **Concurrent claims (P0, quota).** Concurrent claimers could exceed the concurrency and all-user allowance limits. Fixed with a serialized claim transaction; regression test is real-PostgreSQL only.
2. **Heartbeat failure (P0, quota).** A worker continued after heartbeat failures. It now aborts when the lease is unconfirmed; regression test added.
3. **Login CSRF (security).** Cookieless cross-origin `POST /api/auth/*` was accepted. A same-origin check was added; regression test added.
4. **Real-PostgreSQL test factory (test infrastructure).** It ignored the TLS policy and spent dozens of round trips per test. It now uses verified TLS, refuses the production endpoint, uses a shared truncated schema, retries transient connects, and drops its schemas afterwards.
5. **`pnpm migrate` (tooling).** It had no `DATABASE_URL_UNPOOLED` support and no target selection, and could run through the pooler. Now it supports `--target=test|production|production-pooled`, refuses pooled URLs, and retries the first connection.
6. **Acceptance runner (tooling).** Test file arguments were appended to the full list instead of replacing it, so a single-file run took over 30 minutes. Fixed.
7. **Offline memory profiler (pre-existing).** `scripts/test-offline-memory.ts` passed options that no longer exist (`searchResults`, `budgetConfig`). The mock search returned nothing and the budget settings were ignored. Fixed: the profiler now reports 3 sources, a peak RSS of 88 MB, and 83% headroom under the 512 MB limit. These were the two pre-existing script typecheck errors; scripts now typecheck cleanly.
8. **Lease-takeover test race (test).** Made deterministic.

## 9. Required manual owner actions

1. ~~Complete the interactive GitHub sign-in on localhost (§4).~~ Done; results in §4.
2. Confirm the GitHub OAuth app's production callback is `https://<service>.onrender.com/api/auth/callback/github`.
3. When deployment is approved, enter the Render variables (§10) with a production-only `BETTER_AUTH_SECRET`.
4. Optional: move the Render service to the Ohio region to sit next to Neon (us-east-2). This means creating a new service.
5. Review Neon's Terms of Service before any commercial use.

## 10. Render deployment configuration

`render.yaml` now lists the workspace variables. Secrets are marked `sync: false` and hold no values. Details, procedure, startup behaviour and rollback are in `docs/deployment.md` P6.5.

| Variable                                   | Value                                  |
| ------------------------------------------ | -------------------------------------- |
| `DATABASE_URL`                             | Production pooled URL                  |
| `BETTER_AUTH_URL`                          | `https://<service>.onrender.com`       |
| `BETTER_AUTH_SECRET`                       | 32+ random characters, production only |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | From the GitHub OAuth app              |
| `WORKSPACE_ALLOWED_EMAILS`                 | Owner email(s)                         |
| `UNSAVED_RETENTION_DAYS`                   | 7                                      |
| `WORKSPACE_DAILY_ATTEMPTS_PER_USER`        | 5                                      |
| `WORKSPACE_DAILY_ATTEMPTS_GLOBAL`          | 25                                     |
| `JOB_MAX_ATTEMPTS`                         | 2                                      |

- Never set `DATABASE_URL_UNPOOLED` or `TEST_DATABASE_URL` on Render.
- Migrations run off-platform: `pnpm migrate --target=production`.
- No database work happens at startup.
- Rollback: a Render deploy rollback (the additive schema stays compatible), or unset `DATABASE_URL` to return to transient mode.

## 11. Remaining blockers and counts

**Blockers:**

- ~~Interactive OAuth sign-in verification (owner).~~ Completed by the owner (§4).
- Deployment approval.
- Phase 5B evidence-quality blockers (`docs/release-blockers.md`).
- Render-to-Neon cross-region latency has not been measured.

**Counts:**

- Offline suite: 1063 passed, 10 skipped.
- Real PostgreSQL: 96 tests. In the final full run 95 passed and 1 failed; the failing test was then fixed and passed on its own.
- Gates: tests, typecheck, lint, format check and build pass.

**Commit:** local only; the hash is in the completion message and `git log`.
