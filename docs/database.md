# Ghostwriter v2 — Database Architecture & Persistence Specification

_Last updated: 2026-11-23 (Step 4 Database Milestone)_

## 1. Architectural Overview & Design Philosophy

The Ghostwriter persistence layer provides Supabase-compatible PostgreSQL persistence for investigation data, atomic claims, evidence sources, immutable snapshots, deterministic verification records, and pipeline execution history.

Persistence is designed around five foundational tenets:

1. **Relational Rigor Over JSON Blobs**: Entities and their essential relationships (investigations, input documents, atomic claims, evidence sources, snapshots, spans, comparisons, verification records, citations, and context gaps) are modeled as first-class relational tables with foreign keys and composite constraints. JSONB is reserved exclusively for genuinely variable payloads (e.g., OCR bounding boxes, syndication arrays, pipeline error context).
2. **Deterministic Immutability**: Source snapshots (`source_snapshots`) are write-once, immutable artifacts. Once a raw snapshot with a cryptographic SHA-256 hash is recorded for an evidence source, it cannot be silently modified or replaced. Any update attempt raises an explicit `SnapshotImmutabilityError`.
3. **Cross-Investigation Isolation**: Entities within an investigation cannot cross-link to claims or evidence from another investigation. This invariant is enforced structurally at the database level via composite keys (`UNIQUE (id, investigation_id)`) and composite foreign keys on dependent tables (`claim_source_comparisons`, `citations`, `missing_context_gaps`).
4. **Layered Invariant Defense**: The system establishes a strict separation between database constraints and application-level verification guarantees. The database enforces referential validity, hash formatting, and structural prerequisites (e.g., verified context gaps must possess original and presented spans). The application layer (`@ghostwriter/verification`) enforces cryptographically revalidated UTF-16 substring matching and audit provenance before allowing records to transition to verified state.
5. **Zero Cloud Account Dependency**: Ghostwriter's persistence operates with any standard PostgreSQL 14+ instance (including local PostgreSQL, Docker, or Supabase PostgreSQL). An isolated in-memory PostgreSQL test suite (`pg-mem`) is provided out-of-the-box so full test suites pass reliably in local development and CI without requiring hosted cloud credentials.

---

## 2. Relational Schema & Entity Relationship Model

```mermaid
erDiagram
    investigations ||--o{ input_documents : "contains"
    investigations ||--o{ atomic_claims : "owns"
    investigations ||--o{ claim_relationships : "organizes"
    investigations ||--o{ evidence_sources : "discovers"
    investigations ||--o{ claim_source_comparisons : "evaluates"
    investigations ||--o{ citations : "contains"
    investigations ||--o{ missing_context_gaps : "exposes"
    investigations ||--o{ pipeline_runs : "tracks"

    input_documents ||--o{ atomic_claims : "yields"
    atomic_claims ||--o{ claim_relationships : "source_claim"
    atomic_claims ||--o{ claim_relationships : "target_claim"
    atomic_claims ||--o{ claim_source_comparisons : "compares"
    atomic_claims ||--o{ citations : "cites"
    atomic_claims ||--o{ missing_context_gaps : "subject_of"

    evidence_sources ||--|| source_snapshots : "stored_content"
    evidence_sources ||--o{ evidence_spans : "contains"
    evidence_sources ||--o{ claim_source_comparisons : "compared_against"
    evidence_sources ||--o{ citations : "referenced_in"

    evidence_spans ||--o{ deterministic_verification_records : "audited_by"
    evidence_spans ||--o{ citations : "spans"
    evidence_spans ||--o{ missing_context_gaps : "presented_span"
    evidence_spans ||--o{ missing_context_gaps : "original_span"

    claim_source_comparisons ||--o{ missing_context_gaps : "supports"
    deterministic_verification_records ||--o{ citations : "authorizes"
    pipeline_runs ||--o{ pipeline_stages : "executes"
```

---

## 3. Table Catalog & Constraint Specifications

### 3.1 `investigations`

The root anchor of every investigation run.

- `id` (UUID PRIMARY KEY): Stable investigation identifier.
- `target_claim_or_event` (TEXT NOT NULL): The headline claim, circulating quote, or event being investigated.
- `status` (VARCHAR(50) NOT NULL): Lifecycle state (`CREATED`, `IN_PROGRESS`, `COMPLETED`, `FAILED`, `ARCHIVED`).
- `metadata` (JSONB NOT NULL DEFAULT '{}'): Flexible investigation tags, priority, or user notes.
- `created_at` / `updated_at` (TIMESTAMPTZ NOT NULL DEFAULT NOW()).

### 3.2 `input_documents`

Ingested primary inputs (text, raw HTML, or screenshots).

- `id` (UUID PRIMARY KEY): Document identifier.
- `investigation_id` (UUID NOT NULL REFERENCES `investigations(id)` ON DELETE CASCADE).
- `input_id` (UUID NOT NULL): Logical batch or ingestion submission ID.
- `mime_type` (VARCHAR(100) NOT NULL): Document MIME format (`text/plain`, `image/png`, `text/html`).
- `raw_content` (TEXT NOT NULL): Ingested raw text or base64 representation.
- `content_hash_sha256` (VARCHAR(64) NOT NULL): SHA-256 hash. `CHECK (LENGTH(content_hash_sha256) = 64)`.
- `origin` (VARCHAR(50) NOT NULL DEFAULT 'USER_INPUT'): Provenance tier.
- `ocr_regions` (JSONB NOT NULL DEFAULT '[]'): Normalized bounding box regions.
- `crop_limitation` (JSONB): Visual screenshot crop markers (e.g. cropped chart axes, legends, footnotes).
- `ingested_at` (TIMESTAMPTZ NOT NULL DEFAULT NOW()).

### 3.3 `atomic_claims`

Extracted individual propositions.

- `id` (UUID PRIMARY KEY): Claim identifier.
- `investigation_id` (UUID NOT NULL REFERENCES `investigations(id)` ON DELETE CASCADE).
- `document_id` (UUID REFERENCES `input_documents(id)` ON DELETE SET NULL): Parent input document if extracted from an input document.
- `claim_text` (TEXT NOT NULL): Verbatim or extracted claim statement.
- `span_start_offset` / `span_end_offset` (INT): Character offsets in original document.
- `factual_status` (VARCHAR(50) NOT NULL DEFAULT 'UNVERIFIABLE'): Factual accuracy status (`FACTUALLY_ACCURATE`, `FACTUALLY_INACCURATE`, `PARTIALLY_ACCURATE`, `UNVERIFIABLE`).
- `framing_status` (VARCHAR(50) NOT NULL DEFAULT 'UNDETERMINED'): Contextual framing status (`ACCURATELY_FRAMED`, `MISLEADING_OMISSION`, `DECONTEXTUALIZED`, `EXAGGERATED_MAGNITUDE`, `DISTORTED_DENOMINATOR`, `UNDETERMINED`).
- `confidence_raw_model_score` (DOUBLE PRECISION): Quarantined raw model score (0.0 to 1.0).
- `confidence_evidence_quality_score` (DOUBLE PRECISION): Evidence density score (0.0 to 1.0).
- `confidence_calibrated_band` (VARCHAR(50)): Calibrated band (`VERY_LOW`, `LOW`, `MEDIUM`, `HIGH`, `VERY_HIGH`). Nullable.
- `confidence_calibration_status` (VARCHAR(50) NOT NULL DEFAULT 'UNCALIBRATED'): Calibration status (`UNCALIBRATED`, `HEURISTICALLY_ESTIMATED`, `EMPIRICALLY_CALIBRATED`).
- `confidence_audit_rationale` (TEXT): Audit trail describing calibration method.
- `origin` (VARCHAR(50) NOT NULL DEFAULT 'MODEL_GENERATED').
- `extracted_at` (TIMESTAMPTZ NOT NULL DEFAULT NOW()).
- **Constraints**:
  - `UNIQUE (id, investigation_id)`: Enables composite foreign key enforcement.
  - `chk_claim_confidence_calibration`: `CHECK ((confidence_calibrated_band IS NULL) OR (confidence_calibration_status = 'EMPIRICALLY_CALIBRATED'))`. Enforces the critical invariant that calibrated bands cannot be asserted without empirical calibration.

### 3.4 `claim_relationships`

Directed graph of relationships between atomic claims.

- `id` (UUID PRIMARY KEY): Edge identifier.
- `investigation_id` (UUID NOT NULL REFERENCES `investigations(id)` ON DELETE CASCADE).
- `source_claim_id` / `target_claim_id` (UUID NOT NULL REFERENCES `atomic_claims(id)` ON DELETE CASCADE).
- `relationship_type` (VARCHAR(50) NOT NULL): Relationship type (`SUPPORTS`, `CONTRADICTS`, `QUALIFIES`, `REFINES`, `CHRONOLOGICALLY_SUPERSEDES`).
- `rationale` (TEXT NOT NULL): Explanation of relationship.
- **Constraints**:
  - `chk_no_self_reference`: `CHECK (source_claim_id <> target_claim_id)`. Prevents self-referencing loops.
  - `fk_rel_source_claim`: `FOREIGN KEY (source_claim_id, investigation_id) REFERENCES atomic_claims(id, investigation_id) ON DELETE CASCADE`.
  - `fk_rel_target_claim`: `FOREIGN KEY (target_claim_id, investigation_id) REFERENCES atomic_claims(id, investigation_id) ON DELETE CASCADE`.
  - `UNIQUE (source_claim_id, target_claim_id, relationship_type)`. Prevents cross-investigation claims in relationship edges.

### 3.5 `evidence_sources`

External reference sources discovered during investigation.

- `id` (UUID PRIMARY KEY): Source identifier.
- `investigation_id` (UUID NOT NULL REFERENCES `investigations(id)` ON DELETE CASCADE).
- `url` (TEXT NOT NULL): Canonical source URL.
- `title` (TEXT NOT NULL): Document or page title.
- `published_at` (TIMESTAMPTZ): Original publication date. Nullable; unknown dates remain unknown and are never fabricated.
- `retrieved_at` (TIMESTAMPTZ NOT NULL DEFAULT NOW()): Ingestion timestamp.
- `snapshot_hash_sha256` (VARCHAR(64) NOT NULL): Hash of retrieved content.
- `trust_tier` (VARCHAR(50) NOT NULL DEFAULT 'UNKNOWN_UNVERIFIED'): Trust tier.
- `origin` (VARCHAR(50) NOT NULL DEFAULT 'EXTERNAL_UNTRUSTED').
- `original_publisher` (TEXT): Upstream original publisher.
- `syndication_chain` (JSONB NOT NULL DEFAULT '[]'): Wire service reprint chain.
- `is_circular_reporting` (BOOLEAN NOT NULL DEFAULT FALSE): Circular reporting flag.
- `corroboration_status` (VARCHAR(50) NOT NULL DEFAULT 'UNCONFIRMED_INDEPENDENCE'): Independence status.
- `independence_rationale` (TEXT): Explanation of independence analysis.
- `domain_verification` (VARCHAR(50)): Domain verification status.
- `has_editorial_process` (BOOLEAN): Editorial review flag.
- `quality_classification_rationale` (TEXT): Classification notes.
- **Constraints**:
  - `UNIQUE (id, investigation_id)`: Enables composite foreign key enforcement.
  - `CHECK (LENGTH(snapshot_hash_sha256) = 64)`.

### 3.6 `source_snapshots`

Immutable raw content storage.

- `source_id` (UUID PRIMARY KEY REFERENCES `evidence_sources(id)` ON DELETE CASCADE).
- `raw_content` (TEXT NOT NULL): Full unedited text content.
- `content_hash_sha256` (VARCHAR(64) NOT NULL): Verified SHA-256 hash.
- `stored_at` (TIMESTAMPTZ NOT NULL DEFAULT NOW()).
- **Constraints**:
  - `CHECK (LENGTH(content_hash_sha256) = 64)`.

### 3.7 `evidence_spans`

Exact text substrings extracted from evidence snapshots.

- `id` (UUID PRIMARY KEY): Span identifier.
- `source_id` (UUID NOT NULL REFERENCES `evidence_sources(id)` ON DELETE CASCADE).
- `exact_text` (TEXT NOT NULL): Quoted substring.
- `start_offset` (INT NOT NULL CHECK (start_offset >= 0)): UTF-16 start offset.
- `end_offset` (INT NOT NULL CHECK (end_offset > start_offset)): UTF-16 end offset.
- `span_hash_sha256` (VARCHAR(64) NOT NULL): Hash of exact quoted text.
- `origin` (VARCHAR(50) NOT NULL DEFAULT 'EXTERNAL_UNTRUSTED').
- `extracted_at` (TIMESTAMPTZ NOT NULL DEFAULT NOW()).
- **Constraints**:
  - `CHECK (LENGTH(span_hash_sha256) = 64)`.
  - `uq_evidence_span_source`: `UNIQUE (id, source_id)`.

### 3.8 `claim_source_comparisons`

Comparative analysis between a claim and an evidence source.

- `id` (UUID PRIMARY KEY): Comparison identifier.
- `investigation_id` (UUID NOT NULL): Investigation ID.
- `claim_id` (UUID NOT NULL): Target claim ID.
- `source_id` (UUID NOT NULL): Compared source ID.
- `divergence_notes` (TEXT NOT NULL): Explanation of differences or omissions.
- `comparison_status` (VARCHAR(50) NOT NULL DEFAULT 'UNVERIFIED'): Comparison status (`VERIFIED`, `UNVERIFIED`, `CONTRADICTED`, `INSUFFICIENT_EVIDENCE`).
- `is_enforced` (BOOLEAN NOT NULL DEFAULT FALSE): Flag indicating verification enforcement applied.
- `enforcement_reason` (TEXT): Audit rationale for enforcement decision.
- `matched_span_ids` (JSONB NOT NULL DEFAULT '[]'): Spans matching the claim.
- `omitted_span_ids` (JSONB NOT NULL DEFAULT '[]'): Spans omitted in the claim.
- `origin` (VARCHAR(50) NOT NULL DEFAULT 'MODEL_GENERATED').
- `created_at` (TIMESTAMPTZ NOT NULL DEFAULT NOW()).
- **Constraints**:
  - `FOREIGN KEY (claim_id, investigation_id) REFERENCES atomic_claims(id, investigation_id) ON DELETE CASCADE`.
  - `FOREIGN KEY (source_id, investigation_id) REFERENCES evidence_sources(id, investigation_id) ON DELETE CASCADE`.
  - `uq_comparison_claim_investigation`: `UNIQUE (id, claim_id, investigation_id)`.
  - Enforces cross-investigation isolation at the relational foreign-key layer.

### 3.9 `deterministic_verification_records`

Cryptographic and byte-offset verification audit logs.

- `id` (UUID PRIMARY KEY): Verification record identifier.
- `evidence_span_id` (UUID NOT NULL REFERENCES `evidence_spans(id)` ON DELETE CASCADE): Verified span.
- `source_id` (UUID NOT NULL REFERENCES `evidence_sources(id)` ON DELETE CASCADE): Verified source.
- `snapshot_hash_sha256` (VARCHAR(64) NOT NULL): Expected snapshot hash.
- `verification_status` (VARCHAR(50) NOT NULL): Result (`EXACT_MATCH_VERIFIED`, `NORMALIZED_MATCH_VERIFIED`, `FAILED_MISMATCH`, `SOURCE_SNAPSHOT_MISMATCH`).
- `match_type` (VARCHAR(50) NOT NULL): `EXACT`, `NORMALIZED`, or `NONE`.
- `calculated_hash_sha256` (VARCHAR(64) NOT NULL): Computed SHA-256 hash.
- `expected_hash_sha256` (VARCHAR(64) NOT NULL): Expected SHA-256 hash.
- `verified_at` (TIMESTAMPTZ NOT NULL DEFAULT NOW()).
- `audit_log` (TEXT NOT NULL): Step-by-step verification audit message.
- **Constraints**:
  - `CHECK (LENGTH(snapshot_hash_sha256) = 64)`.
  - `CHECK (LENGTH(calculated_hash_sha256) = 64)`.
  - `CHECK (LENGTH(expected_hash_sha256) = 64)`.
  - `uq_verif_record_span_source`: `UNIQUE (id, span_id, source_id)`.

### 3.10 `citations`

Authoritative links connecting claims to evidence spans.

- `id` (UUID PRIMARY KEY): Citation identifier.
- `investigation_id` (UUID NOT NULL): Investigation ID.
- `claim_id` (UUID NOT NULL): Cited claim ID.
- `source_id` (UUID NOT NULL): Referenced source ID.
- `evidence_span_id` (UUID NOT NULL REFERENCES `evidence_spans(id)` ON DELETE CASCADE): Referenced text span.
- `verification_record_id` (UUID REFERENCES `deterministic_verification_records(id)` ON DELETE SET NULL): Authorizing verification record.
- `verification_status` (VARCHAR(50) NOT NULL DEFAULT 'UNVERIFIED'): Verification status (`EXACT_MATCH_VERIFIED`, `NORMALIZED_MATCH_VERIFIED`, `UNVERIFIED`, `FAILED`).
- `created_at` (TIMESTAMPTZ NOT NULL DEFAULT NOW()).
- **Constraints**:
  - `FOREIGN KEY (claim_id, investigation_id) REFERENCES atomic_claims(id, investigation_id) ON DELETE CASCADE`.
  - `FOREIGN KEY (source_id, investigation_id) REFERENCES evidence_sources(id, investigation_id) ON DELETE CASCADE`.
  - `fk_citation_span_source`: `FOREIGN KEY (evidence_span_id, source_id) REFERENCES evidence_spans(id, source_id) ON DELETE CASCADE`.
  - `fk_citation_verif_record`: `FOREIGN KEY (verification_record_id, evidence_span_id, source_id) REFERENCES deterministic_verification_records(id, span_id, source_id) ON DELETE SET NULL`.
  - `chk_citation_verified_requirements`: `CHECK ((verification_status NOT IN ('EXACT_MATCH_VERIFIED', 'NORMALIZED_MATCH_VERIFIED')) OR (verification_record_id IS NOT NULL))`. A citation cannot claim verified status without an explicit verification record.

### 3.11 `missing_context_gaps`

Detected omissions and contextual distortion findings.

- `id` (UUID PRIMARY KEY): Context gap identifier.
- `investigation_id` (UUID NOT NULL): Investigation ID.
- `claim_id` (UUID NOT NULL): Subject claim ID.
- `comparison_id` (UUID REFERENCES `claim_source_comparisons(id)` ON DELETE SET NULL): Authorizing comparison.
- `category` (VARCHAR(50) NOT NULL): Taxonomy category (`MISSING_QUALIFIERS`, `OMITTED_TIME_PERIODS`, `CHANGED_DENOMINATORS`, `SELECTIVE_CROPPING`, `MISSING_SURROUNDING_TEXT`).
- `gap_description` (TEXT NOT NULL): Explanation of what was omitted.
- `presented_context` (TEXT NOT NULL): The version of context presented in circulating content.
- `original_source_context` (TEXT NOT NULL): The authentic original context.
- `presented_span_id` (UUID REFERENCES `evidence_spans(id)` ON DELETE SET NULL): Presented span reference.
- `original_evidence_span_id` (UUID REFERENCES `evidence_spans(id)` ON DELETE SET NULL): Original span reference.
- `severity` (VARCHAR(50) NOT NULL DEFAULT 'MEDIUM'): Severity (`LOW`, `MEDIUM`, `HIGH`, `CRITICAL`).
- `is_verified` (BOOLEAN NOT NULL DEFAULT FALSE): Publication verification flag.
- `enforcement_reason` (TEXT): Audit explanation.
- `detected_at` (TIMESTAMPTZ NOT NULL DEFAULT NOW()).
- **Constraints**:
  - `FOREIGN KEY (claim_id, investigation_id) REFERENCES atomic_claims(id, investigation_id) ON DELETE CASCADE`.
  - `fk_gap_comparison`: `FOREIGN KEY (comparison_id, claim_id, investigation_id) REFERENCES claim_source_comparisons(id, claim_id, investigation_id) ON DELETE SET NULL`.
  - `chk_gap_category`: Validates that `category` matches one of the five approved taxonomies.
  - `chk_gap_verified_requirements`: `CHECK ((is_verified = FALSE) OR (original_evidence_span_id IS NOT NULL AND presented_span_id IS NOT NULL AND comparison_id IS NOT NULL))`. A missing-context gap cannot be persisted as verified without both original and presented spans and an authorizing comparison.

### 3.12 `pipeline_runs` & `pipeline_stages`

Investigation workflow execution telemetry and stage history.

- `pipeline_runs`: Tracks overall run lifecycle (`current_stage`, `is_completed`, `has_failed`, `error_details`).
- `pipeline_stages`: Records atomic stage executions (`stage_name`, `status`, `started_at`, `completed_at`, `error_message`, `stage_metadata`).

---

## 4. Layered Invariant Guarantees: Database vs. Verification Engine

Ghostwriter defends evidence integrity through two coordinated enforcement layers:

| Requirement / Invariant           | Database Layer (PostgreSQL)                                                                          | Application Layer (`@ghostwriter/verification`)                                                                                     |
| :-------------------------------- | :--------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------- |
| **Referential Validity**          | Foreign keys ensure documents, claims, sources, and spans exist.                                     | Cross-record referential validator confirms graph coherence before dispatch.                                                        |
| **Cross-Investigation Isolation** | Composite foreign keys `(claim_id, investigation_id)` reject cross-investigation links.              | Cross-record validator verifies all entities share identical `investigationId`.                                                     |
| **Snapshot Immutability**         | Database unique constraint on `source_id` in `source_snapshots`.                                     | `PgEvidenceRepository` compares hash and rejects silent overwrite with `SnapshotImmutabilityError`.                                 |
| **Quotation Authenticity**        | Checks 64-character hex hash length and offset bounds (`end > start >= 0`).                          | `DeterministicSpanVerifier` checks character-by-character UTF-16 code units, Unicode normalization, and word boundaries.            |
| **Citation Authorization**        | Check constraint forbids `EXACT_MATCH_VERIFIED` status if `verification_record_id IS NULL`.          | `CitationVerifier` independently revalidates source snapshot and ensures verification record is bound to the exact same span.       |
| **Context Gap Publication**       | Check constraint forbids `is_verified = TRUE` without original span, presented span, and comparison. | `ContextGapEnforcer` re-audits both spans, snapshot hashes, and comparison linkage, failing closed with explicit rejection reasons. |
| **Confidence Integrity**          | Check constraint rejects `confidence_calibrated_band` unless `status = 'EMPIRICALLY_CALIBRATED'`.    | Domain schemas quarantine raw model scores and prevent uncalibrated assertions.                                                     |

---

## 5. Migration Runner & Database Client

### 5.1 Migration Engine (`packages/db/src/migrations/runner.ts`)

Migrations are versioned plain SQL scripts stored in `packages/db/src/migrations/` using the convention `<version>_<name>.sql` (e.g., `001_initial_schema.sql`).

Key characteristics:

- **Tracking Table**: `schema_migrations` tracks applied migration versions and timestamps.
- **Transactional DDL**: Each migration runs inside an isolated database transaction. If any DDL statement fails, the entire migration rolls back.
- **Strict Idempotency**: Running `MigrationRunner.runMigrations()` multiple times is guaranteed safe. Already applied versions are skipped.

### 5.2 Client Architecture (`packages/db/src/client.ts`)

- Lightweight connection pooling powered by `node-postgres` (`pg`).
- Strict typing with generic `query<R>()` returning typed rows.
- Transaction helper `client.transaction(async (session) => { ... })` guaranteeing automatic `BEGIN`, `COMMIT`, and `ROLLBACK` on error.
- Standard PostgreSQL connection string parsing via `parseDatabaseConfig()` with SSL and connection pooling configuration.

---

## 6. Supabase Compatibility & Local Testing

### 6.1 Supabase Compatibility

- Ghostwriter uses standard ANSI PostgreSQL 14+ DDL compatible with any hosted Supabase instance.
- No proprietary cloud extensions, stored procedures, or vendor-locked triggers are required.
- Standard connection strings (`postgresql://postgres:[PASSWORD]@db.[PROJECT_REF].supabase.co:5432/postgres`) are parsed and supported directly.

### 6.2 Zero-Dependency In-Memory Testing (`pg-mem`)

When `DATABASE_URL` is unset, Ghostwriter's test suites automatically fall back to an isolated in-memory PostgreSQL emulator (`pg-mem`) configured with:

- Strict foreign key index emulation.
- Registered standard PostgreSQL functions (`length`).
- Transaction rollback emulation via in-memory snapshots (`memDb.backup()` / `backup.restore()`).
- All 19 database unit and integration tests execute and pass without requiring external services or Docker containers.
