# Deypth — Production Deployment Guide & Operations Manual

## 1. Overview & Architecture

Deypth is an epistemic verification engine deployed as a single-instance Node.js web application built on Next.js 15 (standalone-compatible), React 19, and PostgreSQL 16. It operates either in persistent mode (when PostgreSQL is connected) or in transient non-persisted mode (using memory-backed execution).

---

## 2. Environment Variables Configuration

| Variable                     | Required | Default                 | Description                                                                                                           |
| ---------------------------- | -------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                   | Yes      | `production`            | Node.js execution environment (`production` / `development` / `test`).                                                |
| `PORT`                       | Optional | `3000`                  | HTTP port on which the web server binds.                                                                              |
| `GEMINI_API_KEY`             | Optional | None                    | Google Gemini API key (e.g. Gemini 3.1 Flash-Lite). Required for live investigations.                                 |
| `GEMINI_MODEL`               | Optional | `gemini-3.1-flash-lite` | Gemini model identifier used for extraction, comparison, and framing.                                                 |
| `SEARCH_PROVIDER`            | Optional | `auto`                  | Search backend: `tavily`, `brave`, `serper`, or `mock`.                                                               |
| `TAVILY_API_KEY`             | Optional | None                    | Tavily search API key (preferred web search provider).                                                                |
| `BRAVE_SEARCH_API_KEY`       | Optional | None                    | Brave Search API key (alternative web search provider).                                                               |
| `SERPER_API_KEY`             | Optional | None                    | Google Serper API key (alternative web search provider).                                                              |
| `DATABASE_URL`               | Optional | None                    | PostgreSQL connection string (`postgresql://user:pass@host:5432/dbname`). If omitted, app operates in transient mode. |
| `DB_MAX_CONNECTIONS`         | Optional | `5`                     | Maximum active pool connections allocated to PostgreSQL.                                                              |
| `DB_SSL`                     | Optional | `false`                 | Set to `true` to enable TLS connection with `rejectUnauthorized: false`.                                              |
| `DEMO_ACCESS_KEY`            | Optional | None                    | When set, restricts POST investigation access to requests providing this access key.                                  |
| `MAX_PROCESS_INVESTIGATIONS` | Optional | `25`                    | Maximum investigation allowance per process lifecycle to guard provider quotas.                                       |
| `TRUST_PROXY_HOPS`           | Optional | `0`                     | Number of trusted reverse-proxy hops for client IP extraction (`x-forwarded-for`).                                    |

---

## 3. Database Setup & Migrations

Deypth requires PostgreSQL 14+ (PostgreSQL 16 recommended).

### A. Dedicated Test / Production Database Provisioning

Run the following SQL commands as a PostgreSQL superuser (`postgres`):

```sql
-- 1. Create a dedicated database for Deypth
CREATE DATABASE deypth_db;

-- 2. Create a restricted application user
CREATE USER deypth_app WITH PASSWORD 'replace_with_strong_password_here';

-- 3. Grant schema ownership and privileges
GRANT ALL PRIVILEGES ON DATABASE deypth_db TO deypth_app;
\c deypth_db
GRANT ALL ON SCHEMA public TO deypth_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO deypth_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO deypth_app;
```

### B. Migration Execution

Run migrations using the root CLI runner:

```bash
# Set database connection string in your environment
export DATABASE_URL="postgresql://deypth_app:replace_with_strong_password_here@localhost:5432/deypth_db"

# Execute idempotent forward migrations (001, 002, 003)
pnpm migrate
```

---

## 4. Single-Instance Hosting Requirements

1. **In-Memory Concurrency & Rate Limiting:**
   - Deypth implements in-process token-bucket rate limiting (`SharedProviderLimiter` / `ProviderBudgetCoordinator`) and an in-memory active investigation concurrency ceiling (maximum 2 simultaneous live pipelines per process).
   - In a multi-instance (horizontally scaled) deployment without Redis, independent instances would each consume provider quota and could exceed upstream Gemini RPM limits (15 RPM / 4 RPM effective safe pacing).
   - Therefore, Deypth is designed and certified for **single-instance container deployment** (e.g. Railway, Render, Fly.io, or dedicated VPS).

2. **Process Lifecycle Quota:**
   - To guard against accidental quota exhaustion under free/tier-1 provider keys, `DEFAULT_MAX_PROCESS_INVESTIGATIONS = 25`.
   - The limit is derived from provider allowances: under Gemini free tier (1,500 requests/day, 15 RPM), each investigation dispatches up to 19 coordinated model requests (with 3 attempts reserved for framing). A single container running up to 25 investigations consumes at most ~475 requests, comfortably within free tier and daily quotas.
   - When 25 investigations have run, the server returns HTTP 429 `GLOBAL_ALLOWANCE_EXHAUSTED` (without a misleading `Retry-After` header, since the quota is process-local and resets only upon process restart).
   - This quota resets upon container/process restart.

---

## 5. Trusted Proxy Configuration & Client IP Identification

Deypth inspects client IP addresses for local rate limiting (maximum 10 requests per 5 minutes per client IP).

### Proxy Policies:

1. **Direct Connection / No Proxy (`TRUST_PROXY_HOPS=0`):**
   - The server inspects the socket remote address directly.
   - Client-provided headers (`X-Forwarded-For`, `X-Real-IP`) are strictly ignored to prevent client IP spoofing.
2. **Reverse Proxy Deployment (`TRUST_PROXY_HOPS=1`):**
   - When deployed behind Cloudflare, Nginx, Railway, or AWS ALB, set `TRUST_PROXY_HOPS=1`.
   - The server strips the rightmost proxy hop and uses the verified client IP.

---

## 6. Cascading Deadlines & HTTP Timeout Requirements

Investigation involves multi-stage web search, HTTPS snapshot retrieval, verbatim span extraction, and document-level framing synthesis. Because network retrieval and LLM reasoning take time, Deypth enforces a strict cascading deadline architecture:

```
Browser Client Timeout:          125 seconds
  └─ Route Handler (maxDuration): 120 seconds
       └─ Service Deadline:       115 seconds
            └─ Core Pipeline:     110 seconds
                 └─ Coordinator:  110 seconds
```

### Reverse Proxy & Ingress Requirements:

- Any upstream reverse proxy (Cloudflare, Nginx, Caddy, AWS ALB) MUST have its request read timeout set to **at least 130 seconds** (`proxy_read_timeout 130s;`).
- Deployments on Vercel Hobby tier (10-second limit) will fail with 504 Gateway Timeout. A long-running Node.js host (Railway, Render, Fly.io, Docker) is required.

---

## 7. Health Endpoint Behavior

`GET /api/health` provides public liveness and readiness monitoring:

- Returns HTTP 200 with minimal telemetry:
  ```json
  {
    "status": "healthy",
    "service": "deypth-web",
    "version": "0.1.0",
    "timestamp": "2026-11-27T17:40:00.000Z",
    "uptimeSeconds": 1420,
    "database": "connected"
  }
  ```
- `database` field accurately reflects verified PostgreSQL connectivity (`connected`, `transient`, or `error`).
- Internal capacity metrics, active concurrency counters, process quotas, and stage deadlines are strictly excluded from public responses to prevent telemetry leakage.
- Responses carry `Cache-Control: no-store, no-cache, must-revalidate`.

---

## 8. Private Report Access & Secret Handling

1. **Report Access Tokens:**
   - Every live investigation generates a 64-character cryptographically random access token (`reportAccessToken`).
   - The SHA-256 hash (`accessTokenHash`) is stored in the database `metadata` JSONB column. Plaintext tokens are never stored in the database.
   - Authorized creators receive the token in the initial POST response.
   - Subsequent retrieval via `GET /api/investigations/[id]` requires either `x-report-access-token: <token>` or `Authorization: Bearer <token>`.
   - Requests without a valid token receive HTTP 401 `UNAUTHORIZED` or HTTP 403 `FORBIDDEN`.
   - Private responses carry `Cache-Control: private, no-store, no-cache, must-revalidate`.
2. **Demonstration Gallery Access:**
   - Curated demonstration reports (`d0000001-...` through `d0000004-...`) are public offline fixtures and bypass token checks.
   - They carry `Cache-Control: public, max-age=3600, stale-while-revalidate=86400`.
3. **Demo Access Key:**
   - Stored in browser `sessionStorage` (cleared on tab close). Never logged or rendered in public bundles.

---

## 9. Known Limitations

1. **Process-Local Quotas:** Process allowances and rolling-window rate limits do not persist across server restarts.
2. **Experimental Framing:** Statement-level contextual framing synthesis is labeled experimental and requires authoritative source excerpts within exposure windows.
3. **Transient Mode:** If `DATABASE_URL` is omitted, Deypth operates in transient mode where completed investigations are returned in the response but not persisted to a database.
