# Ghostwriter v2 — Implementation Status Matrix

_Last updated: 2026-11-23 (Step 2 Domain & Stage Contracts Completed)_

This document maintains an accurate, verifiable record of what has been implemented, what is currently mocked/stubbed, and what is planned for subsequent milestones.

---

## 1. Status Overview

```
[● Fully Implemented]  [◐ Interface / Contract Only]  [○ Pending Implementation]
```

| Area             | Component                     | Status | Details                                                                            |
| :--------------- | :---------------------------- | :----: | :--------------------------------------------------------------------------------- |
| **Monorepo**     | pnpm Workspaces               |   ●    | Configured with `apps/*` and `packages/*`                                          |
| **Monorepo**     | TypeScript Strict Mode        |   ●    | Shared `tsconfig.base.json` with strict flags enabled                              |
| **Monorepo**     | ESLint & Prettier             |   ●    | ESLint 9 flat config, Prettier with check/format scripts                           |
| **Monorepo**     | Vitest Test Suite             |   ●    | Workspace-wide runner; 60 passing tests across 9 test suites                       |
| **Domain**       | Context-Gap Taxonomies        |   ●    | 5 signature categories modeled in Zod with descriptions                            |
| **Domain**       | Document & OCR Models         |   ●    | `DocumentRecord`, `NormalizedBoundingBox`, `OcrRegion`, `ScreenshotCropLimitation` |
| **Domain**       | Factual vs Framing Status     |   ●    | `FactualStatus` and `FramingStatus` rigorously separated                           |
| **Domain**       | Atomic Claims & Graph         |   ●    | `AtomicClaim`, `ClaimRelationship` with self-reference rejection                   |
| **Domain**       | Source Lineage & Quality      |   ●    | `SourceLineage`, circular reporting check, `SourceQualityClassification`           |
| **Domain**       | Confidence Handling           |   ●    | Raw model score isolated from calibrated bands; `UNCALIBRATED` lifecycle default   |
| **Domain**       | Timeline Events               |   ●    | `TimelineEvent` with chronological indexes and claim/span linkage                  |
| **Domain**       | Verification & Citations      |   ●    | `EvidenceSpan`, `CitationRecord`, `DeterministicVerificationRecord`                |
| **Domain**       | Pipeline Runs & Errors        |   ●    | `PipelineRun`, `PipelineStageName` (10 stages), `PipelineError`                    |
| **Contracts**    | 10 Stage I/O Schemas          |   ●    | Explicit typed input and output contracts for all 10 stages                        |
| **Integrity**    | Cross-Record Validator        |   ●    | Deterministic relational validator enforcing cross-entity invariants               |
| **Verification** | Deterministic Span Verifier   |   ●    | Exact substring offset check & SHA-256 validation                                  |
| **Providers**    | SSRF Security Guard           |   ●    | RFC 1918, 127.0.0.0/8, 169.254.169.254 network defense                             |
| **Providers**    | LLM / Search / Fetch Adapters |   ◐    | Interface definitions complete; real adapters pending                              |
| **Database**     | Database Config Schema        |   ●    | Zod validation for PostgreSQL connection strings                                   |
| **Database**     | Database Tables & Migrations  |   ○    | Strictly excluded from Step 2 per scope boundary                                   |
| **Evaluation**   | Benchmark Case Schema         |   ●    | Zod schema for evaluation datasets and metrics                                     |
| **Evaluation**   | Test Evaluation Harness       |   ◐    | Interface definitions complete; dataset files pending                              |
| **Web**          | Next.js 15 App Shell          |   ●    | App Router, placeholder page, environment validation                               |
| **Web**          | Investigation UI              |   ○    | Strictly excluded from Step 2 per scope boundary                                   |
| **Pipeline**     | Live Orchestration Engine     |   ○    | Scheduled for future milestone                                                     |

---

## 2. Implemented Functionality (Steps 1 & 2)

1. **Complete Core Domain Model (`packages/core/src/domain/`)**:
   - `provenance.ts`: Security boundary origin tagging (`USER_INPUT`, `EXTERNAL_UNTRUSTED`, `MODEL_GENERATED`, `DETERMINISTICALLY_VERIFIED`).
   - `confidence.ts`: Separation of internal audit raw model scores from calibrated confidence bands (`VERY_LOW`, `LOW`, `MEDIUM`, `HIGH`, `VERY_HIGH`) and explicit `UNCALIBRATED` lifecycle state.
   - `document.ts`: `DocumentRecord`, `NormalizedBoundingBox` ($x_{min} < x_{max}$, $y_{min} < y_{max}$ in $[0, 1]$), `OcrRegion`, and `ScreenshotCropLimitation` (detecting cropped axes, legends, and footnotes).
   - `claim.ts`: `AtomicClaim` with strict separation between `FactualStatus` (`FACTUALLY_ACCURATE`, `FACTUALLY_INACCURATE`, etc.) and `FramingStatus` (`ACCURATELY_FRAMED`, `MISLEADING_OMISSION`, `DECONTEXTUALIZED`, etc.); `ClaimRelationship` with self-reference prevention.
   - `source.ts`: `EvidenceSource` with nullable `publishedAt` (unknown dates remain unknown), `SourceLineage` (syndication chains, circular reporting), and `SourceQualityClassification`.
   - `comparison.ts`: `ClaimSourceComparison` (matched and omitted spans) and `TimelineEvent`.
   - `context-gap.ts`: The 5 signature categories and `MissingContextGap`.
   - `verification.ts`: `EvidenceSpan`, `CitationRecord`, and `DeterministicVerificationRecord`.
   - `pipeline-run.ts`: Canonical 10 stage enum, `StageStatus`, `PipelineError`, and `PipelineRun`.
   - `report.ts`: Reconstructed `InvestigationReport` with uncertainty representations and sufficiency flags.

2. **Stage Input & Output Contracts (`packages/core/src/contracts/stage-contracts.ts`)**:
   Explicit Zod schemas and TypeScript types for all 10 stages:
   - Stage 1: Input Ingestion
   - Stage 2: Claim Extraction
   - Stage 3: Claim Relationship Analysis
   - Stage 4: Source Discovery
   - Stage 5: Evidence Collection
   - Stage 6: Source Quality & Lineage Analysis
   - Stage 7: Claim-Source Comparison
   - Stage 8: Missing Context Detection
   - Stage 9: Deterministic Verification
   - Stage 10: Report Reconstruction

3. **Cross-Record Referential Integrity Validator (`packages/core/src/integrity/cross-record-validator.ts`)**:
   - Validates entity relationships across documents, claims, sources, spans, gaps, citations, and timeline events.
   - Enforces the invariant: **Unverified findings cannot be represented as verified** (citations claiming verified status must reference an actual matching verification record).
   - Detects duplicate entity IDs, broken document references, self-referencing relationships, invalid span offsets, and illegitimate independence assertions.

4. **Deterministic Evidence Verification (`packages/verification`)**:
   - Exact text span verification and SHA-256 calculation.

5. **Test Harness**:
   - 60 passing tests across 9 test files covering all domain models, contracts, and referential integrity violations.

---

## 3. Mocked / Stubbed Functionality

No mock AI inference or simulated analysis is present in code:

- Provider interfaces (`ILLMProvider`, `ISearchProvider`, `IContentFetchProvider`) are pure TypeScript interfaces.
- Pipeline stage interfaces (`IInputIngestionStage`, `IClaimExtractor`, etc.) define contracts without speculative implementations.

---

## 4. Pending Functionality (Strict Scope Exclusions for Step 2)

As specified in the architectural guidelines, the following are deliberately deferred to future development phases:

- Live LLM API calls and prompt templates
- Search engine API integrations
- Live OCR image scanning
- Database migrations, ORM schemas (Prisma/Drizzle), and SQL tables
- Background job runners / orchestration daemons
- Investigation UI and interactive graph visualization
