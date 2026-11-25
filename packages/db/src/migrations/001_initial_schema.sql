-- Ghostwriter v2 PostgreSQL Migration 001: Initial Investigation and Evidence Schema
-- Supabase-compatible PostgreSQL (12+)

-- 1. Investigations Table
CREATE TABLE IF NOT EXISTS investigations (
    id UUID PRIMARY KEY,
    target_claim_or_event TEXT NOT NULL,
    status VARCHAR(50) NOT NULL DEFAULT 'CREATED',
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Input Documents Table
CREATE TABLE IF NOT EXISTS input_documents (
    id UUID PRIMARY KEY,
    investigation_id UUID NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
    input_id UUID NOT NULL,
    mime_type VARCHAR(100) NOT NULL DEFAULT 'text/plain',
    raw_content TEXT NOT NULL,
    content_hash_sha256 VARCHAR(64) NOT NULL,
    origin VARCHAR(50) NOT NULL DEFAULT 'USER_INPUT',
    source_type VARCHAR(50) NOT NULL DEFAULT 'USER_INPUT',
    source_url TEXT,
    ocr_regions JSONB DEFAULT '[]'::jsonb,
    crop_limitation JSONB,
    ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_input_doc_hash CHECK (LENGTH(content_hash_sha256) = 64)
);
CREATE INDEX IF NOT EXISTS idx_input_documents_investigation ON input_documents(investigation_id);

-- 3. Atomic Claims Table
CREATE TABLE IF NOT EXISTS atomic_claims (
    id UUID PRIMARY KEY,
    investigation_id UUID NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
    document_id UUID REFERENCES input_documents(id) ON DELETE SET NULL,
    claim_text TEXT NOT NULL,
    span_start_offset INT CHECK (span_start_offset >= 0),
    span_end_offset INT CHECK (span_end_offset > span_start_offset),
    factual_status VARCHAR(50) NOT NULL DEFAULT 'UNVERIFIABLE',
    framing_status VARCHAR(50) NOT NULL DEFAULT 'UNDETERMINED',
    confidence_raw_model_score NUMERIC(4, 3) CHECK (confidence_raw_model_score >= 0.0 AND confidence_raw_model_score <= 1.0),
    confidence_evidence_quality_score NUMERIC(4, 3) CHECK (confidence_evidence_quality_score >= 0.0 AND confidence_evidence_quality_score <= 1.0),
    confidence_calibrated_band VARCHAR(50),
    confidence_calibration_status VARCHAR(50) NOT NULL DEFAULT 'UNCALIBRATED',
    confidence_audit_rationale TEXT,
    origin VARCHAR(50) NOT NULL DEFAULT 'MODEL_GENERATED',
    extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_atomic_claim_investigation UNIQUE (id, investigation_id),
    CONSTRAINT chk_claim_confidence_calibration CHECK (
        (confidence_calibrated_band IS NULL) OR 
        (confidence_calibration_status = 'EMPIRICALLY_CALIBRATED')
    ),
    CONSTRAINT chk_claim_factual_status CHECK (
        factual_status IN ('FACTUALLY_ACCURATE', 'FACTUALLY_INACCURATE', 'PARTIALLY_ACCURATE', 'UNVERIFIABLE')
    ),
    CONSTRAINT chk_claim_framing_status CHECK (
        framing_status IN ('ACCURATELY_FRAMED', 'MISLEADING_OMISSION', 'DECONTEXTUALIZED', 'EXAGGERATED_MAGNITUDE', 'DISTORTED_DENOMINATOR', 'UNDETERMINED')
    )
);
CREATE INDEX IF NOT EXISTS idx_atomic_claims_investigation ON atomic_claims(investigation_id);

-- 4. Claim Relationships Table
CREATE TABLE IF NOT EXISTS claim_relationships (
    id UUID PRIMARY KEY,
    investigation_id UUID NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
    source_claim_id UUID NOT NULL REFERENCES atomic_claims(id) ON DELETE CASCADE,
    target_claim_id UUID NOT NULL REFERENCES atomic_claims(id) ON DELETE CASCADE,
    relationship_type VARCHAR(50) NOT NULL,
    rationale TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_no_self_reference CHECK (source_claim_id <> target_claim_id),
    CONSTRAINT fk_rel_source_claim FOREIGN KEY (source_claim_id, investigation_id) 
        REFERENCES atomic_claims(id, investigation_id) ON DELETE CASCADE,
    CONSTRAINT fk_rel_target_claim FOREIGN KEY (target_claim_id, investigation_id) 
        REFERENCES atomic_claims(id, investigation_id) ON DELETE CASCADE,
    CONSTRAINT uq_claim_relationship UNIQUE (source_claim_id, target_claim_id, relationship_type)
);
CREATE INDEX IF NOT EXISTS idx_claim_relationships_investigation ON claim_relationships(investigation_id);

-- 5. Evidence Sources Table
CREATE TABLE IF NOT EXISTS evidence_sources (
    id UUID PRIMARY KEY,
    investigation_id UUID NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    published_at TIMESTAMPTZ, -- Nullable: unknown publication dates remain unknown
    retrieved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    snapshot_hash_sha256 VARCHAR(64) NOT NULL,
    trust_tier VARCHAR(50) NOT NULL DEFAULT 'UNKNOWN_UNVERIFIED',
    origin VARCHAR(50) NOT NULL DEFAULT 'EXTERNAL_UNTRUSTED',
    original_publisher TEXT,
    syndication_chain JSONB NOT NULL DEFAULT '[]'::jsonb,
    citing_original_url TEXT,
    is_circular_reporting BOOLEAN NOT NULL DEFAULT FALSE,
    corroboration_status VARCHAR(50) NOT NULL DEFAULT 'UNCONFIRMED_INDEPENDENCE',
    independence_rationale TEXT,
    domain_verification VARCHAR(50),
    has_editorial_process BOOLEAN,
    quality_classification_rationale TEXT,
    CONSTRAINT uq_evidence_source_investigation UNIQUE (id, investigation_id),
    CONSTRAINT chk_source_hash CHECK (LENGTH(snapshot_hash_sha256) = 64)
);
CREATE INDEX IF NOT EXISTS idx_evidence_sources_investigation ON evidence_sources(investigation_id);

-- 6. Source Snapshots Table (Immutable stored content)
CREATE TABLE IF NOT EXISTS source_snapshots (
    source_id UUID PRIMARY KEY REFERENCES evidence_sources(id) ON DELETE CASCADE,
    raw_content TEXT NOT NULL,
    content_hash_sha256 VARCHAR(64) NOT NULL,
    stored_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_snapshot_hash CHECK (LENGTH(content_hash_sha256) = 64)
);

-- 7. Evidence Spans Table
CREATE TABLE IF NOT EXISTS evidence_spans (
    id UUID PRIMARY KEY,
    source_id UUID NOT NULL REFERENCES evidence_sources(id) ON DELETE CASCADE,
    exact_text TEXT NOT NULL,
    start_offset INT NOT NULL CHECK (start_offset >= 0),
    end_offset INT NOT NULL,
    span_hash_sha256 VARCHAR(64) NOT NULL,
    origin VARCHAR(50) NOT NULL DEFAULT 'EXTERNAL_UNTRUSTED',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_span_offsets CHECK (start_offset < end_offset),
    CONSTRAINT chk_span_hash CHECK (LENGTH(span_hash_sha256) = 64),
    CONSTRAINT uq_evidence_span_source UNIQUE (id, source_id)
);
CREATE INDEX IF NOT EXISTS idx_evidence_spans_source ON evidence_spans(source_id);

-- 8. Claim-Source Comparisons Table
CREATE TABLE IF NOT EXISTS claim_source_comparisons (
    id UUID PRIMARY KEY,
    investigation_id UUID NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
    claim_id UUID NOT NULL,
    source_id UUID NOT NULL,
    divergence_notes TEXT NOT NULL,
    comparison_status VARCHAR(50) NOT NULL DEFAULT 'VERIFIED',
    is_enforced BOOLEAN NOT NULL DEFAULT FALSE,
    enforcement_reason TEXT,
    matched_span_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    omitted_span_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    origin VARCHAR(50) NOT NULL DEFAULT 'MODEL_GENERATED',
    framing_metadata JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_comparison_claim FOREIGN KEY (claim_id, investigation_id) 
        REFERENCES atomic_claims(id, investigation_id) ON DELETE CASCADE,
    CONSTRAINT fk_comparison_source FOREIGN KEY (source_id, investigation_id) 
        REFERENCES evidence_sources(id, investigation_id) ON DELETE CASCADE,
    CONSTRAINT uq_comparison_claim_investigation UNIQUE (id, claim_id, investigation_id),
    CONSTRAINT chk_comparison_status CHECK (
        comparison_status IN ('VERIFIED', 'UNVERIFIABLE', 'INSUFFICIENT_EVIDENCE', 'REJECTED')
    )
);
CREATE INDEX IF NOT EXISTS idx_comparisons_investigation ON claim_source_comparisons(investigation_id);

-- 9. Deterministic Verification Records Table
CREATE TABLE IF NOT EXISTS deterministic_verification_records (
    id UUID PRIMARY KEY,
    span_id UUID NOT NULL REFERENCES evidence_spans(id) ON DELETE CASCADE,
    source_id UUID REFERENCES evidence_sources(id) ON DELETE CASCADE,
    snapshot_hash_sha256 VARCHAR(64),
    status VARCHAR(50) NOT NULL,
    match_type VARCHAR(50) NOT NULL DEFAULT 'NONE',
    calculated_hash_sha256 VARCHAR(64),
    expected_hash_sha256 VARCHAR(64) NOT NULL,
    verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    audit_log TEXT NOT NULL,
    origin VARCHAR(50) NOT NULL DEFAULT 'DETERMINISTICALLY_VERIFIED',
    CONSTRAINT chk_verif_status_bindings CHECK (
        (status NOT IN ('EXACT_MATCH_VERIFIED', 'NORMALIZED_MATCH_VERIFIED')) OR 
        (source_id IS NOT NULL AND snapshot_hash_sha256 IS NOT NULL)
    ),
    CONSTRAINT uq_verif_record_span_source UNIQUE (id, span_id, source_id),
    CONSTRAINT chk_verif_status_match_type CHECK (
        (status <> 'EXACT_MATCH_VERIFIED' OR match_type = 'EXACT') AND
        (status <> 'NORMALIZED_MATCH_VERIFIED' OR match_type = 'NORMALIZED')
    )
);
CREATE INDEX IF NOT EXISTS idx_verification_records_span ON deterministic_verification_records(span_id);

-- 10. Citations Table
CREATE TABLE IF NOT EXISTS citations (
    id UUID PRIMARY KEY,
    investigation_id UUID NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
    claim_id UUID NOT NULL,
    source_id UUID NOT NULL,
    evidence_span_id UUID NOT NULL REFERENCES evidence_spans(id) ON DELETE CASCADE,
    verification_record_id UUID REFERENCES deterministic_verification_records(id) ON DELETE SET NULL,
    verification_status VARCHAR(50) NOT NULL DEFAULT 'UNVERIFIED',
    origin VARCHAR(50) NOT NULL DEFAULT 'MODEL_GENERATED',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_citation_verif_record UNIQUE (verification_record_id),
    CONSTRAINT fk_citation_claim FOREIGN KEY (claim_id, investigation_id) 
        REFERENCES atomic_claims(id, investigation_id) ON DELETE CASCADE,
    CONSTRAINT fk_citation_source FOREIGN KEY (source_id, investigation_id) 
        REFERENCES evidence_sources(id, investigation_id) ON DELETE CASCADE,
    CONSTRAINT fk_citation_span_source FOREIGN KEY (evidence_span_id, source_id) 
        REFERENCES evidence_spans(id, source_id) ON DELETE CASCADE,
    CONSTRAINT fk_citation_verif_record FOREIGN KEY (verification_record_id, evidence_span_id, source_id) 
        REFERENCES deterministic_verification_records(id, span_id, source_id) ON DELETE SET NULL,
    CONSTRAINT chk_citation_verified_record_required CHECK (
        (verification_status NOT IN ('EXACT_MATCH_VERIFIED', 'NORMALIZED_MATCH_VERIFIED')) OR 
        (verification_record_id IS NOT NULL)
    )
);
CREATE INDEX IF NOT EXISTS idx_citations_investigation ON citations(investigation_id);

-- 11. Missing Context Gaps Table
CREATE TABLE IF NOT EXISTS missing_context_gaps (
    id UUID PRIMARY KEY,
    investigation_id UUID NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
    claim_id UUID NOT NULL,
    comparison_id UUID REFERENCES claim_source_comparisons(id) ON DELETE SET NULL,
    category VARCHAR(50) NOT NULL,
    gap_description TEXT NOT NULL,
    presented_context TEXT NOT NULL,
    original_source_context TEXT NOT NULL,
    presented_span_id UUID REFERENCES evidence_spans(id) ON DELETE SET NULL,
    original_evidence_span_id UUID REFERENCES evidence_spans(id) ON DELETE SET NULL,
    severity VARCHAR(50) NOT NULL,
    is_verified BOOLEAN NOT NULL DEFAULT FALSE,
    enforcement_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_gap_claim FOREIGN KEY (claim_id, investigation_id) 
        REFERENCES atomic_claims(id, investigation_id) ON DELETE CASCADE,
    CONSTRAINT fk_gap_comparison FOREIGN KEY (comparison_id, claim_id, investigation_id) 
        REFERENCES claim_source_comparisons(id, claim_id, investigation_id) ON DELETE SET NULL,
    CONSTRAINT chk_gap_category CHECK (
        category IN ('MISSING_QUALIFIERS', 'OMITTED_TIME_PERIODS', 'CHANGED_DENOMINATORS', 'SELECTIVE_CROPPING', 'MISSING_SURROUNDING_TEXT')
    ),
    CONSTRAINT chk_gap_verified_requirements CHECK (
        (is_verified = FALSE) OR 
        (original_evidence_span_id IS NOT NULL AND presented_span_id IS NOT NULL AND comparison_id IS NOT NULL)
    )
);
CREATE INDEX IF NOT EXISTS idx_missing_context_gaps_investigation ON missing_context_gaps(investigation_id);

-- 12. Pipeline Runs Table
CREATE TABLE IF NOT EXISTS pipeline_runs (
    id UUID PRIMARY KEY,
    investigation_id UUID NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
    current_stage VARCHAR(50) NOT NULL,
    is_completed BOOLEAN NOT NULL DEFAULT FALSE,
    has_failed BOOLEAN NOT NULL DEFAULT FALSE,
    error_details JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pipeline_runs_investigation ON pipeline_runs(investigation_id);

-- 13. Pipeline Stages Execution Table
CREATE TABLE IF NOT EXISTS pipeline_stages (
    id UUID PRIMARY KEY,
    pipeline_run_id UUID NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
    stage_name VARCHAR(50) NOT NULL,
    status VARCHAR(50) NOT NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ,
    error_message TEXT,
    stage_metadata JSONB DEFAULT '{}'::jsonb,
    CONSTRAINT uq_pipeline_stage UNIQUE (pipeline_run_id, stage_name)
);
CREATE INDEX IF NOT EXISTS idx_pipeline_stages_run ON pipeline_stages(pipeline_run_id);

-- 14. Schema Migrations Tracking Table
CREATE TABLE IF NOT EXISTS schema_migrations (
    version INT PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
