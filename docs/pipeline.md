# Ghostwriter v2 — Investigation Pipeline & Provider Architecture (Step 5A)

## 1. Executive Summary

Step 5A delivers Ghostwriter's first working, text-only investigation pipeline using real AI and web search providers.

Given an unverified statement or excerpt, Ghostwriter:

1. Deconstructs the statement into atomic, falsifiable claims.
2. Formulates neutral search queries and discovers external candidate sources.
3. Retrieves source text under strict Server-Side Request Forgery (SSRF) and size boundaries.
4. Generates immutable cryptographic snapshots (SHA-256) of retrieved content.
5. Employs the LLM strictly as an untrusted proposal engine to extract candidate evidence quotations.
6. Deterministically verifies candidate spans against stored snapshots, calculating exact UTF-16 character offsets.
7. Enforces claim-source comparisons through the `ComparisonEnforcementEngine`, ensuring unverified quotations can never drive factual verdicts.
8. Reconstructs a complete, typed `InvestigationReport` with verified citations and explicit uncertainty indicators.
9. Automatically persists the investigation, documents, claims, evidence, snapshots, verifications, comparisons, and pipeline telemetry when PostgreSQL is configured, or runs in an explicitly labeled nonpersistent transient mode (`persisted: false`).

---

## 2. 10-Stage Pipeline Architecture

```mermaid
flowchart TD
    A["1. Input Ingestion<br/>(Text / SHA-256)"] --> B["2. Claim Extraction<br/>(Atomic Claims & Offsets)"]
    B --> C["3. Claim Relationships<br/>(Supports / Qualifies / Contradicts)"]
    C --> D["4. Source Discovery<br/>(Search Engines & SSRF Pre-Filter)"]
    D --> E["5. Evidence Collection<br/>(Safe Fetch, DNS Guard, Snapshots)"]
    E --> F["6. Source Quality & Lineage<br/>(Trust Tiers & Domain Verification)"]
    F --> G["7. Claim-Source Comparison<br/>(Proposed Quotes & Divergence Notes)"]
    G --> H["8. Missing Context Detection<br/>(5-Taxonomy Gap Identification)"]
    H --> I["9. Deterministic Verification<br/>(UTF-16 Matching & Citation Certification)"]
    I --> J["10. Report Reconstruction<br/>(Audit Summary & State Integrity)"]
    J --> K{"PostgreSQL Configured?"}
    K -- "Yes" --> L["Persist via PgDatabaseClient<br/>(persisted: true)"]
    K -- "No" --> M["Transient Development Mode<br/>(persisted: false)"]
```

---

## 3. Provider Architecture

### 3.1 Google Gemini LLM Provider (`GeminiLLMProvider`)

- **Adapter**: `packages/providers/src/gemini-provider.ts`
- **Default Model**: `gemini-2.0-flash`
- **Authentication**: `GEMINI_API_KEY` environment variable.
- **Structured Output**: Uses Gemini's native `responseMimeType: "application/json"` combined with explicit JSON schema prompts, defensive markdown codeblock stripping, and Zod runtime parsing.
- **Fault Tolerance**: Explicit classification of retryable server errors (HTTP 5xx, timeouts) vs permanent client errors (HTTP 401/403, 400). HTTP 429 raises `GeminiRateLimitError` (`isRetryable: true`).

### 3.2 Web Search Provider Adapters (`createSearchProvider`)

- **Adapter**: `packages/providers/src/search-provider.ts`
- **Supported Providers**:
  - `BraveSearchProvider`: Authenticated via `BRAVE_SEARCH_API_KEY` (`X-Subscription-Token` header).
  - `TavilySearchProvider`: Authenticated via `TAVILY_API_KEY`.
  - `SerperSearchProvider`: Authenticated via `SERPER_API_KEY`.
- **Auto-Detection**: `createSearchProvider()` detects which search API key is configured in the environment.

### 3.3 Deterministic Mock Providers (`MockLLMProvider`, `MockSearchProvider`, `MockContentFetchProvider`)

- **Location**: `packages/providers/src/mock-providers.ts`
- **Purpose**: Enables 100% offline development, reproducible testing, zero token expenditure, and deterministic CI/CD verification without external network dependency.

---

## 4. Secure Web Retrieval & Multi-Layer SSRF Defense

Ghostwriter implements server-side content retrieval with strict SSRF boundaries:

```mermaid
flowchart TD
    URL["Candidate URL"] --> C1{"Protocol is HTTP/HTTPS?"}
    C1 -- No --> R1["Reject: Disallowed Protocol"]
    C1 -- Yes --> C2{"String Hostname Forbidden?<br/>(localhost, .internal, etc.)"}
    C2 -- Yes --> R2["Reject: Forbidden Hostname"]
    C2 -- No --> C3{"Direct IPv4 in Private/Metadata?<br/>(127/8, 10/8, 169.254/16, etc.)"}
    C3 -- Yes --> R3["Reject: Private IP String"]
    C3 -- No --> C4["DNS Resolution Pre-Lookup<br/>(dns.promises.lookup)"]
    C4 --> C5{"Resolved IP Private or Reserved?<br/>(Anti-DNS Rebinding)"}
    C5 -- Yes --> R4["Reject: Prohibited Resolved IP"]
    C5 -- No --> FETCH["Execute HTTP Request<br/>(redirect: 'manual')"]
    FETCH --> REDIR{"HTTP 3xx Redirect?"}
    REDIR -- Yes --> C6{"Redirect Count <= 3?"}
    C6 -- No --> R5["Reject: Max Redirects Exceeded"]
    C6 -- Yes --> URL2["Loop to Validate Redirect Destination"]
    REDIR -- No --> BODY["Validate Content-Type & Size Limit"]
    BODY --> SNAP["Extract Text & Compute SHA-256 Snapshot"]
```

1. **Protocol & Hostname Check**: Rejects all non-HTTP/HTTPS protocols and loopback identifiers.
2. **Direct IP Check**: Rejects IPv4 addresses in 127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16 (AWS/GCP metadata), 100.64.0.0/10 (CGNAT), 0.0.0.0/8, and IPv6 loopback (`::1`), link-local (`fe80::/10`), unique-local (`fc00::/7`).
3. **Anti-DNS-Rebinding Pre-Lookup**: Resolves target hostnames using `dns.promises.lookup` and inspects every resolved IP before establishing an HTTP socket connection.
4. **Manual Redirect Inspection**: Disables automatic redirect following. Every `Location` header is resolved and independently audited through the full SSRF boundary before following (up to 3 hops).
5. **Content-Type & Size Boundaries**: Permits only text-based payloads (`text/html`, `text/plain`, `application/json`, `application/xhtml+xml`); instantly aborts binary streams (`application/zip`, images, videos). Limits content body size (default 2MB).
6. **Immutable Snapshot Generation**: HTML is converted to clean text, stripped of script/style elements, and cryptographically hashed with SHA-256.

---

## 5. Anti-Hallucination Evidence Verification Engine

Ghostwriter enforces an uncompromised barrier between AI proposals and authoritative facts:

1. **LLM Proposes, Determinism Decides**: The language model only suggests candidate quotes.
2. **Deterministic Span Locator**: `findAllExactOccurrences` and `findAllNormalizedOccurrences` locate the proposal in the raw source snapshot text.
3. **Cryptographic Certification**: An `EvidenceSpan` is accepted if and only if its character slice exactly matches the snapshot text and its computed SHA-256 hash matches the span hash.
4. **Hallucination Rejection**: Any quote fabricated or paraphrased by the model fails span location and is rejected.
5. **Enforcement Boundary**: `ComparisonEnforcementEngine` withdraws factual and framing judgments to `UNVERIFIABLE` and `UNDETERMINED` whenever a comparison lacks verified evidence spans.

---

## 6. CLI Execution

The CLI entry point is available via `pnpm investigate`:

```bash
# Investigate a factual statement in offline mock mode:
pnpm investigate "The Eiffel Tower was moved to Tokyo in 1985" --mock

# Investigate a true statement in offline mock mode:
pnpm investigate "The Eiffel Tower is located in Paris, France" --mock

# Output structured JSON:
pnpm investigate "The Eiffel Tower was moved to Tokyo in 1985" --mock --json

# Run with live providers (requires environment keys):
export GEMINI_API_KEY="your-gemini-key"
export BRAVE_SEARCH_API_KEY="your-brave-key"
pnpm investigate "The James Webb Space Telescope launched on December 25, 2021"
```

---

## 7. PostgreSQL Persistence & Production Validation Notice

### 7.1 Transient vs Persistent Execution

- **Transient Development Mode (`persisted: false`)**: Triggered when `DATABASE_URL` is omitted. Investigations run in-memory, returning the full typed report without persisting or faking database records.
- **PostgreSQL Persistence (`persisted: true`)**: Triggered when `DATABASE_URL` is configured. Connects to PostgreSQL, runs migrations via `MigrationRunner`, and persists the investigation, input document, claims, evidence sources, snapshots, spans, deterministic verification records, citations, comparisons, context gaps, and pipeline telemetry.

### 7.2 Real PostgreSQL Validation Notice

> [!IMPORTANT]
> Ghostwriter's database test suite runs against `pg-mem` by default for fast, zero-dependency offline testing. However, `pg-mem` does not emulate foreign key checks with composite unique constraints across tables or PostgreSQL server-side procedural constraints.
>
> **Production Validation Command**:
> To run the test suite against a real PostgreSQL instance:
>
> ```bash
> DATABASE_URL="postgresql://postgres:postgres@localhost:5432/ghostwriter_test" pnpm test:postgres
> ```
>
> Relational integrity guarantees must be verified against real PostgreSQL prior to production deployment.

---

## 8. Phase 7: document inputs

The pipeline itself is unchanged. Phase 7 changes only what text reaches it and what happens to the result before formatting:

- **Input.** For a document submission, `rawContent` is the investigation scope: the user-selected blocks of a verified `NormalizedDocument`, joined by a blank line, at most 5,000 characters. Plain text submissions are unchanged.
- **Claim locations.** Claim extraction already locates each claim's quote verbatim in the input (`claim.span`). `mapClaimRegions` (web layer) maps that span through the scope's segment map to blocks, pages and boxes.
- **Input extraction policy.** `applyInputExtractionPolicy` runs on the pipeline result before `formatFrontendResponse`. Claims that overlap, or cannot be located in, uncorrected low-confidence OCR text lose a definitive verdict (`UNVERIFIABLE`, `INPUT_EXTRACTION_UNCERTAIN`), and their deciding citation roles become `ELIGIBLE_NOT_DECISIVE`. The status is then derived as usual. The policy never adds a conclusion and does not touch `policy/evidence-policy.ts`.
- **No new external calls.** Extraction, URL preview and region mapping make no model or search request and use no investigation budget. The URL preview's fetch goes through `SafeContentFetchProvider` with its own 15-second deadline and the request's `AbortSignal`.

---

## 9. Phase 8: analysis modules

- **Pipeline stages are unchanged.**
  - The comparison stage now also records `proposedStance` (the model's raw stance) and `stanceGateReasons` (the deterministic gate's reasons). These are additive and model text is never parsed.
  - `detectDependenceSignals` accepts an optional shingle cache. It speeds up comparisons and gives identical results.
- **Numerical precision.** `extractStatedQuantities` assigns a `precisionClass`. A round count with no precision marker cannot agree with a nearby figure through an assumed rounding interval; the result is `PRECISION_INSUFFICIENT`. Measurements keep conventional rounding.
- **Lens** runs after the input-extraction policy and before status-preserving formatting. It never changes verdicts or status.
- **Challenge** is a separate method, not a stage. It reuses discovery templates, collection, quality analysis, comparison, span verification and `assessFactualEvidence`. Details: `docs/phase-8-acceptance-report.md`; decisions: `docs/phase-8-specification.md`.
