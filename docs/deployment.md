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
