-- Phase 10: Editorial Review.
--
-- A review is an owned investigation row with its own durable triage job (job_kind = 'REVIEW').
-- Selected claims are checked by ordinary INVESTIGATION jobs linked through review_checks, so a
-- review uses the same claim, lease, cancellation, fencing, dispatch ledger, daily allowance,
-- retention and deletion as an investigation.
ALTER TABLE investigation_jobs DROP CONSTRAINT IF EXISTS chk_jobs_kind;
ALTER TABLE investigation_jobs ADD CONSTRAINT chk_jobs_kind CHECK (job_kind IN ('INVESTIGATION', 'CHALLENGE', 'COMPARE', 'REVIEW'));

-- The verified draft, written with the triage job. Immutable.
CREATE TABLE IF NOT EXISTS review_drafts (
    review_id UUID PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    document_id UUID NOT NULL,
    input_kind VARCHAR(10) NOT NULL,
    schema_version INT NOT NULL,
    document JSONB NOT NULL,
    scope JSONB NOT NULL,
    text_sha256 VARCHAR(64) NOT NULL,
    extracted_text_sha256 VARCHAR(64) NOT NULL,
    scope_sha256 VARCHAR(64) NOT NULL,
    artifact_verification VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_review_drafts_owner FOREIGN KEY (review_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT chk_review_drafts_kind CHECK (input_kind IN ('TEXT', 'URL', 'PDF', 'IMAGE')),
    CONSTRAINT chk_review_drafts_verification CHECK (
        artifact_verification IN ('SERVER_VERIFIED', 'CLIENT_REPORTED', 'NOT_AVAILABLE')
    ),
    CONSTRAINT chk_review_drafts_hashes CHECK (
        LENGTH(text_sha256) = 64 AND LENGTH(extracted_text_sha256) = 64 AND LENGTH(scope_sha256) = 64
    ),
    CONSTRAINT chk_review_drafts_client_files CHECK (
        input_kind NOT IN ('PDF', 'IMAGE') OR artifact_verification <> 'SERVER_VERIFIED'
    )
);

-- The validated triage report with a canonical SHA-256 digest. Immutable.
CREATE TABLE IF NOT EXISTS review_results (
    review_id UUID PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL,
    analysis_version VARCHAR(30) NOT NULL,
    result_document JSONB NOT NULL,
    result_digest VARCHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_review_results_owner FOREIGN KEY (review_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT chk_review_results_digest CHECK (LENGTH(result_digest) = 64),
    CONSTRAINT chk_review_results_status CHECK (status IN ('COMPLETED', 'PARTIAL', 'FAILED'))
);

-- The author's claim selection. Mutable until confirmed by queuing checks.
CREATE TABLE IF NOT EXISTS review_selections (
    review_id UUID PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    claim_ids JSONB NOT NULL,
    confirmed_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_review_selections_owner FOREIGN KEY (review_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE
);

-- A check: an ordinary investigation of up to three selected claims' original wording.
-- block_claims maps each block of the check's submitted document to the review claim id.
CREATE TABLE IF NOT EXISTS review_checks (
    child_investigation_id UUID PRIMARY KEY,
    review_id UUID NOT NULL,
    owner_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    claim_ids JSONB NOT NULL,
    block_claims JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_review_checks_child FOREIGN KEY (child_investigation_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT fk_review_checks_parent FOREIGN KEY (review_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT chk_review_checks_not_self CHECK (child_investigation_id <> review_id)
);
CREATE INDEX IF NOT EXISTS idx_review_checks_parent ON review_checks(review_id);

-- Editorial decisions on derived recommendations. They never change an assessment.
CREATE TABLE IF NOT EXISTS review_recommendation_states (
    review_id UUID NOT NULL,
    recommendation_id VARCHAR(40) NOT NULL,
    owner_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    state VARCHAR(12) NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (review_id, recommendation_id),
    CONSTRAINT fk_review_recommendation_states_owner FOREIGN KEY (review_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT chk_review_recommendation_state CHECK (state IN ('PENDING', 'ACCEPTED', 'DISMISSED'))
);
