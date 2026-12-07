# Deypth — Zero-Cost Production Deployment Guide & Operations Manual

## 1. Overview & Zero-Cost Architecture

Deypth is an epistemic verification engine deployed as a single-instance Node.js web application built on Next.js 15, React 19, and TypeScript.

### Mandatory Deployment Constraint: Strictly ₹0 / $0

The application is certified for deployment without purchasing hosting, custom domains, managed databases, or paid API subscriptions:

- **Primary Hosting**: **Render Free Web Service** (Permanent $0/mo, no credit card required).
- **Fallback Hosting**: **Railway Free Trial** (30-day $5 trial credit, no credit card required).
- **Public Ingress**: Platform-provided HTTPS subdomain (`*.onrender.com` or `*.up.railway.app`).
- **Persistence**: **Transient In-Memory Mode** (`DATABASE_URL` unset). Full evidence extraction, snapshot hashing, and UTF-16 span verification execute entirely in memory.
- **AI & Search Providers**: Free-tier Google Gemini (`gemini-3.1-flash-lite`, 15 RPM / 1,500 RPD) and free-tier Google Serper (2,500 free queries) or Tavily (1,000 free searches/mo).
- **Single-Concurrency Rule**: Maximum **1 active live investigation** per instance to protect free compute and memory ceilings.

---

## 2. Complete Environment Variables Specification

| Variable                        | Required         | Default                      | Description                                                                                                                                                                                                                                                                            |
| :------------------------------ | :--------------- | :--------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                      | **Yes**          | `production`                 | Node.js execution environment (`production` / `development` / `test`).                                                                                                                                                                                                                 |
| `PORT`                          | Optional         | `3000` (or platform `$PORT`) | Port on which the HTTP server binds (e.g. 10000 on Render).                                                                                                                                                                                                                            |
| `NEXT_PUBLIC_APP_URL`           | Optional         | `http://localhost:3000`      | Canonical public base URL (e.g. `https://deypth-web.onrender.com`).                                                                                                                                                                                                                    |
| `DEMO_ACCESS_KEY`               | **Yes (Prod)**   | None                         | **Mandatory in production**. Passkey protecting `POST /api/investigations`. Callers provide `x-demo-access-key` header or use the UI modal.                                                                                                                                            |
| `GEMINI_API_KEY`                | **Yes (Live)**   | None                         | Google Gemini API key (Google AI Studio free tier).                                                                                                                                                                                                                                    |
| `GEMINI_MODEL`                  | Optional         | `gemini-3.1-flash-lite`      | Gemini model identifier used for extraction, comparison, and framing.                                                                                                                                                                                                                  |
| `SERPER_API_KEY`                | **Yes (Search)** | None                         | Google Serper API key (primary recommended free search provider: 2,500 free searches).                                                                                                                                                                                                 |
| `TAVILY_API_KEY`                | Optional         | None                         | Tavily search API key (alternative free provider: 1,000 free searches/mo).                                                                                                                                                                                                             |
| `BRAVE_SEARCH_API_KEY`          | Optional         | None                         | Brave search API key (alternative web search provider).                                                                                                                                                                                                                                |
| `MAX_CONCURRENT_INVESTIGATIONS` | Optional         | `1`                          | Maximum simultaneous live investigations admitted per container (Default: `1` for free tier).                                                                                                                                                                                          |
| `MAX_PROCESS_INVESTIGATIONS`    | Optional         | `25`                         | Maximum total investigations allowed for the lifetime of a single container process. Guards upstream provider quota.                                                                                                                                                                   |
| `INVESTIGATION_DEADLINE_MS`     | Optional         | `110000`                     | **Service (hard) deadline** in milliseconds. The pipeline (soft) deadline is this value minus 5s unless `INVESTIGATION_TIMEOUT_MS` is set, so `110000` gives a 110s service and 105s pipeline deadline (code defaults when unset: 115s and 110s). Next.js route `maxDuration` is 120s. |
| `FRAMING_RESERVE_MS`            | Optional         | `30000`                      | Wall-clock tail of the pipeline window reserved for statement framing. Other model requests may not dispatch, wait or retry into it.                                                                                                                                                   |
| `MAX_TOTAL_BUDGET`              | Optional         | `19`                         | Maximum physical HTTP attempts allocated to a single investigation (Default: 19).                                                                                                                                                                                                      |
| `PROTECTED_COMPARISON_BUDGET`   | Optional         | `8`                          | Physical HTTP attempts strictly protected for factual evidence comparisons (Default: 8).                                                                                                                                                                                               |
| `RESERVED_FOR_FRAMING`          | Optional         | `3`                          | Physical HTTP attempts reserved for document-level framing synthesis (Default: 3).                                                                                                                                                                                                     |
| `MAX_RPM`                       | Optional         | `12`                         | Coordinated rolling-window request rate limiter pacing Gemini calls (Default: `12`). Accommodates multi-comparison investigations within the 110s deadline. Operator may adjust to match specific project quotas.                                                                      |
| `COMPARISON_CONCURRENCY`        | Optional         | `2`                          | Maximum concurrent comparison calls to Gemini.                                                                                                                                                                                                                                         |
| `MAX_COMPARISONS_PER_CLAIM`     | Optional         | `4`                          | Maximum source comparisons evaluated per atomic claim.                                                                                                                                                                                                                                 |
| `TRUST_PROXY`                   | Optional         | `false`                      | Set to `true` ONLY behind a verified stripping proxy. Default: `false`.                                                                                                                                                                                                                |
| `TRUSTED_PROXY_HOPS`            | Optional         | `1`                          | Number of trusted reverse-proxy hops for client IP extraction (`x-forwarded-for`).                                                                                                                                                                                                     |
| `DATABASE_URL`                  | Optional         | None                         | PostgreSQL connection string. **Leave unset** for initial zero-cost transient release.                                                                                                                                                                                                 |

---

## 3. Step-by-Step Render Free Web Service Deployment

### Step 1: Generate a Cryptographically Secure Demo Access Key

Run locally in your terminal:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Save this key. It will be configured as `DEMO_ACCESS_KEY` in the Render dashboard.

### Step 2: Create Web Service on Render

1. Log into [Render Dashboard](https://dashboard.render.com/) (sign up with GitHub; **no credit card required**).
2. Click **New +** $\rightarrow$ **Web Service**.
3. Select **Build and deploy from a Git repository** and connect your Deypth repository.
4. Configure service settings:
   - **Name**: `deypth-web`
   - **Region**: `Oregon (US West)` or nearest region.
   - **Branch**: `master`
   - **Root Directory**: (Leave blank — repository root).
   - **Runtime**: `Node`
   - **Build Command**: `corepack disable && npm install -g pnpm@12.21.0 && pnpm install --frozen-lockfile --prod=false && pnpm --filter @ghostwriter/web build`
   - **Start Command**: `pnpm --filter @ghostwriter/web start`
   - **Instance Type**: **Free** (512 MB RAM, 0.1 CPU, $0/month).

### Step 3: Configure Environment Variables

Under the **Environment Variables** section, configure:

**Required Secrets & Production Authorization (sync: false in render.yaml)**:

- `DEMO_ACCESS_KEY`: _(paste the 64-character hex key generated in Step 1 — mandatory in production)_
- `GEMINI_API_KEY`: _(paste your Google AI Studio API key)_
- `SERPER_API_KEY`: _(paste your Serper API key; or set `TAVILY_API_KEY`)_

**Runtime & Build Configuration (pre-configured in render.yaml)**:

- `NODE_VERSION`: `22.17.0`
- `NODE_ENV`: `production`
- `GEMINI_MODEL`: `gemini-3.1-flash-lite`
- `MAX_CONCURRENT_INVESTIGATIONS`: `1`
- `MAX_PROCESS_INVESTIGATIONS`: `25`
- `INVESTIGATION_DEADLINE_MS`: `110000`
- `MAX_TOTAL_BUDGET`: `19`
- `PROTECTED_COMPARISON_BUDGET`: `8`
- `RESERVED_FOR_FRAMING`: `3`
- `TRUST_PROXY`: `false`
- `TRUSTED_PROXY_HOPS`: `1`

_(Note: `MAX_RPM` defaults to `12` in runtime configuration, allowing about 21 calls across the 105s pipeline deadline and preventing rolling-window comparison starvation. Only override `MAX_RPM` if your Gemini API key has a specific non-standard quota allowance. Do NOT set `DATABASE_URL`; leave it omitted to enable zero-cost transient mode)._

### Step 4: Deploy and Verify

Click **Create Web Service**. Render's build pipeline (providing 8 GB RAM) will install dependencies and compile Next.js.

---

## 4. Post-Deployment Verification & Smoke Tests

Once Render marks the service **Live** at `https://<service-name>.onrender.com`:

### 1. Health Endpoint Smoke Check

```bash
curl -i https://<service-name>.onrender.com/api/health
```

**Expected Response**:

- HTTP `200 OK`
- Body: `{"status":"healthy","service":"deypth-web","version":"0.1.0","uptimeSeconds":...,"database":"transient"}`

### 2. Unauthorized Investigation Rejection Test

```bash
curl -i -X POST https://<service-name>.onrender.com/api/investigations \
  -H "Content-Type: application/json" \
  -d '{"text":"The Apollo 11 mission landed humans on the Moon in July 1969."}'
```

**Expected Response**:

- HTTP `401 Unauthorized`
- Body: `{"error":"DEMO_ACCESS_REQUIRED","message":"A valid demo access key is required to use this service.","requestId":"..."}`
- **Security Guarantee**: Verifies that unauthorized requests are blocked before consuming any Gemini or search quota.

### 3. Authorized Investigation Smoke Check

```bash
curl -i -X POST https://<service-name>.onrender.com/api/investigations \
  -H "Content-Type: application/json" \
  -H "x-demo-access-key: YOUR_DEMO_ACCESS_KEY" \
  -d '{"text":"The Apollo 11 mission landed humans on the Moon in July 1969."}'
```

**Expected Response**:

- HTTP `200 OK`
- Body contains verified claims, exact-match citations with SHA-256 snapshot hashes, and factual status.

---

## 5. Free-Tier Operational Policies & Behaviors

### A. Inactivity Spin-Down & Cold Starts

- Render Free instances **sleep after 15 minutes of inactivity**.
- The first visitor after sleep will experience a **30–50 second cold start** while Render spins up the container.
- Once the page loads in the browser, the container is active. Live investigations submitted from the active tab execute immediately without cold-start latency.

### B. In-Memory Quota & Counter Reset

- Process allowances (`MAX_PROCESS_INVESTIGATIONS=25`) and IP rate limits (`10 reqs / 5 min`) are stored in container memory.
- When Render restarts or spins down the container due to inactivity, these in-memory counters reset.
- This is a defense-in-depth safety ceiling to guard upstream free keys, not a persistent billing system.

### C. Monthly Free Quota Monitoring

- Google Gemini Free: 15 RPM, 1,500 requests/day.
- Google Serper Free: 2,500 total queries.
- Render Free Bandwidth: 100 GB/month.
- To prevent unexpected service suspension, monitor usage in your respective provider dashboards.
- **Strictly ₹0 Prohibition**: Under no circumstances should automatic paid upgrades or billing credit cards be added to hosting or provider accounts.

---

## 6. Fallback Environment: Railway Free Trial

If Render Free is unavailable, deploy to Railway Free Trial:

1. Log into [Railway.app](https://railway.app/) (**no credit card required** for initial 30-day $5 credit).
2. Click **New Project** $\rightarrow$ **Deploy from GitHub repo**.
3. Railway automatically detects `pnpm` and Next.js via Nixpacks.
4. Set the exact same environment variables in the Railway dashboard.
5. Railway provisions an automatic `*.up.railway.app` HTTPS domain.
6. _Limitation_: Railway trial credits expire after 30 days.

---

## 7. Rollback & Troubleshooting Procedures

### A. Deployment Rollback

- In Render Dashboard: navigate to **Deploys** tab $\rightarrow$ select the previous successful build $\rightarrow$ click **Rollback to this deploy**.
- In Git: revert changes on `master` and push to trigger automated redeployment:
  ```bash
  git revert HEAD
  git push origin master
  ```

### B. Troubleshooting Common Issues

1. **HTTP 503 `CONFIGURATION_ERROR`**:
   - Cause: `DEMO_ACCESS_KEY`, `GEMINI_API_KEY`, or search key is missing in the Render dashboard.
   - Solution: Verify that all required environment variables are set in Render Dashboard $\rightarrow$ Environment.
2. **HTTP 503 `SERVER_BUSY`**:
   - Cause: Another live investigation is currently running (`MAX_CONCURRENT_INVESTIGATIONS=1`).
   - Solution: Wait 15–30 seconds and retry.
3. **HTTP 429 `GLOBAL_ALLOWANCE_EXHAUSTED`**:
   - Cause: The container has reached 25 total investigations.
   - Solution: In Render Dashboard, click **Manual Deploy** $\rightarrow$ **Restart Service** to reset the allowance.

## Phase 5B environment

See `.env.example` for the full list. New variables are all optional: `SEARCH_FAILOVER`, `*_MONTHLY_LIMIT`, `LLM_ROUTER_ENABLED`, `GEMINI_FALLBACK_MODELS`, `CLOUDFLARE_*`, `GROQ_*`, `OPENROUTER_*`, `LLM_QUALIFICATION_FILE`, `CONFIDENTIAL_ROUTING_ENABLED`, `PASSAGE_MODE`, `PASSAGE_MAX_CHARS`. The deadline envelope is unchanged. With two or more search keys set (production has Serper and Tavily), search failover turns on at the next deploy. Set `SEARCH_FAILOVER=off` to keep a single provider.

## Phase 6: persistence, sign-in and durable jobs

Nothing in this section is active until the owner configures it. Without `DATABASE_URL` the service stays in transient mode exactly as before. Without the authentication settings, `/workspace` reports "not configured" and every `/api/workspace/*` route returns `503 WORKSPACE_NOT_CONFIGURED`. The public demo is unchanged in both cases. `render.yaml` was not changed.

### P6.1 Database choice: Neon free plan

Evaluated against Neon's official documentation (December 2026):

| Item               | Neon Free plan                                                                                                    |
| ------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Price              | $0/month, no time limit, no card required                                                                         |
| Compute            | 100 CU-hours per project per month; scales to zero after 5 minutes idle (cannot be disabled); autoscaling to 2 CU |
| Storage            | 1 GB per project (20 GB across projects). Writes that would grow storage fail above the cap; data is not deleted  |
| Egress             | 5 GB per project per month; compute is suspended until the next month when exceeded                               |
| Connections        | 0.25 CU: 112 `max_connections` (105 usable). Pooler (PgBouncer, transaction mode) accepts 10,000 clients          |
| History and backup | 6-hour instant restore window (capped at 1 GB of changes); 1 manual snapshot                                      |
| Cold start         | Resumes in a few hundred milliseconds after scale-to-zero                                                         |
| Use                | Described as for prototypes, side projects and small teams                                                        |

Sources: [free plan limits](https://neon.com/faqs/free-plan-limits-and-quotas), [plans](https://neon.com/docs/introduction/plans), [connection pooling](https://neon.com/docs/connect/connection-pooling). Content was rephrased for compliance with licensing restrictions.

Implications for Deypth:

- **Scale-to-zero suits this workload.** A low-traffic app consumes CU-hours only while queries run, and the first query after idle adds latency.
- **Use the pooled connection string** (`-pooler` host) for the application. Transaction-mode pooling forbids session state; the application uses none. The migration runner's lock is transaction-scoped.
- **Use the direct string for migrations** (`MIGRATION_DATABASE_URL`) and `pg_dump`, as Neon recommends.
- **Storage is the binding limit.** The fetcher caps each source snapshot at 1 MB. A typical article snapshot is tens of kilobytes, but an investigation with several large sources can reach several megabytes. 1 GB therefore holds somewhere between a few hundred and a few thousand investigations; this was not measured. Retention (90 days by default) bounds growth. When storage is full, new investigations fail to persist and their jobs end `FAILED` with `PERSISTENCE_FAILED`.
- **Backups are short.** The 6-hour restore window is not a backup strategy. Take a manual snapshot or `pg_dump` before migrations.
- **Not reviewed:** Neon's full Terms of Service, including any commercial-use clauses. The owner should review them before commercial use.
- **Render Postgres free is not suitable.** Free Render databases expire 30 days after creation and have no backups ([Render free tier](https://render.com/docs/free)).

The code uses only standard PostgreSQL through `pg`. Any PostgreSQL 14+ service with verified TLS works.

### P6.2 What Render's free tier allows

From [Render's free tier documentation](https://render.com/docs/free) (rephrased):

- **Spin-down.** A free web service stops after 15 minutes without inbound traffic and takes about a minute to start again.
- **Restarts.** Render may restart a free service at any time.
- **Ephemeral filesystem.** Local files are lost on restart, redeploy and spin-down.
- **Hours.** 750 free instance hours per month.
- **Single instance.** There is no scaling, no one-off jobs and no shell.
- **Outbound traffic.** Render may suspend a free service that initiates unusually high outbound traffic.

Design consequences:

- **No always-on worker, no keepalive pings.** Jobs are processed by the web process itself, triggered by requests. Every workspace request (submit, list, status poll) calls `drain()`. Drain recovers expired leases, claims runnable jobs up to `MAX_CONCURRENT_INVESTIGATIONS` (shared with the demo endpoint) and runs them after the response is sent.
- **Queued work waits for traffic.** If the process stops, a queued job waits until the next request reaches a running instance. The browser polls every 4 seconds while it has active jobs, which keeps that delay short while someone is watching. A job nobody returns to fails with `QUEUE_DEADLINE_EXCEEDED` once its 15-minute deadline passes, at the next drain.
- **Interrupted attempts.** If the process stops mid-attempt (restart, redeploy, suspension), the 30-second lease expires. The next drain requeues the job if attempts remain (`JOB_MAX_ATTEMPTS=2`) and the deadline has not passed, and otherwise marks it `INTERRUPTED`. The lost attempt's provider usage stays accounted at its full reservation.
- **Durable allowances.** Per-user and all-user allowances live in the database, so they survive restarts, unlike the in-memory process allowance.
- **Serialized claims.** The capacity check, the all-user allowance check and the claim run in one transaction under a PostgreSQL advisory lock, so concurrent workers or overlapping processes (for example the old and new instance during a redeploy) cannot overshoot `MAX_CONCURRENT_INVESTIGATIONS` or the allowance. Acceptance testing on real PostgreSQL showed 6 claims against a limit of 2 without the lock and exactly 2 with it.
- **Unconfirmed leases stop work.** If heartbeats fail (database unreachable) for 80% of the lease, the worker aborts its attempt, because the lease may already have been reclaimed. Two workers therefore do not keep spending provider quota on one job.
- **Bounded repetition.** Each job runs at most `JOB_MAX_ATTEMPTS` attempts (default 2, maximum 5), however many times the process restarts. Every attempt stays in the durable ledger, and restarts do not reset per-user or all-user usage. Acceptance testing simulated five consecutive process deaths: two executions, two ledger rows, job `INTERRUPTED`, further submissions refused by the daily allowance.
- **Single instance.** Per-IP throttling and the process allowance stay in memory and reset on restart. The durable allowances above do not.

Guarantees:

| Guarantee                                                          | Holds?                                                                                                                                   |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| A submitted job is recorded durably before the response            | Yes (one transaction)                                                                                                                    |
| Duplicate submissions with the same Idempotency-Key create one job | Yes (unique constraint, per-owner lock)                                                                                                  |
| At most one worker holds a job's lease at a time                   | Yes (compare-and-set claim, fencing token)                                                                                               |
| A worker that lost its lease cannot write results                  | Yes (every write is conditioned on the lease token)                                                                                      |
| Dispatch intent is committed before any provider call              | Yes (ledger row in the claim transaction)                                                                                                |
| A report is never half-written                                     | Yes (evidence, report, job completion and ledger in one transaction)                                                                     |
| Exactly-once execution                                             | **No.** A crash after provider calls and before completion leads to a retry that repeats those calls. They are accounted conservatively. |
| A queued job runs without further traffic after a restart          | **No.** It waits for the next request.                                                                                                   |
| Resume from a checkpoint                                           | **No.** Checkpoints record progress for status and accounting. A retry restarts the pipeline, because stage outputs are held in memory.  |

### P6.3 Current state (December 6, 2026)

- Neon project with a production branch and an isolated test branch (same project, distinct branches, PostgreSQL 18.7, verified TLS on both). `pnpm db:identity` reports this with hashed fingerprints.
- Migrations 001 to 007 applied to the test branch and then to production through the direct endpoint; `pnpm migrate --target=production --verify` and `--target=production-pooled --verify` both report all checksums matching. Production holds schema only, no data.
- GitHub OAuth app, Better Auth secret and allowlist are configured locally in `apps/web/.env.local` (gitignored). `pnpm env:check` verifies them without printing values.
- Nothing is configured on Render yet, and nothing has been deployed.

### P6.4 Local acceptance

- `pnpm env:check`: presence, URL shapes (pooled vs direct, TLS mode, endpoint fingerprints), auth URL vs port, allowlist format, provider keys. Root scripts and Vitest do not load `.env` files; scripts load `apps/web/.env.local` through `@next/env`, exactly as Next.js does.
- `pnpm test:real-postgres`: the acceptance suites against the test branch (see `docs/database.md` §10).
- `pnpm dev:testdb`: `next dev` on `PORT` with `DATABASE_URL` replaced by `TEST_DATABASE_URL`, so local sign-in never touches production.
- `pnpm exec tsx scripts/auth-acceptance.ts`: automated checks against the running local server, up to the GitHub redirect.

### P6.5 Render configuration (prepared, not applied)

`render.yaml` lists every variable name. Variables marked `sync: false` must be entered in the Render dashboard; values are never committed. For an existing service, Render does not copy `sync: false` values from the blueprint, so enter them manually under Environment.

| Variable                                                               | Value                                                              | Notes                                                              |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `DATABASE_URL`                                                         | Neon production **pooled** URL (`-pooler` host, `sslmode=require`) | Unset = transient mode                                             |
| `BETTER_AUTH_URL`                                                      | `https://<service>.onrender.com`                                   | Must match the GitHub OAuth app's production callback origin       |
| `BETTER_AUTH_SECRET`                                                   | 32+ random characters                                              | Use a different secret from local development                      |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`                             | From the GitHub OAuth app                                          | Callback `https://<service>.onrender.com/api/auth/callback/github` |
| `WORKSPACE_ALLOWED_EMAILS`                                             | Owner email(s), comma-separated                                    | Required in production (or `WORKSPACE_OPEN_SIGNUP=true`)           |
| `NEXT_PUBLIC_APP_URL`                                                  | Same origin as `BETTER_AUTH_URL`                                   |                                                                    |
| `UNSAVED_RETENTION_DAYS`                                               | `7`                                                                | Saved investigations never expire                                  |
| `WORKSPACE_DAILY_ATTEMPTS_PER_USER`, `WORKSPACE_DAILY_ATTEMPTS_GLOBAL` | `5`, `25`                                                          | Durable allowances                                                 |
| `JOB_MAX_ATTEMPTS`                                                     | `2`                                                                |                                                                    |
| `CONFIDENTIAL_ROUTING_ENABLED`                                         | unset                                                              | Must stay off                                                      |

Do not set `DATABASE_URL_UNPOOLED` or `TEST_DATABASE_URL` on Render. Migrations run from a trusted machine, and tests never run in production.

**Region.** The Render service is in Oregon and the Neon project is in AWS us-east-2 (Ohio). Every query crosses the continent (roughly 50 to 70 ms per round trip), and a report write is about a hundred statements, so persisting a report adds several seconds. This was not measured on Render. Moving the web service to Render's Ohio region would cut it; a region change means creating a new Render service.

**Deployment procedure (when approved):**

1. `pnpm migrate --target=production --verify` (must say all checksums match; apply pending migrations with `--target=production` only after they passed on the test branch).
2. Set the variables above in the Render dashboard.
3. Push and let Render build. The start command is unchanged (`pnpm --filter @ghostwriter/web start`). The app does not run migrations on start; with a database it connects lazily on first use.
4. Check `/api/health`: `"database": "connected"` and the expected `commit`.
5. Owner smoke test in a browser (live AI and search calls; run only when intended): sign in at `/workspace`, queue one statement, watch the stages, open the report, save it, create and open a share link, revoke it, delete the investigation.

**Startup behaviour.** No database work happens at boot. The first workspace request opens the pool (5 connections at most) and triggers a drain, which recovers expired leases and may run the retention purge (at most hourly). Neon may take a moment to wake from scale-to-zero; the pool's 10-second connection timeout covers that.

**Rollback.**

- _Application:_ use Render's rollback to a previous deploy (free services keep the two most recent). Migrations 004 to 007 are additive, so the previous build keeps working against the new schema.
- _Persistence off:_ unset `DATABASE_URL` and redeploy or restart; the service returns to transient mode and stored data stays in Neon.
- _Auth off:_ unset `BETTER_AUTH_SECRET` (or the GitHub variables); `/workspace` then reports "not configured".
- _Schema:_ see `docs/database.md` §5.3 (destructive, backup first).

To turn persistence off again at any time, unset `DATABASE_URL`.
