# Ghostwriter v2 — Architectural Specification

## 1. System Vision & Objective

Ghostwriter v2 is an investigative platform engineered to detect and expose **contextual distortion**. Traditional automated fact-checkers rely on atomic binary labeling ("True", "False", "Mostly True"). This approach fails when circulating content uses technically accurate numbers or quotes while omitting the contextual boundaries that give them meaning.

Ghostwriter addresses this through **Missing Context Detection**, identifying what was excluded, stripped, or framed out.

---

## 2. The Five Context-Gap Taxonomies

Ghostwriter models omissions under five primary categories:

```mermaid
graph TD
    Root["Context-Gap Taxonomies"]
    Root --> C1["1. Missing Qualifiers"]
    Root --> C2["2. Omitted Time Periods"]
    Root --> C3["3. Changed Denominators"]
    Root --> C4["4. Selective Cropping"]
    Root --> C5["5. Missing Surrounding Text"]

    C1 --- D1["Conditions, sample bounds, confidence intervals"]
    C2 --- D2["Historical baselines, outdated statistics, seasonality"]
    C3 --- D3["Shifting base populations, absolute vs percentage"]
    C4 --- D4["Cropped charts, omitted legend/axes, clipped frames"]
    C5 --- D5["Truncated statements, preceding 'if' clauses"]
```

1. **Missing Qualifiers**: Statements stripped of conditional clauses, sample restrictions, error margins, or regional limitations (e.g., claiming "Drug X increases risk by 300%" while omitting "in mice administered 500x human clinical doses").
2. **Omitted Time Periods**: Omitting historical context, comparing non-comparable timeframes, or circulating outdated statistics as current breaking news.
3. **Changed Denominators**: Misrepresenting statistical ratios by shifting the denominator (e.g., reporting raw numerator spikes during exponential population testing without per-capita normalization).
4. **Selective Cropping**: Cropping visual graphs, tables, or charts to eliminate counter-trends, adjusted baselines, or explanatory footnotes.
5. **Missing Surrounding Text**: Quoting an individual out of context by removing immediate antecedent or consequent qualifiers (e.g., quoting "We will raise taxes" while truncating "...if and only if inflation exceeds 10%").

---

## 3. End-to-End Investigation Pipeline

The target Ghostwriter processing pipeline is structured into 10 deterministic and AI-assisted stages with explicit input/output contracts:

```mermaid
sequenceDiagram
    autonumber
    actor User as Investigator / Client
    participant API as Pipeline Orchestrator
    participant Extract as Claim Extraction & Graph
    participant Disc as Source Discovery
    participant Collect as Evidence Collector & SSRF Guard
    participant Quality as Lineage & Quality Analyzer
    participant Comp as Claim-Source Comparator
    participant Detect as Missing Context Detector
    participant Verifier as Deterministic Verifier
    participant Store as Repository / Database

    User->>API: 1. Input Ingestion (Text, URL, Screenshot)
    API->>Extract: 2. Claim Extraction & Offsets
    Extract-->>API: Claims (Factual vs Framing Status)
    API->>Extract: 3. Claim Relationship Graph
    Extract-->>API: Directed Claim Edges (Supports, Qualifies, Contradicts)
    API->>Disc: 4. Source Discovery
    Disc-->>API: Ranked Candidate URLs
    API->>Collect: 5. Evidence Collection (with strict SSRF boundaries)
    Collect-->>API: Raw Snapshots & Content Hashes
    API->>Quality: 6. Source Quality & Lineage Analysis
    Quality-->>API: Lineage Records, Circularity Checks & Trust Tiers
    API->>Comp: 7. Claim-Source Comparison
    Comp-->>API: Matched Spans & Semantic Divergences
    API->>Detect: 8. Missing Context Detection
    Detect-->>API: 5-Taxonomy Context Gaps & Severity
    API->>Verifier: 9. Deterministic Verification
    Verifier-->>API: Exact Substring & SHA-256 Citations
    API->>Store: 10. Report Reconstruction
    API-->>User: Investigation Report (with Verified Evidence Citations)
```

### Stage Details and Invariants

1. **Input Ingestion**: Ingests raw text, URLs, or image screenshots; produces an immutable `DocumentRecord` with SHA-256 hash.
2. **Claim Extraction**: Deconstructs input into discrete atomic claims. Crucially separates **factual accuracy** from **framing status** (`FACTUALLY_ACCURATE` with `MISLEADING_OMISSION`).
3. **Claim Relationships**: Maps directional relationships (`SUPPORTS`, `CONTRADICTS`, `QUALIFIES`, `REFINES`, `CHRONOLOGICALLY_SUPERSEDES`) with strict rejection of self-referencing loops.
4. **Source Discovery**: Queries archival sources, institutional databases, and indexes to identify candidate evidence.
5. **Evidence Collection**: Fetches source documents subject to strict SSRF boundaries, producing immutable cryptographic snapshots (SHA-256).
6. **Source Quality & Lineage Analysis**: Computes provenance, wire reprint syndication chains, circular reporting, and domain authority. Independent corroboration is never inferred solely from differing domain names.
7. **Claim-Source Comparison**: Cross-examines circulating statements against complete source text to detect omitted spans and divergences.
8. **Missing Context Detection**: Pinpoints exact omitted spans and categorizes the distortion into the 5 primary taxonomies with calibrated confidence.
9. **Deterministic Verification**: Verifies text spans and byte offsets against stored snapshots using non-AI deterministic code. Citations cannot claim verified status without an exact match verification record.
10. **Report Reconstruction**: Assembles findings, verified citations, timeline events, confidence calibrations, and explicit uncertainty notes.

---

## 4. Security & Integrity Architecture

- **Provenance Separation**: All data structures carry an explicit `origin` tag:
  - `USER_INPUT`: Raw content submitted by users.
  - `EXTERNAL_UNTRUSTED`: Content retrieved from web searches or scraping.
  - `MODEL_GENERATED`: Interpretations, claims, or relationships emitted by LLMs.
  - `DETERMINISTICALLY_VERIFIED`: Cryptographic and byte-offset assertions verified by deterministic code.
- **SSRF Hardening**: Outbound fetches are intercepted and validated against internal IP ranges (RFC 1918, RFC 3927, loopback, CGNAT, cloud metadata endpoints).
- **Anti-Hallucination Guarantees**: An evidence span is rejected unless its character offsets and SHA-256 match the stored snapshot.
- **Calibrated Uncertainty**: If primary sources cannot be located or evidence is conflicting, the system emits an explicit `hasSufficientEvidence: false` status with uncertainty notes, rather than guessing.
- **Cross-Record Referential Integrity**: Non-schema relational invariants are deterministically audited prior to report generation.

---

## 5. Persistence Architecture

The persistence tier (`packages/db`) implements Supabase-compatible PostgreSQL persistence for investigations, documents, claims, sources, snapshots, spans, comparisons, verification records, citations, context gaps, and pipeline telemetry:

- **Immutable Snapshots**: Source snapshots are immutable; tampering or overwrite attempts raise `SnapshotImmutabilityError`.
- **Cross-Investigation Isolation**: Enforced by composite keys `UNIQUE (id, investigation_id)` and composite foreign keys on dependent tables.
- **Layered Invariant Defense**: PostgreSQL check constraints forbid unverified citations from claiming verified status, enforce confidence calibration prerequisites, and require verified context gaps to link to authentic spans and comparisons.
- See [docs/database.md](file:///c:/Users/Tushar%20Kumar/Desktop/GhostWriter/docs/database.md) for full relational schema details.

---

## 6. Architectural Implementation Status

The persistence tier (`packages/db`) implements Supabase-compatible PostgreSQL persistence for investigations, documents, claims, sources, snapshots, spans, comparisons, verification records, citations, context gaps, and pipeline telemetry:

- **Immutable Snapshots**: Source snapshots are immutable; tampering or overwrite attempts raise `SnapshotImmutabilityError`.
- **Cross-Investigation Isolation**: Enforced by composite keys `UNIQUE (id, investigation_id)` and composite foreign keys on dependent tables.
- **Layered Invariant Defense**: PostgreSQL check constraints forbid unverified citations from claiming verified status, enforce confidence calibration prerequisites, and require verified context gaps to link to authentic spans and comparisons.
- See [docs/database.md](file:///c:/Users/Tushar%20Kumar/Desktop/GhostWriter/docs/database.md) for full relational schema details.

---

## 6. Architectural Implementation Status

| Component                          | Status      | Location                | Notes                                                                                            |
| :--------------------------------- | :---------- | :---------------------- | :----------------------------------------------------------------------------------------------- |
| Workspace Infrastructure           | Implemented | Monorepo root           | pnpm workspaces, TS strict, ESLint 9, Prettier                                                   |
| Domain Models & Contracts          | Implemented | `packages/core`         | Full Zod schemas, 10 stage contracts, integrity engine                                           |
| Deterministic Verification Engine  | Implemented | `packages/verification` | UTF-16 offset indexing, Unicode normalization, citation verification, comparison & gap enforcers |
| Provider Adapters & Safe Retrieval | Implemented | `packages/providers`    | Gemini LLM, Brave/Tavily/Serper search, Safe Fetch with SSRF & anti-rebinding DNS                |
| Database Persistence & Migrations  | Implemented | `packages/db`           | PostgreSQL DDL migrations, composite foreign keys, immutability, typed repositories, pg-mem env  |
| Evaluation Dataset Schema          | Implemented | `packages/evaluation`   | Benchmark schemas & metrics contract                                                             |
| AI Pipeline Orchestration          | Implemented | `packages/pipeline`     | 10-stage text investigation pipeline, deterministic evidence integration, CLI entry point        |
| Web Application Shell              | Implemented | `apps/web`              | Next.js App Router placeholder page & env validation                                             |
| Investigation Web UI               | Pending     | Later Milestone         | Scheduled for implementation in subsequent steps                                                 |

## Phase 5B additions

- Capacity: `ProviderQuotaLimiter` (RPM with slots reserved for framing, TPM, daily count, cooldown, atomic grants). `ProviderBudgetCoordinator.dispatchOnce` is the single place a physical attempt is admitted and counted.
- Routing: `ProviderRouter`, `SearchRouter`, circuit breakers, qualification registry and confidentiality metadata. See `docs/provider-routing.md`.
- Retrieval: authority-aware scheduling with reserve candidates, recovery when a promising authoritative fetch fails, a bounded corroboration search, case-preserving URL identity, and official-host recognition by registry-restricted suffix. Counts are reported in `evidenceCoverage.retrieval`.
- Passage selection: `passage-selector.ts`, off by default.
- Evaluation: `docs/evaluation.md`.

## Phase 6 additions: persistence, identity and durable jobs

```mermaid
flowchart LR
  B[Browser /workspace] -- session cookie --> W[/api/workspace/*]
  W -- guard: origin, session, allowlist --> S[workspace-service]
  S -- submit: one transaction --> J[(investigation_jobs + investigations)]
  S -- every request --> D[JobRunner.drain]
  D -- recoverStale / claim + ledger intent --> J
  D -- runInvestigationAttempt --> P[InvestigationPipeline]
  P -- onStageEvent --> H[heartbeat: lease, stages, cancel flag]
  H --> J
  D -- fenced completion + evidence + report + ledger: one transaction --> R[(evidence tables, investigation_reports, provider_dispatch_ledger)]
  W -- report --> L[loadVerifiedReport: digest, schema, citations, snapshots]
  L --> R
```

- **One attempt runner.** `runInvestigationAttempt` (`apps/web/src/lib/investigation-service.ts`) runs one investigation under the service deadline and maps every outcome to a report or a typed error. The synchronous demo endpoint and the job worker both use it, so they produce identical reports and error codes.
- **Persistence in the web layer.** The pipeline returns its `persistencePayload`. The web layer writes the evidence rows and the report record in one transaction (`report-store.ts`), together with the fenced job completion for jobs. The pipeline's own persistence remains for library and CLI callers, with the derived status now computed before it.
- **Stored report = served report.** `investigation_reports.response_document` is the API document as served live, minus the one-time token. Retrieval verifies it (`docs/database.md` §7) and serves it unchanged.
- **Jobs without a worker process.** Request-driven drains, compare-and-set claims, 30-second leases with 10-second heartbeats, fencing tokens, crash recovery and conservative dispatch accounting (`docs/deployment.md` P6.2).
- **Identity.** Better Auth with OAuth and database sessions (`docs/security.md` §2). The owner id comes only from the session.
- **Unchanged.** Pipeline stages, evidence policy, deadline envelope, budgets and the report contract (`schemaVersion` 2.0.0). The new report fields are storage-side only.

## Phase 7 additions: multi-format ingestion

```mermaid
flowchart LR
  T[Text] --> SUB
  U[URL] -- POST /api/workspace/ingest/url --> F[SafeContentFetchProvider.fetchRawDocument]
  F --> RD[linkedom + Readability] --> ND1[NormalizedDocument + attestation]
  P[PDF] -- browser --> PJ[PDF.js text layer, OCR fallback] --> ND2[NormalizedDocument]
  I[Image] -- browser --> TS[Tesseract.js] --> ND2
  ND1 --> REV[Review: select, correct, confirm]
  ND2 --> REV
  REV --> SUB[POST /api/workspace/investigations]
  SUB --> V[verifyNormalizedDocument + attestation + scope]
  V -- one transaction --> DB[(investigation_jobs, submitted_documents)]
  DB --> RUN[runInvestigationAttempt: scope text into the unchanged pipeline]
  RUN --> MAP[mapClaimRegions + input extraction policy]
  MAP --> REP[report with inputDocument and inputRegions]
```

- **One contract.** `@ghostwriter/ingestion` defines `NormalizedDocument`: blocks with stable ids, pages, reading order, UTF-16 offsets, boxes, method and OCR confidence, plus warnings, coverage, confirmation and provenance (with the original text kept on correction). Every format produces it, and the server re-verifies it.
- **Where extraction runs.** URLs run on the server, because only the server may fetch. PDFs and images run in the browser, so files are never uploaded and OCR uses no server memory. The library code is shared, with PDF.js and Tesseract injected.
- **Pipeline unchanged.** The investigated text is the selected blocks joined by a blank line, at most 5,000 characters. Pipeline stages, evidence policy, deadline envelope and budgets are unchanged. Extraction and previews make no model or search call.
- **After the pipeline.** Claim spans are mapped back to blocks (`inputRegions`). The input extraction policy then withholds definitive verdicts that rest on uncorrected low-confidence OCR text (`INPUT_EXTRACTION_UNCERTAIN`). It runs before the report is formatted, so the derived status, the stored report, the UI and the clipboard agree.
- **Additive contract.** `inputDocument`, `inputRegions` and the new uncertainty code are optional additions. `schemaVersion` stays 2.0.0. `PIPELINE_BEHAVIOR_VERSION` is `pipeline-2026.12.06-phase7`.
- Details: `docs/phase-7-acceptance-report.md`.

## Phase 8 additions: Lens, Challenge and Trace

- **Contracts** live in `packages/core/src/analysis/` as Zod schemas with version tags `lens/1`, `challenge/1`, `trace/1` and `lineage/1`. Every record carries an epistemic class.
- **Lens** (`pipeline/src/analysis/lens.ts`) and **lineage** (`pipeline/src/analysis/lineage.ts`) are deterministic and make no model call.
  - They are computed in `formatFrontendResponse` and stored inside the report document.
  - For older reports, Lens is derived on read.
- **Trace** (`core/src/analysis/trace.ts`) is a pure graph builder shared by the server and the browser. It is derived on read and never stored.
- **Challenge** (`pipeline/src/analysis/challenge.ts`) runs through `InvestigationPipeline.runChallenge`.
  - It uses the same providers, router, budget coordinator, deadlines and stage classes as an investigation.
  - It runs as a durable child-investigation job (`job_kind = 'CHALLENGE'`).
- The report contract is unchanged except for optional additions. Details: `docs/phase-8-acceptance-report.md`; decisions: `docs/phase-8-specification.md`.
