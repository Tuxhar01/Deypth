# Ghostwriter v2 — Implementation Status Matrix

_Last updated: 2026-11-23 (Step 4 PostgreSQL Persistence & Relational Repositories Completed)_

This document maintains an accurate, verifiable record of what has been implemented, what is currently mocked/stubbed, and what is planned for subsequent milestones.

---

## 1. Status Overview

```
[● Fully Implemented]  [◐ Interface / Contract Only]  [○ Pending Implementation]
```

| Area             | Component                     | Status | Details                                                                                                    |
| :--------------- | :---------------------------- | :----: | :--------------------------------------------------------------------------------------------------------- |
| **Monorepo**     | pnpm Workspaces               |   ●    | Configured with `apps/*` and `packages/*`                                                                  |
| **Monorepo**     | TypeScript Strict Mode        |   ●    | Shared `tsconfig.base.json` with strict flags enabled                                                      |
| **Monorepo**     | ESLint & Prettier             |   ●    | ESLint 9 flat config, Prettier with check/format scripts                                                   |
| **Monorepo**     | Vitest Test Suite             |   ●    | Workspace-wide runner; 114 passing tests across 14 test suites                                             |
| **Domain**       | Context-Gap Taxonomies        |   ●    | 5 signature categories modeled in Zod with descriptions                                                    |
| **Domain**       | Document & OCR Models         |   ●    | `DocumentRecord`, `NormalizedBoundingBox`, `OcrRegion`, `ScreenshotCropLimitation`                         |
| **Domain**       | Factual vs Framing Status     |   ●    | `FactualStatus` and `FramingStatus` rigorously separated                                                   |
| **Domain**       | Atomic Claims & Graph         |   ●    | `AtomicClaim`, `ClaimRelationship` with self-reference rejection                                           |
| **Domain**       | Source Lineage & Quality      |   ●    | `SourceLineage`, circular reporting check, `SourceQualityClassification`                                   |
| **Domain**       | Confidence Handling           |   ●    | Raw model score isolated from calibrated bands; `UNCALIBRATED` lifecycle default                           |
| **Domain**       | Timeline Events               |   ●    | `TimelineEvent` with chronological indexes and claim/span linkage                                          |
| **Domain**       | Verification & Citations      |   ●    | `EvidenceSpan`, `CitationRecord`, `DeterministicVerificationRecord`                                        |
| **Domain**       | Pipeline Runs & Errors        |   ●    | `PipelineRun`, `PipelineStageName` (10 stages), `PipelineError`                                            |
| **Contracts**    | 10 Stage I/O Schemas          |   ●    | Explicit typed input and output contracts for all 10 stages                                                |
| **Integrity**    | Cross-Record Validator        |   ●    | Deterministic relational validator enforcing cross-entity invariants                                       |
| **Verification** | Text Matcher & Normalizer     |   ●    | UTF-16 code units, smart quotes, dashes, non-breaking spaces, emoji surrogate pairs, word boundaries       |
| **Verification** | Span Verifier                 |   ●    | Exact slice check, normalized fallback with distinction, ambiguity & word boundary detection               |
| **Verification** | Citation Verifier             |   ●    | Validates source existence, snapshot hash, span bounds, verification record link, cross-span reuse defense |
| **Verification** | Comparison Enforcer           |   ●    | Withdraws unsupported factual and framing judgments if evidence is invalid or fabricated                   |
| **Verification** | Context-Gap Enforcer          |   ●    | Verifies original source and presented spans; prevents unverified gaps from publishing                     |
| **Providers**    | SSRF Security Guard           |   ●    | RFC 1918, 127.0.0.0/8, 169.254.169.254 network defense                                                     |
| **Providers**    | LLM / Search / Fetch Adapters |   ◐    | Interface definitions complete; real adapters pending                                                      |
| **Database**     | Database Config Schema        |   ●    | Zod validation for PostgreSQL connection strings                                                           |
| **Database**     | Database Tables & Migrations  |   ●    | 14 relational tables, migrations runner, composite FKs, immutability, check constraints, pg-mem env        |
| **Database**     | Repositories Layer            |   ●    | Typed repository interfaces and PostgreSQL implementations with transactions and Zod parsing               |
| **Evaluation**   | Benchmark Case Schema         |   ●    | Zod schema for evaluation datasets and metrics                                                             |
| **Evaluation**   | Test Evaluation Harness       |   ◐    | Interface definitions complete; dataset files pending                                                      |
| **Web**          | Next.js 15 App Shell          |   ●    | App Router, placeholder page, environment validation                                                       |
| **Web**          | Investigation UI              |   ○    | Strictly excluded from Step 4 per scope boundary                                                           |
| **Pipeline**     | Live Orchestration Engine     |   ○    | Scheduled for future milestone                                                                             |

---

## 2. Implemented Functionality (Steps 1, 2 & 3)

1. **Deterministic Evidence & Citation Verification Engine (`packages/verification/`)**:
   - `text-matcher.ts`:
     - UTF-16 code unit offset indexing applied consistently across all components.
     - Unicode normalization (NFC, smart quotes, typographical dashes, non-breaking spaces).
     - Whitespace normalization with exact character-by-character index mapping back to raw source text.
     - Non-BMP characters (surrogate pairs like `📈` and `⚠️`) accurately accounted for in offsets.
     - Word boundary validation (`isAtWordBoundaries()`) preventing partial-word substring false positives.
     - Repeated quotation ambiguity detection: if text occurs multiple times and offsets are missing or wrong, flags `AMBIGUOUS_MATCH` rather than arbitrarily assigning an offset.
   - `span-verifier.ts`:
     - Positional bounds check: $0 \le startOffset < endOffset \le snapshot.length$.
     - Snapshot SHA-256 verification: rejects tampered snapshots with `SOURCE_SNAPSHOT_MISMATCH`.
     - Exact match verification: emits `EXACT_MATCH_VERIFIED` with `matchType: 'EXACT'`.
     - Normalized match verification: emits `NORMALIZED_MATCH_VERIFIED` with `matchType: 'NORMALIZED'` and explicit audit notes indicating it is NOT certified as byte-for-byte quotation.
   - `citation-verifier.ts`:
     - Requires source existence, snapshot hash match, evidence span existence, text slice match, and matching verification record.
     - Enforces mandatory `sourceId` and `snapshotHashSha256` bindings on successful verification records.
     - Enforces verification record internal consistency across status, matchType, and span hashes.
     - Performs independent evidence revalidation against stored snapshots to detect and reject forged verification records (`VERIFICATION_RECORD_FORGED`).
     - Prevents cross-span authorization (`RECORD_REUSED_ACROSS_SPANS`): a verification record issued for Span A cannot authorize Span B.
     - Emits explicit typed rejection codes.
   - `comparison-enforcer.ts`:
     - Enforces deterministic boundaries on claim-source comparisons.
     - Enforces strict source binding: `span.sourceId === comparison.sourceId`; rejects cross-source evidence even with identical text.
     - Validates comparison source snapshot hash against recorded source hash.
     - If evidence is fabricated, missing, or fails verification, automatically withdraws unsupported factual judgments (`factualStatus` -> `UNVERIFIABLE`), withdraws unsupported framing judgments to neutral status (`framingStatus` -> `UNDETERMINED`), and resets confidence to uncalibrated with unavailable calibrated band (`calibratedBand` -> `undefined`, `calibrationStatus` -> `UNCALIBRATED`).
     - Keeps structural quotation verification separate from semantic assessment.
   - `context-gap-enforcer.ts`:
     - Enforces that context gaps must have valid claim references, supported categories, mandatory explicit verified comparisons linked to the same claim and original source, deterministically verified original-source spans, and deterministically verified presented spans.
     - Enforces snapshot existence and SHA-256 integrity for both presented and original sources.
     - Fails closed on any missing reference; rejects publishing context gaps as verified if any check fails; does not fabricate replacement evidence.

2. **Core Domain Model & Stage Contracts (`packages/core/`)**:
   - `DocumentRecord`, `NormalizedBoundingBox`, `OcrRegion`, `ScreenshotCropLimitation`.
   - `AtomicClaim` with separation of `FactualStatus` and `FramingStatus` (including neutral `UNDETERMINED` default and withdrawal status).
   - `EvidenceSource`, `SourceLineage` (circular reporting detection), `SourceQualityClassification`.
   - `ConfidenceAssessment` with quarantined raw model score, unavailable calibrated band for uncalibrated status, and strict invariant requiring `EMPIRICALLY_CALIBRATED` before `calibratedBand` can be populated.
   - 10-stage typed input/output contracts in `stage-contracts.ts`.
   - Cross-record referential integrity validator in `cross-record-validator.ts`.

3. **PostgreSQL Persistence & Relational Repositories (`packages/db/`)**:
   - `001_initial_schema.sql`: 14 relational tables with primary keys, indexes, foreign keys, and composite constraints.
   - Cross-investigation isolation enforced via composite foreign keys `(claim_id, investigation_id)` and `(source_id, investigation_id)` across comparisons, citations, and context gaps.
   - Source snapshot immutability enforced at database and repository levels (`SnapshotImmutabilityError`).
   - CHECK constraints on confidence calibration, citation verification bindings, and gap publishing prerequisites.
   - Transactional migration runner with `schema_migrations` tracking.
   - Fully typed repositories (`PgInvestigationRepository`, `PgDocumentClaimRepository`, `PgEvidenceRepository`, `PgVerificationRepository`, `PgComparisonGapRepository`, `PgPipelineRunRepository`) with Zod boundary validation.
   - Dual-mode environment: connects to real PostgreSQL when `DATABASE_URL` is set, or runs seamlessly in an isolated `pg-mem` in-memory environment for zero-dependency CI and local test execution.

4. **Verification Suite**:
   - 114 automated unit, integration, and adversarial tests across 14 test suites.

---

## 3. Mocked / Stubbed Functionality

No mock AI inference exists:

- Provider interfaces (`ILLMProvider`, `ISearchProvider`, `IContentFetchProvider`) remain pure TypeScript interfaces.
- Pipeline step interfaces define contracts without speculative implementations.

---

## 4. Pending Functionality (Strict Scope Exclusions for Step 4)

As specified in the architectural guidelines, the following are deliberately deferred to future development phases:

- Live LLM API calls and prompt templates
- Search engine API integrations
- Live OCR image scanning
- Background job runners / orchestration daemons
- Investigation UI and interactive graph visualization
- User authentication and authorization flows
