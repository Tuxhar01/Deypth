# Ghostwriter v2 — Interactive Frontend Reference (Step 6B)

_Document version: 2.0.0 — Step 6B: Interactive Investigation Frontend_

This document specifies the user interface and frontend architecture for Ghostwriter v2, implemented using Next.js 15 App Router (`apps/web`).

---

## 1. Overview & Architectural Direction

Ghostwriter v2 is designed as a serious evidence investigation platform, engineered specifically to reconstruct missing context, omitted evidence, and misleading framing with deterministic verification.

Rather than presenting a chatbot or conversational interface, the frontend provides a dedicated investigation workspace:

- **Evidence-First Transparency**: Every quotation displayed is deterministically verified byte-by-byte against an immutable HTTPS snapshot hash.
- **Honest Pipeline Representation**: Synchronous investigation progress is communicated honestly with real elapsed time and pipeline execution phases, with zero simulated or fake progress percentages.
- **Strict Fault Isolation**: Partial upstream provider incidents (e.g. transient model service spikes) and total outages are rendered explicitly; technical errors are never masked as lack of evidence.
- **Accessibility & Contrast**: Built with accessible landmarks (`main`, `header`, `section`, `article`, `blockquote`), live regions (`aria-live="polite"`), high-contrast badges, keyboard shortcuts (`Ctrl+Enter`), and reduced-motion compliance.

---

## 2. Component Architecture

The frontend components are organized under `apps/web/src/components/`:

```
apps/web/src/
├── app/
│   ├── api/
│   │   └── investigations/
│   │       └── route.ts              # Backend API route (POST /api/investigations)
│   ├── globals.css                   # High-contrast, responsive styling & theme variables
│   ├── layout.tsx                    # Root layout with metadata & landmark structure
│   └── page.tsx                      # Main page hosting workspace & context gap principles
├── components/
│   ├── InvestigationWorkspace.tsx    # State coordinator & network lifecycle orchestrator
│   ├── ClaimInput.tsx                # Textarea, char counter, sample button, validation
│   ├── InvestigationProgress.tsx     # Active timer, honest pipeline phase disclosure, abort
│   ├── InvestigationSummary.tsx      # Verdict banner, metrics grid, provenance, summary
│   ├── ClaimAssessmentCard.tsx       # Extracted claim veracity & framing cards
│   ├── EvidenceCitationCard.tsx      # Verified quotation block, safe external link, SHA-256
│   ├── SourceCard.tsx                # Retrieved HTTPS source cards, trust tier, snapshot hash
│   └── InvestigationError.tsx        # Structured error handler (503, 504, 400, network error)
└── lib/
    ├── api-types.ts                  # Zod request, response, citation, source, and error schemas
    ├── env.ts                        # Client & server environment configuration loader
    ├── investigation-service.ts      # Pipeline execution service with timeout guards
    └── status-labels.ts              # Human-readable labels, descriptions, and status metadata
```

---

## 3. User Flow

1. **Claim Submission**:
   - The user enters a statement or circulates a claim in the input textarea (up to 5,000 characters).
   - Alternatively, the user can click "Use NASA sample claim" for immediate testing.
   - Validation ensures empty or whitespace-only inputs cannot be submitted.
   - The user triggers the investigation via the "Start Investigation" button or by pressing `Ctrl+Enter` (or `Cmd+Enter`).

2. **Investigation Activity**:
   - The UI transitions to the loading state (`InvestigationProgress`).
   - A live elapsed timer tracks execution time in seconds.
   - The interface explains the 5 synchronous execution phases:
     `1. Claim Extraction → 2. Source Discovery → 3. HTTPS Snapshots → 4. AI Comparison → 5. Deterministic Verification`
   - If execution approaches 38 seconds, a warning indicates the server's 50-second execution deadline is nearing.
   - A "Cancel Waiting" button allows aborting the browser request.

3. **Result Presentation**:
   - **Completed (`COMPLETED`)**: Displays verified quotations, source titles, safe external links (`target="_blank"` with `rel="noopener noreferrer"`), atomic claim assessments, and cryptographic provenance disclosures.
   - **Partial Technical Errors (`PARTIAL_FAILURE`)**: Displays verified evidence recovered from surviving sources while warning that one or more sources failed due to upstream provider errors.
   - **Insufficient Evidence (`INSUFFICIENT_EVIDENCE`)**: Explicitly clarifies that independent sources did not contain corroborating evidence, reinforcing that absence of evidence is not proof that the statement is false.

4. **Follow-Up Actions**:
   - "Investigate Another Claim": Resets the workspace to the input form, ready for a new statement.
   - "Copy Report Summary": Copies a clean text summary of the investigation to the user's clipboard.

---

## 4. Local Development & Environment Setup

### 4.1 Prerequisites

- Node.js 18+ or 20+
- pnpm 9+ or 10+
- API Keys:
  - `GEMINI_API_KEY`: Google Gemini API key
  - `TAVILY_API_KEY`: Tavily Search API key

### 4.2 Critical Environment Configuration Note

Next.js App Router loads environment variables from the application directory during local execution (`apps/web/.env.local`).

> [!IMPORTANT]
> If credentials exist only in the monorepo root `.env.local`, Next.js may return `CONFIGURATION_ERROR` (HTTP 503) during browser requests.
>
> **Solution**: Ensure your keys are defined in:
> `apps/web/.env.local`
>
> Example `apps/web/.env.local`:
>
> ```env
> GEMINI_API_KEY=your_gemini_api_key_here
> TAVILY_API_KEY=your_tavily_api_key_here
> SEARCH_PROVIDER=tavily
> ```
>
> _Note: Never commit `.env.local` to version control._

### 4.3 Starting the Development Server

```bash
# From workspace root
pnpm --dir apps/web dev
```

The web interface will be available at:
`http://localhost:3000`

### 4.4 Running Quality Gates

```bash
# Typecheck all packages
pnpm typecheck

# Run web test suite
pnpm --filter @ghostwriter/web test

# Lint codebase
pnpm lint

# Verify formatting
pnpm format:check

# Production build
pnpm build
```

---

## 5. Security & Verification Guarantees

1. **Zero Client Secrets**: No provider keys (`GEMINI_API_KEY`, `TAVILY_API_KEY`) are exposed to the client. No keys use `NEXT_PUBLIC_`.
2. **Safe Link Attributes**: All outbound source links enforce `target="_blank"` and `rel="noopener noreferrer"`.
3. **No Unsafe HTML**: Quotations and server summaries are rendered as plain text within standard React JSX, preventing XSS.
4. **Deterministic Integrity**: Quotations are never generated client-side. The UI only renders citations validated with `EXACT_MATCH_VERIFIED` or `NORMALIZED_MATCH_VERIFIED` by the backend.
5. **No Synthetic Ticks**: Loading states reflect the architectural reality of synchronous execution and do not simulate artificial progress.

---

## 6. Known Limitations & Deployment Scope

- **Synchronous Execution Model**: The backend executes search, retrieval, and AI comparison synchronously in a single HTTP request (typically 20–45s). It requires a hosting environment that supports execution durations of at least 60 seconds (such as a Node.js container or serverless function with high timeout limits).
- **In-Process Concurrency Limit**: The backend enforces an in-memory guard (`MAX_CONCURRENT_INVESTIGATIONS = 2`) to protect process memory. Public multi-tenant deployments require distributed queueing and rate limiting.
- **Provider Demand Spikes**: Upstream AI providers (such as Gemini Flash) may return HTTP 503 during peak load. The frontend gracefully surfaces these as retryable upstream incidents rather than corrupted results.
