-- Phase 6: report fidelity.
-- Adds the claim, source and citation fields the report carries but 001 did not store, and one
-- immutable report record per investigation holding the exact API report contract.

ALTER TABLE atomic_claims ADD COLUMN IF NOT EXISTS context_notes TEXT;
ALTER TABLE atomic_claims ADD COLUMN IF NOT EXISTS uncertainty_reasons JSONB;
ALTER TABLE atomic_claims ADD COLUMN IF NOT EXISTS report_position INT;

ALTER TABLE evidence_sources ADD COLUMN IF NOT EXISTS is_contextual BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE evidence_sources ADD COLUMN IF NOT EXISTS discovered_for_claim_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE citations ADD COLUMN IF NOT EXISTS stance VARCHAR(20);
ALTER TABLE citations ADD COLUMN IF NOT EXISTS is_contextual_source BOOLEAN;
ALTER TABLE citations ADD COLUMN IF NOT EXISTS evidence_class VARCHAR(30);
ALTER TABLE citations ADD COLUMN IF NOT EXISTS verdict_role VARCHAR(40);
ALTER TABLE citations ADD CONSTRAINT chk_citations_stance CHECK (
    stance IS NULL OR stance IN ('SUPPORTS', 'CONTRADICTS')
);
ALTER TABLE citations ADD CONSTRAINT chk_citations_evidence_class CHECK (
    evidence_class IS NULL OR evidence_class IN ('ESTABLISHED', 'VERIFIED_SECONDARY', 'UNVERIFIED')
);
ALTER TABLE citations ADD CONSTRAINT chk_citations_verdict_role CHECK (
    verdict_role IS NULL OR verdict_role IN (
        'ESTABLISHED_VERDICT', 'CONFLICTING', 'ELIGIBLE_NOT_DECISIVE',
        'OPPOSED_TO_VERDICT_INELIGIBLE', 'INELIGIBLE_SOURCE', 'VERDICT_NOT_FROM_SOURCES'
    )
);

-- One report per investigation. Written once, in the same transaction as the evidence rows.
-- response_document is the API report contract exactly as served live (secrets removed);
-- response_digest is the SHA-256 of its canonical JSON and is re-checked on every read.
CREATE TABLE IF NOT EXISTS investigation_reports (
    investigation_id UUID PRIMARY KEY REFERENCES investigations(id) ON DELETE CASCADE,
    report_schema_version VARCHAR(20) NOT NULL,
    record_format_version INT NOT NULL,
    behavior_version VARCHAR(60) NOT NULL,
    deployment_commit VARCHAR(40),
    report_status VARCHAR(30) NOT NULL,
    has_sufficient_evidence BOOLEAN NOT NULL,
    evidence_complete BOOLEAN,
    technical_notice_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
    budget JSONB,
    response_document JSONB NOT NULL,
    response_digest VARCHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_reports_status CHECK (report_status IN (
        'COMPLETED', 'INSUFFICIENT_EVIDENCE', 'EVALUATION_INCOMPLETE', 'PARTIAL_FAILURE', 'FAILED'
    )),
    CONSTRAINT chk_reports_digest CHECK (LENGTH(response_digest) = 64),
    CONSTRAINT chk_reports_commit CHECK (deployment_commit IS NULL OR LENGTH(deployment_commit) BETWEEN 7 AND 40)
);
