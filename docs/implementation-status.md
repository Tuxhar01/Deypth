# Ghostwriter v2 — Implementation Status Matrix

_Last updated: 2026-11-23 (Step 5B Live Investigation Validation, SSRF Security, and Verdict Integrity Completed)_

This document maintains an accurate, verifiable record of what has been implemented, what is currently mocked/stubbed, and what is planned for subsequent milestones.

---

## 1. Status Overview

```
[● Fully Implemented]  [◐ Interface / Contract Only]  [○ Pending Implementation]
```

| Area             | Component                    | Status | Details                                                                                                                  |
| :--------------- | :--------------------------- | :----: | :----------------------------------------------------------------------------------------------------------------------- |
| **Monorepo**     | pnpm Workspaces              |   ●    | Configured with `apps/*` and `packages/*` (`core`, `verification`, `providers`, `db`, `pipeline`, `evaluation`, `web`)   |
| **Monorepo**     | TypeScript Strict Mode       |   ●    | Shared `tsconfig.base.json` with strict flags enabled across all packages                                                |
| **Monorepo**     | ESLint & Prettier            |   ●    | ESLint 9 flat config, Prettier with check/format scripts                                                                 |
| **Monorepo**     | Vitest Test Suite            |   ●    | Monorepo-wide runner; 170 passing tests across 19 test suites (plus 2 opt-in skipped smoke tests)                        |
| **Domain**       | Context-Gap Taxonomies       |   ●    | 5 signature categories modeled in Zod with descriptions                                                                  |
| **Domain**       | Document & OCR Models        |   ●    | `DocumentRecord`, `NormalizedBoundingBox`, `OcrRegion`, `ScreenshotCropLimitation`                                       |
| **Domain**       | Factual vs Framing Status    |   ●    | `FactualStatus` and `FramingStatus` rigorously separated                                                                 |
| **Domain**       | Atomic Claims & Graph        |   ●    | `AtomicClaim`, `ClaimRelationship` with self-reference rejection, ambiguity tagging                                      |
| **Domain**       | Source Lineage & Quality     |   ●    | `SourceLineage`, circular reporting check, `SourceQualityClassification`, social/unverified classification               |
| **Domain**       | Confidence Handling          |   ●    | Raw model score isolated from calibrated bands; `UNCALIBRATED` lifecycle default enforced                                |
| **Domain**       | Timeline Events              |   ●    | `TimelineEvent` with chronological indexes and claim/span linkage                                                        |
| **Domain**       | Verification & Citations     |   ●    | `EvidenceSpan`, `CitationRecord`, `DeterministicVerificationRecord`                                                      |
| **Domain**       | Pipeline Runs & Errors       |   ●    | `PipelineRun`, `PipelineStageName` (10 stages), `PipelineError`                                                          |
| **Contracts**    | 10 Stage I/O Schemas         |   ●    | Explicit typed input and output contracts for all 10 stages                                                              |
| **Integrity**    | Cross-Record Validator       |   ●    | Deterministic relational validator enforcing cross-entity invariants                                                     |
| **Verification** | Text Matcher & Normalizer    |   ●    | UTF-16 code units, smart quotes, dashes, non-breaking spaces, emoji surrogate pairs, word boundaries                     |
| **Verification** | Span Verifier                |   ●    | Exact slice check, normalized fallback with distinction, ambiguity & word boundary detection                             |
| **Verification** | Citation Verifier            |   ●    | Validates source existence, snapshot hash, span bounds, verification record link, cross-span reuse defense               |
| **Verification** | Comparison Enforcer          |   ●    | Withdraws unsupported factual and framing judgments if evidence is invalid or fabricated                                 |
| **Verification** | Context-Gap Enforcer         |   ●    | Verifies original source and presented spans; prevents unverified gaps from publishing                                   |
| **Providers**    | Gemini LLM Provider          |   ●    | `GeminiLLMProvider` with JSON structured mode, system instructions, temperature 0, rate limit/timeout handling           |
| **Providers**    | Web Search Adapters          |   ●    | `BraveSearchProvider`, `TavilySearchProvider`, `SerperSearchProvider`, and auto-detecting factory                        |
| **Providers**    | Safe Fetch & SSRF Guard      |   ●    | HTTPS-only, connection-time socket lookup hook (DNS rebinding prevention), redirect loop checks, streamed byte limits    |
| **Providers**    | Deterministic Mocks          |   ●    | `MockLLMProvider`, `MockSearchProvider`, `MockContentFetchProvider` for reproducible offline testing                     |
| **Database**     | Database Tables & Migrations |   ●    | 14 relational tables, migrations runner, composite FKs, immutability, check constraints, pg-mem env                      |
| **Database**     | Repositories Layer           |   ●    | Typed repository interfaces and PostgreSQL implementations with transactions and Zod parsing                             |
| **Pipeline**     | 10-Stage Orchestration       |   ●    | `InvestigationPipeline` in `@ghostwriter/pipeline` executing Stages 1 through 10                                         |
| **Pipeline**     | Verdict Integrity Engine     |   ●    | Semantic truth strictly decoupled from citation provenance; unverified sources & tangential quotes rejected              |
| **Pipeline**     | Persistence & Fallback       |   ●    | Full PostgreSQL persistence when configured; transient development mode (`persisted: false`) when absent                 |
| **CLI**          | CLI Entry Point & Smoke      |   ●    | `pnpm investigate "<statement>"` CLI and opt-in `pnpm smoke:live` smoke test with credential checking                    |
| **Evaluation**   | Benchmark Case Schema        |   ●    | Zod schema for evaluation datasets and metrics                                                                           |
| **Evaluation**   | Test Evaluation Harness      |   ◐    | Interface definitions complete; dataset files pending                                                                    |
| **Web**          | Next.js 15 App Shell         |   ●    | App Router, placeholder page, environment validation                                                                     |
| **Web**          | Investigation API (Step 6A)  |   ●    | `POST /api/investigations` with 32KB body limit, 5k char text limit, Zod validation, concurrency guard, model provenance |
| **Web**          | Investigation UI             |   ○    | Scheduled for future milestone                                                                                           |

---

## 2. Step 6A: Production-Oriented Investigation API

1. **Next.js App Router Route Handler (`/api/investigations`)**:
   - Explicit `runtime = 'nodejs'` and `maxDuration = 60` seconds.
   - Comprehensive request validation: media type verification (HTTP 415), body size enforcement (HTTP 413 at 32 KB), JSON syntax check (HTTP 400), and Zod input constraint checking (HTTP 400, max 5,000 characters).
2. **Frontend-Safe Response Serialization**:
   - Stable `schemaVersion: "2.0.0"` with strict isolation of raw snapshot text, environment secrets, and stack traces.
   - Deterministically verified citations only (`EXACT_MATCH_VERIFIED`, `NORMALIZED_MATCH_VERIFIED`).
   - Distinguishable requested vs active model in `modelProvenance`.
3. **Resilience & Resource Control**:
   - In-process concurrency guard (`MAX_CONCURRENT_INVESTIGATIONS`) returning HTTP 503 with `Retry-After: 5`.
   - Explicit HTTP 503 error handling for upstream provider authentication failures and rate limits.
   - Regression defense for Tavily HTTP 401 handling in search discovery.

---

## 2. Step 5B Features & Capabilities

1. **SSRF Hardening & Connection-Time DNS Rebinding Protection**:
   - Enforced HTTPS-only retrieval (`http:` URLs are rejected outright).
   - Connection-time DNS lookup callback hook directly on the Node `tls.connect` / `https.request` socket. Re-checks resolved IP addresses at the moment of connection establishment, eliminating Time-of-Check to Time-of-Use (TOCTOU) DNS rebinding windows.
   - Comprehensive IP filtering for IPv4 and IPv6: loopback, private RFC 1918, CGNAT (`100.64.0.0/10`), link-local (`169.254.0.0/16`), multicast, broadcast, cloud metadata (`169.254.169.254`), IPv6 unique local (`fc00::/7`), IPv6 link-local (`fe80::/10`), and IPv4-mapped IPv6 (`::ffff:127.0.0.1`, `::ffff:7f00:1`).
   - Streamed chunk-level byte counting: incoming response stream is immediately destroyed if accumulated bytes exceed `maxBytes`, protecting against unbounded chunked transfers.
   - Strict redirect re-validation: each redirect hop must be HTTPS, passes SSRF checks, and is re-resolved with connection-time socket hooks (max 3 redirects).

2. **Verdict Integrity Architecture**:
   - **Provenance Decoupled from Truth**: A deterministically verified quotation proves only that the text was stated in the source snapshot. It does not establish empirical truth.
   - **Rejection of Unilateral Unreliable Sources**: Sources classified as `UNKNOWN_UNVERIFIED` or `SELF_PUBLISHED_OR_SOCIAL` cannot unilaterally certify a claim as `FACTUALLY_ACCURATE` or `FACTUALLY_INACCURATE`. The claim remains `UNVERIFIABLE` with explicit explanation.
   - **Contradictory Source Detection**: When independent authoritative sources provide conflicting evidence, the claim is assigned `PARTIALLY_ACCURATE` (or `UNVERIFIABLE`) with an explicit conflict notice.
   - **Tangential / Irrelevant Quote Rejection**: Quotes flagged as tangential, irrelevant, or not substantiating the verdict are downgraded to `INSUFFICIENT`, preventing unrelated text from justifying factual verdicts.
   - **Temporal Uncertainty**: Sources lacking a documented publication date (`publishedAt`) trigger explicit temporal uncertainty warnings in claim context notes and report executive uncertainty.
   - **Uncalibrated Confidence**: `calibrationStatus` strictly remains `UNCALIBRATED`; empirical calibration bands are never fabricated.

3. **Opt-in Live Provider Smoke Test (`scripts/smoke-live.ts`)**:
   - Triggered via `pnpm smoke:live`.
   - Checks for `GEMINI_API_KEY` and search credentials (`BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY`, or `SERPER_API_KEY`).
   - When credentials are absent: reports precisely which keys are needed, avoids paid calls, never substitutes mock data, and exits 0 cleanly.
   - When credentials exist: runs an end-to-end investigation against the live web, verifies snapshot SHA-256 and quote offsets, and outputs structured verification findings.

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

## Phase 5B

Implemented locally and not deployed: framing window protection, single attempt accounting, retrieval improvements, provider router and adapters, search failover, passage selector, evaluation framework and qualification runner. Not done: live qualification, persistence fidelity, confidential routing. See docs/provider-routing.md, docs/evaluation.md and docs/live-qualification-plan.md.

## Phase 5B.2

Local only, not deployed. Dataset v2 with documented repairs, staged live screening (91 requests), pre-registered live qualification (135 requests), deterministic passage-retention evaluation, failover acceptance suite, end-to-end acceptance through the production request path (79 model requests, 59 searches), citation verdict roles in API, UI and clipboard, provider provenance in UI and clipboard, a framing gate against restated "omitted context", and an evidence-anchored corroboration query for contradicted claims. Extraction, query generation and framing have two qualified external fallbacks; comparison has none. Still not done: persistence fidelity, confidential routing, owner review of labels. See docs/phase-5b2-report.md and docs/phase-5b2-production-config.md.

## Phase 5B final corrective round

Local only, not deployed. Deterministic numerical compatibility gate, projection and polarity checks, instruction-like content detection in comparison and framing, evidence-linked framing narratives (API, UI and clipboard), search index diversity for follow-up searches, passage-independent fingerprints for non-comparison tasks, and a qualified Groq comparison fallback in bounded mode. See docs/phase-5b-final-report.md.

## Phase 6: persistence, authentication and durable jobs

Release cut: post-5B foundation for the V1 Workspace module (private saved investigations and history). Full Workspace (manual reruns, dossiers) is not included. Details: `docs/phase-6-report.md`.

| Area                         | Status                                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| Migrations 004 to 006        | Implemented: checksums, immutability checks, rollback scripts                                  |
| Report fidelity              | Implemented: stored report document with digest; citation and snapshot re-verification on read |
| Authentication               | Implemented (Better Auth, OAuth, database sessions). Needs owner OAuth credentials to enable   |
| Ownership and sharing        | Implemented: owner-scoped queries, composite keys, expiring and revocable share tokens         |
| Durable jobs                 | Implemented: request-driven worker, leases, fencing, recovery, dispatch ledger                 |
| Workspace API and minimal UI | Implemented (`/workspace`, `/shared`)                                                          |
| Privacy                      | Implemented: deletion cascades, account deletion, retention purge, redacted logs               |
| Production enablement        | Database migrated (schema only); Render variables and deployment pending owner approval        |
| Real-PostgreSQL test run     | Passed on the Neon test branch (see `docs/phase-6-acceptance-report.md`)                       |

## Phase 7: multi-format ingestion

Release cut: the V1 Investigate module's input formats (text, URLs, PDFs, screenshots) for the December 12 feature freeze. Local only, not deployed. Details: `docs/phase-7-acceptance-report.md`.

| Area                      | Status                                                                                                   |
| ------------------------- | -------------------------------------------------------------------------------------------------------- |
| Ingestion contract        | Implemented: `@ghostwriter/ingestion`, `NormalizedDocument`, server re-verification                      |
| URL ingestion             | Implemented: safe fetch (https only), bounded decoding, Readability, owner-bound attestation             |
| PDF ingestion             | Implemented in the browser: PDF.js text layer, two-column order, page selection, OCR fallback (10 pages) |
| Image ingestion (OCR)     | Implemented in the browser: Tesseract.js 7, local assets, confidence, boxes, cancellation                |
| Review UI                 | Implemented: tabs, drag and drop, paste, progress, cancel, selection, correction, confirmation           |
| Claim-to-document mapping | Implemented: `inputRegions` in API, UI and clipboard                                                     |
| OCR uncertainty policy    | Implemented: `INPUT_EXTRACTION_UNCERTAIN`, fails closed                                                  |
| Persistence               | Migration 008 (`submitted_documents`); no raw binaries stored. Applied on the test branch only           |
| Evaluation                | Synthetic corpus, 21 cases (`docs/evaluation/ingestion-eval-results.json`); no real-world labelled set   |
| Browser verification      | Pending: not yet exercised in a real browser                                                             |
| Production enablement     | Pending: migration 008 and deployment need owner approval                                                |

## Phase 8: Lens, Challenge and Trace

Release cut: V1 Lens, Challenge and Trace, for the December 12 feature freeze. This work is local only. Details: `docs/phase-8-acceptance-report.md`; decisions: `docs/phase-8-specification.md`.

| Area                                                      | Status                                                                                                       |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Shared contracts                                          | Implemented and tested                                                                                       |
| Lens (framing findings, numerical computation, questions) | Implemented and tested. Five categories are defined but have no detector; they are disclosed as not analyzed |
| Numerical precision model                                 | Partial (blocker 1 open)                                                                                     |
| Challenge (durable, bounded, symmetric policy)            | Implemented and tested with mocks. No live run                                                               |
| Trace graph and lineage                                   | Implemented and tested                                                                                       |
| Report UI (tabs, Trace graph and list, Challenge panel)   | Implemented. Headless Chrome checked on a demo report; the workspace Challenge flow was not browser-checked  |
| Migration 009                                             | Applied on the test branch only                                                                              |
| Evaluation                                                | Contract evaluation, 46 cases; owner review pending                                                          |

## Phase 9: Narrative Compare

Release cut: V1 Compare module, for the December 12 feature freeze. This work is local only. Details: `docs/phase-9-acceptance-report.md`; decisions: `docs/phase-9-specification.md`.

| Area                                                       | Status                                                                                  |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Contracts (`compare/1`) and limits                         | Implemented and tested                                                                  |
| Mixed-format input, per-document extraction, no truncation | Implemented and tested                                                                  |
| Deterministic candidates, scope, relationships, numbers    | Implemented and tested                                                                  |
| Semantic adjudication (`compare-adjudication/v1`)          | Qualification-blocked                                                                   |
| Groups, matrix, narrative observations, per-document Lens  | Implemented and tested                                                                  |
| Lineage signals between documents                          | Implemented and tested; hyperlink lineage not implemented                               |
| User-triggered external verification                       | Implemented and tested                                                                  |
| Trace integration                                          | Implemented and tested                                                                  |
| Durable jobs, API, retention, deletion                     | Implemented and tested (emulator and Neon test branch)                                  |
| Workspace UI                                               | Implemented. Report view checked in headless Chrome on a harness; live flow not checked |
| Migration 010                                              | Applied on the test branch only                                                         |
| Evaluation                                                 | Synthetic contract evaluation, 38 comparisons; owner review pending                     |

## Phase 10: Editorial Review

Details: `docs/phase-10-acceptance-report.md`. Triage, selection, linked checks, deterministic recommendations, persistence (migration 011, test branch only), API and UI are implemented and tested (emulator and Neon test branch). Not done: browser check of the Review UI, suggested wording beyond established Lens clarifications, and a real-draft evaluation.

## Phase 11.5: Core Intelligence & Reliability Sprint

Details: `docs/phase-11.5-acceptance-report.md`. Addressed Compare opposing directional detection and point-in-time vs change-over-time separation, Editorial Review fragment context preservation (`[Draft context: ...]`), deterministic `reviewCheckBlocks` fallback anchoring, safe active-check non-requeue / `retryIncomplete` recovery, relevance-first scheduling and comparison ranking, unusable/challenge snapshot filtering, clean Challenge limit termination without false `INCOMPLETE_EXECUTION`, Lens insufficient-coverage notices, and enriched privacy-preserving Markdown/HTML/clipboard exports.

## Phase 11.6: Unified Product Experience & Usability

Details: `docs/phase-11.6-acceptance-report.md`. Reorganized Workspace navigation around `Investigate`, `Compare`, `Review`, and `Library` with `?mode=` URL history synchronization, keyboard arrow navigation, isolated focused views (stopping unrelated open reports and job lists from rendering under secondary tabs), plain-English status translation (`humanizeWorkspaceJob` distinguishing Editorial Review triage completion from claim verification), progressive disclosure (`<details>`) for citations, snapshots, technical metadata, and account settings while keeping uncertainty and incomplete-coverage notices visible above the fold, contextual Lens/Challenge/Trace discovery inside Investigation Overview, duplicate-submission prevention across action flows, and hardened Compare polarity/numeric substitution & Review `[Draft context: ...]` extraction boundary guards. Local-only, zero DB migrations, and no live AI/search quota spent.

## Phase 12A: Premium Design System & Unified Product Interface

Details: `docs/phase-12a-acceptance-report.md`. Implemented the Editorial Ledger light/dark design system (`#F6F1E7`/`#FFFDF8`/`#1F2421`/`#1F4D3A`/`#9A4E1F` light; `#121614`/`#1A201D`/`#ECE8DF`/`#5FAE8A`/`#E08A55` dark), editorial serif heading / sans interface / tabular monospace typography, synchronous zero-flash theme initialization in `layout.tsx` + persistent `ThemeToggle`, retained `DeypthLogo` mark with `"Beyond what is said."`, styled native form controls and unified button/tab/card/table/disclosure/skeleton/empty-state components across Investigate, Lens, Challenge, Trace, Compare, Review, Library, authentication, shared reports, loading, and error routes. Local-only; Phase 12B marketing landing overhaul remains deferred.
