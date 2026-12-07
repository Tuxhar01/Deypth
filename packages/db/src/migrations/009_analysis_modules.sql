-- Phase 8: Challenge jobs and results (Lens and lineage live in the stored report document;
-- Trace is derived on read and not stored).
--
-- A Challenge is a child investigation owned by the same user, with its own durable job
-- (job_kind = 'CHALLENGE'), so it uses the same claim, lease, heartbeat, cancellation, fencing,
-- dispatch ledger and daily allowance as an investigation. The parent is never modified.
ALTER TABLE investigation_jobs ADD COLUMN IF NOT EXISTS job_kind VARCHAR(20) NOT NULL DEFAULT 'INVESTIGATION';
ALTER TABLE investigation_jobs ADD CONSTRAINT chk_jobs_kind CHECK (job_kind IN ('INVESTIGATION', 'CHALLENGE'));

CREATE TABLE IF NOT EXISTS investigation_challenges (
    child_investigation_id UUID PRIMARY KEY,
    parent_investigation_id UUID NOT NULL,
    owner_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    target_claim_id UUID NOT NULL,
    mode VARCHAR(30) NOT NULL,
    request JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_challenges_child_owner FOREIGN KEY (child_investigation_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT fk_challenges_parent_owner FOREIGN KEY (parent_investigation_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT chk_challenges_mode CHECK (mode IN ('COUNTEREVIDENCE', 'ALTERNATIVE_EXPLANATION', 'SCOPE_QUALIFICATION')),
    CONSTRAINT chk_challenges_not_self CHECK (child_investigation_id <> parent_investigation_id)
);
CREATE INDEX IF NOT EXISTS idx_challenges_parent ON investigation_challenges(parent_investigation_id);

CREATE TABLE IF NOT EXISTS challenge_results (
    investigation_id UUID PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    parent_investigation_id UUID NOT NULL,
    outcome VARCHAR(50) NOT NULL,
    analysis_version VARCHAR(30) NOT NULL,
    result_document JSONB NOT NULL,
    result_digest VARCHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_challenge_results_owner FOREIGN KEY (investigation_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT chk_challenge_results_digest CHECK (LENGTH(result_digest) = 64),
    CONSTRAINT chk_challenge_results_outcome CHECK (outcome IN (
        'MATERIAL_COUNTEREVIDENCE_IDENTIFIED', 'MATERIAL_QUALIFICATION_IDENTIFIED',
        'CONFLICTING_ELIGIBLE_EVIDENCE', 'NO_MATERIAL_COUNTEREVIDENCE_IN_SCOPE',
        'INSUFFICIENT_EVIDENCE', 'INCOMPLETE_EXECUTION'))
);
