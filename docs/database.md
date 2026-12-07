# Ghostwriter v2 â€” Database Architecture & Persistence Specification

_Last updated: 2026-12-06 (Phase 6: identity, ownership, report fidelity, durable jobs)._

_Sections 1 to 4 describe migration 001. The SQL files in `packages/db/src/migrations/` are the source of truth where this text and the SQL differ. Phase 6 additions are in sections 5 to 9._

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

## 5. Migrations

Migrations are plain SQL files in `packages/db/src/migrations/` named `<version>_<name>.sql`:

| Version | File                             | Adds                                                                                                           |
| ------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 001     | `001_initial_schema.sql`         | Evidence schema (sections 2 to 4)                                                                              |
| 002     | `002_framing_metadata.sql`       | `claim_source_comparisons.framing_metadata`                                                                    |
| 003     | `003_statement_framing.sql`      | `investigations.statement_framing`                                                                             |
| 004     | `004_identity_and_ownership.sql` | `auth_users`, `auth_sessions`, `auth_accounts`, `auth_verifications`; `investigations.owner_id`, `access_mode` |
| 005     | `005_report_fidelity.sql`        | Claim, source and citation fidelity columns; `investigation_reports`                                           |
| 006     | `006_jobs_and_sharing.sql`       | `investigation_jobs`, `provider_dispatch_ledger`, `share_tokens`                                               |
| 007     | `007_saved_investigations.sql`   | `investigations.saved_at` (retention, section 9)                                                               |
| 008     | `008_submitted_documents.sql`    | `submitted_documents` (Phase 7 ingestion, section 11)                                                          |

### 5.1 Runner rules (`packages/db/src/migrations/runner.ts`)

- **Immutable history.** `schema_migrations` records a SHA-256 checksum of each applied file, computed with line endings normalized to LF. The runner stops before changing anything when an applied file's checksum differs (`CHECKSUM_MISMATCH`), when the database records a version the build does not contain (`UNKNOWN_APPLIED_VERSION`), or when a pending version is below an applied one (`OUT_OF_ORDER`). Fix a released migration with a new migration, never by editing it.
- **Contiguous versions.** Files must be numbered 1, 2, 3 … without gaps or duplicates.
- **Checksum adoption.** A database migrated before checksums existed has its checksums recorded once on the next run (`adoptedChecksums`).
- **One transaction per migration.** A failing migration rolls back and is not recorded.
- **Serialized runs.** Each migration transaction takes `pg_advisory_xact_lock`. The lock is transaction-scoped, so it is released on the same connection at COMMIT or ROLLBACK and is safe behind a transaction-mode pooler. The emulator has no advisory locks; the runner detects that and skips the lock.
- **Read-only check.** `runner.verify()` and `pnpm migrate --verify` report pending versions and fail on any integrity problem.

### 5.2 Running migrations

```powershell
pnpm migrate --target=test --verify                # read-only, TEST_DATABASE_URL
pnpm migrate --target=test                         # apply to the test branch first
pnpm migrate --target=production --verify          # read-only, DATABASE_URL_UNPOOLED (direct)
pnpm migrate --target=production                   # apply to production
pnpm migrate --target=production-pooled --verify   # read-only check through the app's pooled URL
```

With `--target`, URLs come from the process environment or `apps/web/.env.local` (loaded exactly as Next.js loads it). Production always uses `DATABASE_URL_UNPOOLED`. `--target=test` refuses a URL whose endpoint matches production. Without `--target`, `pnpm migrate` uses `MIGRATION_DATABASE_URL`, then `DATABASE_URL_UNPOOLED`, then `DATABASE_URL`, and refuses a pooled (`-pooler`) URL unless `--allow-pooled` is given. It retries the first connection three times, because a scaled-to-zero Neon compute can refuse it while waking. TLS follows the application policy. It prints versions and error codes, never the connection string. Neon recommends direct connections for schema changes; the application itself uses the pooled string.

Migrations are not run on application start. Render's free tier has no pre-deploy step, and running DDL from every cold start would race. Apply migrations from a trusted machine before deploying a build that needs them.

### 5.3 Rollback

Forward fixes are the normal path. For emergencies, `packages/db/src/migrations/rollback/` holds down scripts for 004 to 008. The runner never executes them.

1. Take a backup first: a Neon branch or manual snapshot, or `pg_dump` over the direct connection.
2. Run the scripts in reverse order (008, 007, 006, 005, then 004) with `psql` over the direct connection.
3. Deploy a build whose migration set matches what remains, or the runner will refuse with `UNKNOWN_APPLIED_VERSION`.

The down scripts destroy data. Rolling back 008 drops every stored submitted document (the investigations and reports stay). Rolling back 007 removes every saved flag, so every owned investigation becomes subject to the unsaved retention period. Rolling back 006 drops jobs, the dispatch ledger and shares. Rolling back 005 drops every stored report, which cannot be rebuilt. Rolling back 004 deletes every owned investigation, users and sessions. Owned investigations are deleted rather than converted to ownerless rows, so private data never becomes reachable through the legacy token path.

The rollback scripts are exercised against the emulator (`migration-integrity.test.ts`) and, with `TEST_DATABASE_URL`, against real PostgreSQL including re-applying 004 to 008 (`postgres-integration.test.ts`).

## 6. Identity and ownership (migration 004)

- Auth tables follow the Better Auth core schema with snake_case names mapped in `apps/web/src/lib/auth/server.ts`. A test compares every Better Auth table and field with the migrated columns.
- `auth_accounts.password` carries `CHECK (password IS NULL)`: no password credential can be stored. Sign-in is OAuth only.
- `investigations.access_mode` is `OWNER` (requires `owner_id`) or `LEGACY_TOKEN` (requires `owner_id IS NULL`), enforced by a CHECK constraint. `OWNER` rows are reachable only through owner-scoped queries or a share token. `LEGACY_TOKEN` rows are anonymous demo-mode runs reachable only with their one-time report access token.
- `UNIQUE (id, owner_id)` on `investigations` lets `investigation_jobs` and `share_tokens` reference `(investigation_id, owner_id)` with composite foreign keys. A job or share row cannot point at another user's investigation.
- Index `(owner_id, created_at)` serves the owner's list.

Row-level security was considered and not adopted in this phase. The application connects as the table owner, which bypasses RLS unless `FORCE ROW LEVEL SECURITY` is set, and per-request `SET LOCAL` identity needs care behind a transaction-mode pooler. Isolation is enforced by owner-scoped queries (every workspace query includes `owner_id = <session user>`) plus the composite foreign keys above. RLS remains a possible hardening step.

## 7. Report fidelity (migration 005)

Before Phase 6, persistence stored the status `COMPLETED` for every run, and retrieval rebuilt reports with hard-coded values (`evaluationStatus: 'EVALUATED'`, `hasEvaluatedEvidence: true`, a default model, a 255-character statement) and dropped notices, coverage, uncertainty reasons and citation roles. Phase 6 replaces that:

- **Domain columns.** `atomic_claims.context_notes`, `uncertainty_reasons`, `report_position`; `evidence_sources.is_contextual`, `discovered_for_claim_ids`; `citations.stance`, `is_contextual_source`, `evidence_class`, `verdict_role` (CHECK-constrained to the domain enums).
- **Report record.** `investigation_reports` holds one immutable row per investigation: the API report document exactly as served live (without the one-time access token), its canonical SHA-256 digest, the derived `report_status`, `evidence_complete`, technical notice codes, budget counts, `report_schema_version` (the API contract version, `2.0.0`), `record_format_version`, `behavior_version` and the deployed commit when known.
- **One transaction.** Evidence rows, the report record and (for jobs) the fenced job completion and ledger settlement commit together or not at all.
- **Status.** The derived status is computed before persistence. `investigations.status` is `COMPLETED` (completed or insufficient evidence), `INCOMPLETE` (evaluation incomplete or partial failure) or `FAILED`, and `metadata.reportStatus` holds the exact value.
- **Read checks.** Retrieval serves the stored document only after (1) the digest matches, (2) the document satisfies the API schema and names the requested investigation, and (3) each served citation exists in `citations` with the same verification status, its source snapshot still hashes to the recorded snapshot hash, and the quotation is still found verbatim at its UTF-16 offsets with the recorded span hash. A failure is reported (`REPORT_INTEGRITY_FAILED`), never repaired.
- **Old rows.** A record without a report row (written before Phase 6) returns `REPORT_NOT_RECONSTRUCTABLE` instead of a rebuilt report.

These checks show that the served report is the one produced and that its quotations are contained in preserved snapshots. They do not show that a quotation supports its claim, and snapshot integrity is not proof that the source is truthful.

## 8. Jobs, dispatch ledger and shares (migration 006)

### 8.1 `investigation_jobs`

One row per owned investigation (primary key `investigation_id`). States: `QUEUED`, `RUNNING`, `COMPLETED`, `PARTIAL_FAILURE`, `FAILED`, `CANCELLED`, `INTERRUPTED`.

| Constraint                    | Rule                                                                        |
| ----------------------------- | --------------------------------------------------------------------------- |
| `chk_jobs_state`              | State is one of the seven values                                            |
| `chk_jobs_lease`              | `RUNNING` if and only if a lease owner and expiry are set                   |
| `chk_jobs_finished`           | Terminal states have `finished_at`; `QUEUED` and `RUNNING` do not           |
| `chk_jobs_attempts`           | `0 <= attempt_count <= max_attempts`, `max_attempts` between 1 and 5        |
| `uq_jobs_owner_idempotency`   | One job per `(owner_id, idempotency_key)`                                   |
| `fk_jobs_investigation_owner` | `(investigation_id, owner_id)` references the owned investigation (cascade) |

`lease_token` is a fencing token incremented on every claim. Heartbeats and completion are conditioned on it.

### 8.2 `provider_dispatch_ledger`

One row per attempt, committed in the same transaction as the claim, before the attempt can make any provider call. `outcome` is `DISPATCHED` (attempt running), `SETTLED` (attempt finished; `accounted_model_requests` = observed admitted attempts, or the full reservation when unknown) or `UNCERTAIN` (worker lost; the full reservation stays accounted). Rows survive investigation deletion (`investigation_id` becomes NULL), so deleting a report does not restore quota, and are deleted with the owner's account.

### 8.3 `share_tokens`

Only `SHA-256(token)` is stored. `expires_at` is required and must be after `created_at`; the application caps lifetime at 30 days. `revoked_at` revokes immediately. A composite foreign key ties the share to the owner's investigation.

## 9. Deletion and retention

- `deleteInvestigationTree` deletes citations, context gaps, comparisons, verification records and relationships explicitly, then the investigation (which cascades the rest). Some 001 composite foreign keys use `ON DELETE SET NULL` across several columns, which would try to null `NOT NULL` columns if reached through a cascade first; explicit ordering avoids that.
- Account deletion removes the user's investigations (as above), shares, ledger rows, sessions, linked accounts and the user row in one transaction.
- **Saved investigations** (`saved_at` set by the owner through `POST /api/workspace/investigations/{id}/save`) are kept until the owner deletes them or the account. Only owned investigations can be saved (CHECK constraint).
- **Unsaved investigations** expire `UNSAVED_RETENTION_DAYS` (default 7) after creation. Unsaving an old investigation makes it eligible at the next purge.
- **Share links** expire on their own schedule (1 to 30 days) and can be revoked at any time. A share cannot outlive its investigation: deleting or expiring the investigation removes its shares.
- `purgeExpired` applies the policy: unsaved owned investigations past the period (re-checked under a row lock inside the deleting transaction, so a save or a newly queued job wins; investigations with a queued or running job are never purged), anonymous demo-mode records after `LEGACY_REPORT_RETENTION_DAYS` (7), ledger rows after `DISPATCH_LEDGER_RETENTION_DAYS` (35), revoked or expired share rows after `SHARE_RECORD_RETENTION_DAYS` (30), and expired sessions and verification rows. The job worker runs it at most once an hour.
- Deleted rows can persist in provider backups and point-in-time history until those expire. On the Neon free plan that is the 6-hour restore window; see `docs/security.md`.

## 10. Testing

- **Emulator (default).** `pg-mem` runs all migrations and repository, job, workspace, fidelity and authentication tests with no network. `@ghostwriter/db/testing` exports the factories. pg-mem cannot model concurrent transactions, correlated subqueries or some catalog functions, so a few behaviours are tested only against real PostgreSQL.
- **Real PostgreSQL (acceptance).** `pnpm test:real-postgres` runs the acceptance suites against `TEST_DATABASE_URL` with `DB_ACCEPTANCE=real`: `postgres-integration`, `jobs`, `workspace` (db) and `persistence-fidelity`, `workspace-api`, `auth-session`, `api-routes`, `investigation-retrieval` (web). The runner refuses a test URL whose endpoint matches production and removes every production database variable from the child environment. Each worker uses one throwaway schema (`phase6_acc_<pid>`), migrated once and truncated before every test; tests that roll migrations back use their own fresh schema. All acceptance schemas are dropped at the end. Last full run (December 6, 2026, Neon PostgreSQL 18.7 test branch): 96 tests across 8 files; 95 passed and one lease-takeover test failed on a timing race in the test itself (a concurrent heartbeat). After making the takeover deterministic it passed on the emulator and on the test branch. See `docs/phase-6-acceptance-report.md`.
- The legacy `createTestDatabase()` helper still uses `DATABASE_URL` when it is a PostgreSQL URL. Do not run the suite with `DATABASE_URL` pointing at a database with real data.

## 11. Submitted documents (migration 008)

`submitted_documents` holds one row per owned investigation that was created from a URL, PDF or image. Text submissions, including the `{ ingestion: { kind: "TEXT" } }` shape, create no row. The row is written in the same transaction as the job.

| Column                                 | Content                                                                                                                                |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `investigation_id` (PK), `owner_id`    | Composite foreign key to `investigations(id, owner_id)` (cascade); `owner_id` to `auth_users` (cascade)                                |
| `input_kind`, `schema_version`         | `TEXT`, `URL`, `PDF` or `IMAGE`; the `NormalizedDocument` schema version (1)                                                           |
| `document` (JSONB)                     | Every block with page, box, offsets, method, OCR confidence, original and corrected text; warnings, coverage, confirmation, provenance |
| `scope` (JSONB)                        | Selected block ids, the investigated text and the segment map from scope offsets to blocks                                             |
| `text_sha256`, `extracted_text_sha256` | Fingerprints of the corrected and the as-extracted text                                                                                |
| `artifact_verification`                | `SERVER_VERIFIED` (URL), `CLIENT_REPORTED` (PDF, image) or `NOT_AVAILABLE`                                                             |
| `corrected_block_count`, `created_at`  |                                                                                                                                        |

CHECK constraints restrict the kind and verification values and the hash lengths. `chk_submitted_documents_client_files` guarantees that a PDF or image row is never `SERVER_VERIFIED`, because the server never receives those files.

Raw binaries are never stored: PDFs and images are parsed in the browser, and URL rows hold the extracted text and metadata, not the HTML. A stored document therefore cannot be re-extracted, and the server cannot prove which file a PDF or image document came from. Deleting the investigation or the account removes the row.

`ingestion-workspace.test.ts` (web) is part of the real-PostgreSQL acceptance list. It covers submission, owner scoping, the deletion cascade and the absence of binary columns.

## 12. Analysis modules (migration 009)

- **`investigation_jobs.job_kind`** (`INVESTIGATION` or `CHALLENGE`, with a CHECK constraint). `claimNext` takes `reservedModelRequestsByKind`, so a Challenge records its own reservation.
- **`investigation_challenges`** links a child (Challenge) investigation to its parent:
  - composite owner foreign keys to both investigations, with cascade;
  - a mode CHECK and a not-self CHECK.
- **`challenge_results`** holds:
  - the validated result document and its SHA-256 canonical digest;
  - outcome and analysis version.

  Reading a result re-verifies the digest, the schema, and every passage against its snapshot.

- **Deletion.** `deleteInvestigationTree` deletes a parent's Challenges first. Challenges are excluded from the investigation list and from independent purge, and a parent with an active Challenge is not purged.
- **Storage choice.** Lens and lineage are stored inside `investigation_reports.response_document`, because they are only ever read with the report. Trace is derived on read.
- **Rollback.** `rollback/009_analysis_modules.down.sql` deletes Challenge child investigations, the two tables and the column.
- `phase8-workspace.test.ts` is in the real-PostgreSQL acceptance list.

## 13. Narrative Compare (migration 010)

- **`investigation_jobs.job_kind`** gains `COMPARE`; `chk_jobs_kind` is replaced. A comparison is an owned `investigations` row with its own durable job, so it uses the same claim, lease, heartbeat, fencing, cancellation, recovery, dispatch ledger, daily allowance and saved or unsaved retention as an investigation. `claimNext` reserves the Compare model-request reservation (documents + adjudications + 1, 11 by default) for this kind.
- **`comparison_documents`**: two to four rows per comparison (`position` 0 to 3), written in the submit transaction. Each holds the verified `NormalizedDocument` (JSONB), the selected scope, the label, the three SHA-256 fingerprints (text, extracted text, scope), the artifact verification level and server attestation. CHECK constraints restrict the kind, the verification level and the hash lengths. `chk_comparison_documents_client_files` guarantees that a PDF or image is never `SERVER_VERIFIED`. Raw binaries are never stored.
- **`comparison_results`**: the validated `compare/1` report and its canonical SHA-256 digest, status (`COMPLETED`, `PARTIAL`, `FAILED`) and analysis version. Reading a result re-verifies the digest, the schema, the comparison id, each document's fingerprints against `comparison_documents`, and every span's offsets and hash against the stored scope text. Any mismatch returns `COMPARISON_INTEGRITY_FAILED`.
- **`comparison_verifications`**: links a user-triggered child `INVESTIGATION` job to its comparison, with the selected claim ids. Composite owner foreign keys to both investigations (cascade) and a not-self CHECK.
- **Deletion.** `deleteInvestigationTree` on a comparison deletes its verification children first (each through the normal investigation tree, including their Challenges), then the comparison. Verification children are excluded from `listForOwner` and from independent purge, and a comparison with a queued or running child is not purged. Account deletion removes everything.
- **Rollback.** `rollback/010_narrative_compare.down.sql` deletes verification children and comparison investigations, drops the three tables and restores the two-kind `chk_jobs_kind`.
- **Status.** Applied on the Neon test branch by the acceptance runner only. Not applied to production.
- `phase9-compare.test.ts` (web) is in the real-PostgreSQL acceptance list. Last run (December 7, 2026, Neon test branch): 126 of 126 tests across 11 files passed, including the 010 rollback and re-apply. A seeded 010 rollback test (comparison, verification and its Challenge) runs on the emulator in `migration-integrity.test.ts`.

## 14. Editorial Review (migration 011)

- `chk_jobs_kind` gains `REVIEW`. A review is an owned investigation row with a triage job; its reservation is `reviewTriageReservation` (5 by default).
- `review_drafts` (immutable verified draft and scope with fingerprints) and `review_results` (immutable triage report with a canonical SHA-256 digest, re-verified with every span on read).
- `review_selections` (editable claim selection, frozen by `confirmed_at` when checks are queued), `review_checks` (child `INVESTIGATION` jobs with `claim_ids` and the `block_claims` map), `review_recommendation_states` (accepted, dismissed or pending; never changes an assessment).
- Deletion: `deleteInvestigationTree` deletes a review's checks (with their Challenges) first. Checks are excluded from the investigation list and independent purge, and a review with an active check is not purged. Rollback: `rollback/011_editorial_review.down.sql`. Applied on the test branch only.

## 15. Workspace and dossiers (migration 012)

- `investigations.display_title`: owner-chosen title, never sent to a provider.
- `dossiers` and `dossier_items`. Membership uses composite owner foreign keys to both the dossier and the investigation, with cascade. Deleting a dossier never deletes reports. Deleting or expiring a report removes its membership.
- `investigation_versions`: a manual rerun (ordinary investigation) linked to its original. The original is never modified.
- Rollback: `rollback/012_workspace_dossiers.down.sql` keeps every report. Applied on the test branch only.
