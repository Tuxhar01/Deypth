# Ghostwriter v2 — Domain Entities & Pipeline Stage Contracts

## 1. Overview & Architectural Principles

This document defines the formal data contracts, stage boundaries, and relational invariants governing the Ghostwriter v2 investigation pipeline.

### Core Tenets

1. **Deterministic Verification Inviolability**: Structural validation via Zod confirms syntax; semantic truth and citation verification require deterministic offset matching and SHA-256 cryptographic hashes.
2. **Separation of Accuracy and Framing**: An atomic claim may be factually accurate while simultaneously functioning as a misleading omission due to truncated context.
3. **Calibrated Uncertainty**: Raw model scores are strictly quarantined for internal telemetry and never surfaced as calibrated confidence. Systems must gracefully handle unknown dates and insufficient evidence.
4. **Stable Reference Propagation**: Data passes through the 10 pipeline stages via stable UUID references rather than copying full historical payloads across stage boundaries.

---

## 2. Core Domain Entities

```mermaid
erDiagram
    InvestigationInput ||--|| DocumentRecord : ingests_to
    DocumentRecord ||--o{ OcrRegion : contains
    DocumentRecord ||--o| ScreenshotCropLimitation : characterized_by
    DocumentRecord ||--o{ AtomicClaim : yields
    AtomicClaim ||--o{ ClaimRelationship : participates_in
    AtomicClaim ||--o{ DiscoveredSourceCandidate : seeds
    DiscoveredSourceCandidate ||--|| EvidenceSource : resolves_to
    EvidenceSource ||--o| SourceLineage : tracks
    EvidenceSource ||--o| SourceQualityClassification : evaluated_by
    EvidenceSource ||--o{ EvidenceSpan : provides
    AtomicClaim ||--o{ ClaimSourceComparison : compared_in
    AtomicClaim ||--o{ MissingContextGap : suffers_from
    EvidenceSpan ||--o{ MissingContextGap : provides_missing_context
    EvidenceSpan ||--|| DeterministicVerificationRecord : audits
    AtomicClaim ||--o{ CitationRecord : backed_by
    EvidenceSpan ||--o{ CitationRecord : cited_in
    InvestigationReport ||--o{ AtomicClaim : summarizes
    InvestigationReport ||--o{ MissingContextGap : exposes
```

### 2.1 Provenance & Origin Tagging (`packages/core/src/domain/provenance.ts`)

Every persistent record carries a `ContentOrigin`:

| Origin                       | Meaning                                                    | Trust Boundary          |
| :--------------------------- | :--------------------------------------------------------- | :---------------------- |
| `USER_INPUT`                 | Submitted by the user/investigator                         | Untrusted input         |
| `EXTERNAL_UNTRUSTED`         | Ingested from external search/scraping                     | Hostile/untrusted       |
| `MODEL_GENERATED`            | Inferred or structured by an LLM                           | Speculative, unverified |
| `DETERMINISTICALLY_VERIFIED` | Computed and validated by cryptographic/deterministic code | Authoritative truth     |

### 2.2 Documents, OCR & Cropping (`packages/core/src/domain/document.ts`)

- `DocumentRecord`: The immutable artifact representing ingested text, HTML, or images with its SHA-256 content hash.
- `NormalizedBoundingBox`: Relative coordinates $[0.0, 1.0]$ with geometric invariants $x_{min} < x_{max}$ and $y_{min} < y_{max}$.
- `OcrRegion`: Text extracted from an image with bounding box, reading order index, and OCR engine confidence.
- `ScreenshotCropLimitation`: Detects whether screenshots intentionally crop out chart axes, legends, baseline years, or explanatory footnotes.

### 2.3 Atomic Claims & Relationships (`packages/core/src/domain/claim.ts`)

- `AtomicClaim`: Discrete asserted proposition extracted from the document.
  - `factualStatus`: `FACTUALLY_ACCURATE`, `FACTUALLY_INACCURATE`, `PARTIALLY_ACCURATE`, `UNVERIFIABLE`.
  - `framingStatus`: `ACCURATELY_FRAMED`, `MISLEADING_OMISSION`, `DECONTEXTUALIZED`, `EXAGGERATED_MAGNITUDE`, `DISTORTED_DENOMINATOR`, `UNDETERMINED` (neutral default and withdrawal status).
- `ClaimRelationship`: Directed edge between claims (`SUPPORTS`, `CONTRADICTS`, `QUALIFIES`, `REFINES`, `CHRONOLOGICALLY_SUPERSEDES`). Self-referencing loops are strictly prohibited ($sourceClaimId \neq targetClaimId$).

### 2.4 Evidence Sources, Lineage & Quality (`packages/core/src/domain/source.ts`)

- `EvidenceSource`: Immutable external reference with snapshot hash and nullable `publishedAt` (unknown dates remain unknown; never defaulted to the current time).
- `SourceLineage`: Tracks original publishers, syndication chains, circular reporting, and independent corroboration status.
- **Rule on Independence**: Independent corroboration is **not** inferred from distinct domains; wire service reprints and circular citations are flagged as non-independent.

### 2.5 Verification & Citations (`packages/core/src/domain/verification.ts`)

- `EvidenceSpan`: Exact substring text, character offsets `[startOffset, endOffset]`, and SHA-256 span hash.
- `DeterministicVerificationRecord`: Audit record emitted by `DeterministicSpanVerifier` verifying substring match and hash integrity. Successful records strictly require `sourceId` and `snapshotHashSha256` bindings, and status/matchType consistency.
- `CitationRecord`: Connects claims to evidence spans. **Invariant**: A citation cannot claim `EXACT_MATCH_VERIFIED` or `NORMALIZED_MATCH_VERIFIED` status without pointing to a valid matching verification record with matching source and snapshot hash bindings, independently revalidated.

### 2.6 Confidence & Calibration (`packages/core/src/domain/confidence.ts`)

- `rawModelScore`: Internal audit score (0.0 to 1.0) reported by models. Never exposed as calibrated confidence.
- `calibratedBand`: Standardized band (`VERY_LOW`, `LOW`, `MEDIUM`, `HIGH`, `VERY_HIGH`). Unavailable (`undefined`/`null`) by default in uncalibrated states.
- `calibrationStatus`: `UNCALIBRATED`, `HEURISTICALLY_ESTIMATED`, `EMPIRICALLY_CALIBRATED`. Defaults to `UNCALIBRATED`.
- **Calibration Invariant**: `calibratedBand` may ONLY be populated when `calibrationStatus === 'EMPIRICALLY_CALIBRATED'`. Uncalibrated assessments never assert calibrated confidence.

---

## 3. Stage Boundaries & Contracts

The 10 stages communicate via typed Zod schemas defined in `packages/core/src/contracts/stage-contracts.ts`:

```mermaid
flowchart TD
    S1["1. Input Ingestion"] -->|"DocumentRecord"| S2["2. Claim Extraction"]
    S2 -->|"AtomicClaim[]"| S3["3. Claim Relationship Analysis"]
    S2 -->|"Claim IDs"| S4["4. Source Discovery"]
    S4 -->|"Candidate URLs"| S5["5. Evidence Collection"]
    S5 -->|"EvidenceSource[]"| S6["6. Source Quality Analysis"]
    S2 & S5 --> S7["7. Claim-Source Comparison"]
    S7 -->|"Comparisons"| S8["8. Missing Context Detection"]
    S8 & S5 --> S9["9. Deterministic Verification"]
    S9 -->|"Verifications & Citations"| S10["10. Report Reconstruction"]
```

| Stage                      | Input Schema                           | Output Schema                           | Primary Responsibility                                   |
| :------------------------- | :------------------------------------- | :-------------------------------------- | :------------------------------------------------------- |
| **1. Input Ingestion**     | `InputIngestionInputSchema`            | `InputIngestionOutputSchema`            | Ingests raw input and creates hashed `DocumentRecord`    |
| **2. Claim Extraction**    | `ClaimExtractionInputSchema`           | `ClaimExtractionOutputSchema`           | Extracts atomic claims with factual and framing statuses |
| **3. Claim Relationships** | `ClaimRelationshipAnalysisInputSchema` | `ClaimRelationshipAnalysisOutputSchema` | Builds directed graph of semantic claim edges            |
| **4. Source Discovery**    | `SourceDiscoveryInputSchema`           | `SourceDiscoveryOutputSchema`           | Emits ranked candidates from search/archives             |
| **5. Evidence Collection** | `EvidenceCollectionInputSchema`        | `EvidenceCollectionOutputSchema`        | Fetches content with SSRF guard and creates snapshots    |
| **6. Source Quality**      | `SourceQualityAnalysisInputSchema`     | `SourceQualityAnalysisOutputSchema`     | Evaluates lineage, circularity, and editorial standards  |
| **7. Claim-Source Comp**   | `ClaimSourceComparisonInputSchema`     | `ClaimSourceComparisonOutputSchema`     | Cross-examines circulating text against source snapshots |
| **8. Context Gap Det.**    | `MissingContextDetectionInputSchema`   | `MissingContextDetectionOutputSchema`   | Categorizes omissions into the 5 core taxonomies         |
| **9. Deterministic Verif** | `DeterministicVerificationInputSchema` | `DeterministicVerificationOutputSchema` | Validates exact offsets and SHA-256 text hashes          |
| **10. Report Reconstruct** | `ReportReconstructionInputSchema`      | `ReportReconstructionOutputSchema`      | Emits final report with explicit uncertainty notes       |

---

## 4. Referential Integrity Rules

Referential integrity across the investigation dataset is enforced by `validateInvestigationReferentialIntegrity()`:

1. **Entity ID Uniqueness**: No two entities across any schema may share the same UUID.
2. **Document References**: Every claim's `documentId` must resolve to an ingested document.
3. **Claim Relationships**: Source and target claim IDs must exist and cannot be identical.
4. **Source References**: Every evidence span's `sourceId` must resolve to a stored source.
5. **Span Offset Invariants**: $startOffset < endOffset$.
6. **Missing Context References**: Every context gap must reference an existing claim ID and valid original evidence span ID.
7. **Verification Honesty**: A citation marked `EXACT_MATCH_VERIFIED` must link to an existing `DeterministicVerificationRecord` whose status is strictly `EXACT_MATCH_VERIFIED`.
8. **Lineage Independence Validity**: A source cannot assert `INDEPENDENT_PRIMARY` or `INDEPENDENT_CORROBORATION` if `isCircularReporting` is true or if `citingOriginalUrl` points to another evidence source.
9. **Timeline References**: Related claim IDs and span IDs in timeline events must resolve to existing records.

### Database Layer Responsibilities (Deferred to Future Step)

The following constraints must be enforced by PostgreSQL foreign keys and constraints during database implementation:

## 4. Database Mapping & Invariants

PostgreSQL persistence for all core domain contracts is implemented in `packages/db` via versioned migrations (`001_initial_schema.sql`). Full documentation is available in [docs/database.md](file:///c:/Users/Tushar%20Kumar/Desktop/GhostWriter/docs/database.md).

Key relational mappings and constraints:

- `FOREIGN KEY (document_id) REFERENCES input_documents(id) ON DELETE SET NULL`
- `FOREIGN KEY (source_claim_id) REFERENCES atomic_claims(id) ON DELETE CASCADE`
- `CONSTRAINT chk_no_self_reference CHECK (source_claim_id <> target_claim_id)`
- `FOREIGN KEY (source_id) REFERENCES evidence_sources(id) ON DELETE CASCADE`
- `CONSTRAINT chk_span_offsets CHECK (start_offset >= 0 AND end_offset > start_offset)`
- `CONSTRAINT chk_claim_confidence_calibration CHECK ((confidence_calibrated_band IS NULL) OR (confidence_calibration_status = 'EMPIRICALLY_CALIBRATED'))`
- `CONSTRAINT chk_citation_verified_requirements CHECK ((verification_status NOT IN ('EXACT_MATCH_VERIFIED', 'NORMALIZED_MATCH_VERIFIED')) OR (verification_record_id IS NOT NULL))`
- `CONSTRAINT chk_gap_verified_requirements CHECK ((is_verified = FALSE) OR (original_evidence_span_id IS NOT NULL AND presented_span_id IS NOT NULL AND comparison_id IS NOT NULL))`
- Cross-investigation composite foreign keys: `FOREIGN KEY (claim_id, investigation_id) REFERENCES atomic_claims(id, investigation_id)` and `FOREIGN KEY (source_id, investigation_id) REFERENCES evidence_sources(id, investigation_id)`.

---

## 5. Schema Versioning Considerations

- All schemas are designed with backward compatibility in mind.
- Optional fields with defaults (e.g. `confidence`, `origin`, `timelineEvents`) allow schemas to evolve without breaking existing persisted state.
- Minor version upgrades will only introduce optional fields. Breaking changes require versioned stage endpoints (e.g., `v1`, `v2`).
- Database migrations use sequential numbering (`001_initial_schema.sql`) tracked inside `schema_migrations` with transactional rollback.
