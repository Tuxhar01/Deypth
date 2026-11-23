# Ghostwriter v2 — Implementation Status Matrix

_Last updated: 2026-11-23 (Step 5A Text-Only Investigation Pipeline with Real Providers Completed)_

This document maintains an accurate, verifiable record of what has been implemented, what is currently mocked/stubbed, and what is planned for subsequent milestones.

---

## 1. Status Overview

```
[● Fully Implemented]  [◐ Interface / Contract Only]  [○ Pending Implementation]
```

| Area             | Component                    | Status | Details                                                                                                                |
| :--------------- | :--------------------------- | :----: | :--------------------------------------------------------------------------------------------------------------------- |
| **Monorepo**     | pnpm Workspaces              |   ●    | Configured with `apps/*` and `packages/*` (`core`, `verification`, `providers`, `db`, `pipeline`, `evaluation`, `web`) |
| **Monorepo**     | TypeScript Strict Mode       |   ●    | Shared `tsconfig.base.json` with strict flags enabled across all packages                                              |
| **Monorepo**     | ESLint & Prettier            |   ●    | ESLint 9 flat config, Prettier with check/format scripts                                                               |
| **Monorepo**     | Vitest Test Suite            |   ●    | Monorepo-wide runner; 147 passing tests across 17 test suites (plus 2 opt-in skipped smoke tests)                      |
| **Domain**       | Context-Gap Taxonomies       |   ●    | 5 signature categories modeled in Zod with descriptions                                                                |
| **Domain**       | Document & OCR Models        |   ●    | `DocumentRecord`, `NormalizedBoundingBox`, `OcrRegion`, `ScreenshotCropLimitation`                                     |
| **Domain**       | Factual vs Framing Status    |   ●    | `FactualStatus` and `FramingStatus` rigorously separated                                                               |
| **Domain**       | Atomic Claims & Graph        |   ●    | `AtomicClaim`, `ClaimRelationship` with self-reference rejection                                                       |
| **Domain**       | Source Lineage & Quality     |   ●    | `SourceLineage`, circular reporting check, `SourceQualityClassification`                                               |
| **Domain**       | Confidence Handling          |   ●    | Raw model score isolated from calibrated bands; `UNCALIBRATED` lifecycle default                                       |
| **Domain**       | Timeline Events              |   ●    | `TimelineEvent` with chronological indexes and claim/span linkage                                                      |
| **Domain**       | Verification & Citations     |   ●    | `EvidenceSpan`, `CitationRecord`, `DeterministicVerificationRecord`                                                    |
| **Domain**       | Pipeline Runs & Errors       |   ●    | `PipelineRun`, `PipelineStageName` (10 stages), `PipelineError`                                                        |
| **Contracts**    | 10 Stage I/O Schemas         |   ●    | Explicit typed input and output contracts for all 10 stages                                                            |
| **Integrity**    | Cross-Record Validator       |   ●    | Deterministic relational validator enforcing cross-entity invariants                                                   |
| **Verification** | Text Matcher & Normalizer    |   ●    | UTF-16 code units, smart quotes, dashes, non-breaking spaces, emoji surrogate pairs, word boundaries                   |
| **Verification** | Span Verifier                |   ●    | Exact slice check, normalized fallback with distinction, ambiguity & word boundary detection                           |
| **Verification** | Citation Verifier            |   ●    | Validates source existence, snapshot hash, span bounds, verification record link, cross-span reuse defense             |
| **Verification** | Comparison Enforcer          |   ●    | Withdraws unsupported factual and framing judgments if evidence is invalid or fabricated                               |
| **Verification** | Context-Gap Enforcer         |   ●    | Verifies original source and presented spans; prevents unverified gaps from publishing                                 |
| **Providers**    | Gemini LLM Provider          |   ●    | `GeminiLLMProvider` with JSON structured mode, markdown fence stripping, rate limit/timeout handling                   |
| **Providers**    | Web Search Adapters          |   ●    | `BraveSearchProvider`, `TavilySearchProvider`, `SerperSearchProvider`, and auto-detecting factory                      |
| **Providers**    | Safe Fetch & SSRF Guard      |   ●    | `SafeContentFetchProvider` with anti-DNS-rebinding pre-lookup, manual redirect guard, size & type filters              |
| **Providers**    | Deterministic Mocks          |   ●    | `MockLLMProvider`, `MockSearchProvider`, `MockContentFetchProvider` for reproducible offline testing                   |
| **Database**     | Database Tables & Migrations |   ●    | 14 relational tables, migrations runner, composite FKs, immutability, check constraints, pg-mem env                    |
| **Database**     | Repositories Layer           |   ●    | Typed repository interfaces and PostgreSQL implementations with transactions and Zod parsing                           |
| **Pipeline**     | 10-Stage Orchestration       |   ●    | `InvestigationPipeline` in `@ghostwriter/pipeline` executing Stages 1 through 10                                       |
| **Pipeline**     | Persistence & Fallback       |   ●    | Full PostgreSQL persistence when configured; transient development mode (`persisted: false`) when absent               |
| **CLI**          | CLI Entry Point              |   ●    | `pnpm investigate "<statement>"` supporting `--mock` and `--json` flags                                                |
| **Evaluation**   | Benchmark Case Schema        |   ●    | Zod schema for evaluation datasets and metrics                                                                         |
| **Evaluation**   | Test Evaluation Harness      |   ◐    | Interface definitions complete; dataset files pending                                                                  |
| **Web**          | Next.js 15 App Shell         |   ●    | App Router, placeholder page, environment validation                                                                   |
| **Web**          | Investigation UI             |   ○    | Scheduled for future milestone                                                                                         |

---

## 2. Step 5A Features & Capabilities

1. **Text Investigation Pipeline (`packages/pipeline`)**:
   - Executes the complete 10-stage pipeline: Input Ingestion → Claim Extraction → Claim Relationships → Source Discovery → Evidence Collection → Source Quality Analysis → Claim-Source Comparison → Missing Context Detection → Deterministic Verification → Report Reconstruction.
   - Decoupled from concrete providers via `ILLMProvider`, `ISearchProvider`, and `IContentFetchProvider` interfaces.
   - Provides transient execution (`persisted: false`) for local/development workflows without database setup, and relational persistence (`persisted: true`) when `DATABASE_URL` is configured.

2. **Provider Infrastructure (`packages/providers`)**:
   - `GeminiLLMProvider`: Official Google Gemini REST API integration reading `GEMINI_API_KEY`.
   - `BraveSearchProvider`: Brave Search REST API integration reading `BRAVE_SEARCH_API_KEY`.
   - `TavilySearchProvider`: Tavily Search REST API integration reading `TAVILY_API_KEY`.
   - `SerperSearchProvider`: Google Serper REST API integration reading `SERPER_API_KEY`.
   - `SafeContentFetchProvider`: Server-side retrieval with DNS pre-resolution against private/cloud-metadata IP ranges, redirect interception, 2MB size cap, and text/html extraction.
   - Deterministic mocks for all three interfaces.

3. **Deterministic Verification Integration**:
   - The LLM only proposes quotes; quotes are independently located in the snapshot text using UTF-16 exact/normalized matching.
   - Cryptographic snapshot verification (`SHA-256`) guarantees byte-for-byte fidelity.
   - Citations cannot be formed from hallucinated or unverified text.
   - `ComparisonEnforcementEngine` withdraws factual and framing judgments to `UNVERIFIABLE`/`UNDETERMINED` whenever a comparison lacks verified evidence spans.

4. **CLI Entry Point (`scripts/investigate.ts`)**:
   - Runs investigations via `pnpm investigate "<statement>"`.
   - Supports `--mock` for offline demonstrations and `--json` for machine-readable output.

---

## 3. Explicitly Excluded Scopes (Not in Step 5A)

The following components remain intentionally deferred to subsequent steps:

- **OCR & Image Processing**: OCR region extraction, normalized bounding boxes, and screenshot crop detection.
- **Browser Extension**: Automated webpage extraction and context highlighting in browser tabs.
- **Authentication & User Accounts**: Multi-tenant auth, roles, and session tokens.
- **Web UI Investigation Dashboard**: Full interactive Next.js application screens.
- **Automated Social Posting**: Third-party social network bots or auto-replies.
- **Background Worker Infrastructure**: Distributed queue runners (e.g. BullMQ, Celery).
- **Interactive Graph Visualizer**: D3 / React Flow canvas for claim relationships.
- **Empirical Confidence Calibration**: Historical evaluation dataset calibration of confidence bands.
