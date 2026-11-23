# Ghostwriter v2 — Implementation Status Matrix

_Last updated: 2026-11-23 (Step 3 Deterministic Verification Engine Completed)_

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
| **Monorepo**     | Vitest Test Suite             |   ●    | Workspace-wide runner; 80 passing tests across 11 test suites                                              |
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
| **Database**     | Database Tables & Migrations  |   ○    | Strictly excluded from Step 3 per scope boundary                                                           |
| **Evaluation**   | Benchmark Case Schema         |   ●    | Zod schema for evaluation datasets and metrics                                                             |
| **Evaluation**   | Test Evaluation Harness       |   ◐    | Interface definitions complete; dataset files pending                                                      |
| **Web**          | Next.js 15 App Shell          |   ●    | App Router, placeholder page, environment validation                                                       |
| **Web**          | Investigation UI              |   ○    | Strictly excluded from Step 3 per scope boundary                                                           |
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
     - Prevents cross-span authorization (`RECORD_REUSED_ACROSS_SPANS`): a verification record issued for Span A cannot authorize Span B.
     - Emits explicit rejection codes (`SOURCE_NOT_FOUND`, `SNAPSHOT_HASH_MISMATCH`, `SPAN_NOT_FOUND`, `SPAN_SOURCE_MISMATCH`, `SPAN_OUT_OF_BOUNDS`, `TEXT_MISMATCH`, `VERIFICATION_RECORD_MISSING`, `VERIFICATION_RECORD_SPAN_MISMATCH`, `VERIFICATION_RECORD_SOURCE_MISMATCH`, `VERIFICATION_RECORD_SNAPSHOT_MISMATCH`, `VERIFICATION_FAILED`, `RECORD_REUSED_ACROSS_SPANS`).
   - `comparison-enforcer.ts`:
     - Enforces deterministic boundaries on claim-source comparisons.
     - If evidence is fabricated, missing, or fails verification, automatically withdraws unsupported factual judgments (`factualStatus` -> `UNVERIFIABLE`), withdraws unsupported framing judgments (`framingStatus` -> `DECONTEXTUALIZED`), and downgrades confidence to `VERY_LOW`.
     - Keeps structural quotation verification separate from semantic assessment.
   - `context-gap-enforcer.ts`:
     - Enforces that context gaps must have valid claim references, supported categories, traceable comparisons, verified original-source spans, and verified presented spans.
     - Rejects publishing context gaps as verified if any check fails; does not fabricate replacement evidence.

2. **Core Domain Model & Stage Contracts (`packages/core/`)**:
   - `DocumentRecord`, `NormalizedBoundingBox`, `OcrRegion`, `ScreenshotCropLimitation`.
   - `AtomicClaim` with separation of `FactualStatus` and `FramingStatus`.
   - `EvidenceSource`, `SourceLineage` (circular reporting detection), `SourceQualityClassification`.
   - `ConfidenceAssessment` with quarantined raw model score and uncalibrated default.
   - 10-stage typed input/output contracts in `stage-contracts.ts`.
   - Cross-record referential integrity validator in `cross-record-validator.ts`.

3. **Verification Suite**:
   - 80 automated unit and adversarial tests across 11 test suites.

---

## 3. Mocked / Stubbed Functionality

No mock AI inference exists:

- Provider interfaces (`ILLMProvider`, `ISearchProvider`, `IContentFetchProvider`) remain pure TypeScript interfaces.
- Pipeline step interfaces define contracts without speculative implementations.

---

## 4. Pending Functionality (Strict Scope Exclusions for Step 3)

As specified in the architectural guidelines, the following are deliberately deferred to future development phases:

- Live LLM API calls and prompt templates
- Search engine API integrations
- Live OCR image scanning
- Database migrations, ORM schemas (Prisma/Drizzle), and SQL tables
- Background job runners / orchestration daemons
- Investigation UI and interactive graph visualization
