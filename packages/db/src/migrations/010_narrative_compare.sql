-- Phase 9: Narrative Compare.
--
-- A comparison is an owned investigation row with its own durable job (job_kind = 'COMPARE'), so
-- it uses the same claim, lease, heartbeat, cancellation, fencing, dispatch ledger, daily
-- allowance, saved and unsaved retention and deletion as an investigation.
ALTER TABLE investigation_jobs DROP CONSTRAINT IF EXISTS chk_jobs_kind;
ALTER TABLE investigation_jobs ADD CONSTRAINT chk_jobs_kind CHECK (job_kind IN ('INVESTIGATION', 'CHALLENGE', 'COMPARE'));

-- The verified submitted documents of a comparison (two to four), written with the job.
CREATE TABLE IF NOT EXISTS comparison_documents (
    comparison_id UUID NOT NULL,
    position INT NOT NULL,
    owner_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    document_id UUID NOT NULL,
    label VARCHAR(80) NOT NULL,
    input_kind VARCHAR(10) NOT NULL,
    schema_version INT NOT NULL,
    document JSONB NOT NULL,
    scope JSONB NOT NULL,
    text_sha256 VARCHAR(64) NOT NULL,
    extracted_text_sha256 VARCHAR(64) NOT NULL,
    scope_sha256 VARCHAR(64) NOT NULL,
    artifact_verification VARCHAR(20) NOT NULL,
    server_attested BOOLEAN NOT NULL DEFAULT FALSE,
    corrected_block_count INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (comparison_id, position),
    CONSTRAINT fk_comparison_documents_owner FOREIGN KEY (comparison_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT chk_comparison_documents_position CHECK (position >= 0 AND position <= 3),
    CONSTRAINT chk_comparison_documents_kind CHECK (input_kind IN ('TEXT', 'URL', 'PDF', 'IMAGE')),
    CONSTRAINT chk_comparison_documents_verification CHECK (
        artifact_verification IN ('SERVER_VERIFIED', 'CLIENT_REPORTED', 'NOT_AVAILABLE')
    ),
    CONSTRAINT chk_comparison_documents_hashes CHECK (
        LENGTH(text_sha256) = 64 AND LENGTH(extracted_text_sha256) = 64 AND LENGTH(scope_sha256) = 64
    ),
    -- A file parsed in the browser can never be recorded as server-verified.
    CONSTRAINT chk_comparison_documents_client_files CHECK (
        input_kind NOT IN ('PDF', 'IMAGE') OR artifact_verification <> 'SERVER_VERIFIED'
    )
);
CREATE INDEX IF NOT EXISTS idx_comparison_documents_owner ON comparison_documents(owner_id);

-- The validated comparison report with a canonical SHA-256 digest.
CREATE TABLE IF NOT EXISTS comparison_results (
    comparison_id UUID PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL,
    analysis_version VARCHAR(30) NOT NULL,
    result_document JSONB NOT NULL,
    result_digest VARCHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_comparison_results_owner FOREIGN KEY (comparison_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT chk_comparison_results_digest CHECK (LENGTH(result_digest) = 64),
    CONSTRAINT chk_comparison_results_status CHECK (status IN ('COMPLETED', 'PARTIAL', 'FAILED'))
);

-- User-triggered external verification: a normal investigation of selected claims, linked to
-- the comparison. It follows its comparison for deletion and retention.
CREATE TABLE IF NOT EXISTS comparison_verifications (
    child_investigation_id UUID PRIMARY KEY,
    comparison_id UUID NOT NULL,
    owner_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    claim_ids JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_comparison_verifications_child FOREIGN KEY (child_investigation_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT fk_comparison_verifications_parent FOREIGN KEY (comparison_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT chk_comparison_verifications_not_self CHECK (child_investigation_id <> comparison_id)
);
CREATE INDEX IF NOT EXISTS idx_comparison_verifications_parent ON comparison_verifications(comparison_id);
