-- Phase 6: durable investigation jobs, provider dispatch ledger and share tokens.

-- One job per owned investigation. Retries are further attempts of the same job.
-- lease_token is a fencing token: it increases on every claim, and every write by a worker is
-- conditioned on the token it claimed with, so a worker whose lease expired cannot write.
CREATE TABLE IF NOT EXISTS investigation_jobs (
    investigation_id UUID PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    idempotency_key VARCHAR(128) NOT NULL,
    request_fingerprint VARCHAR(64) NOT NULL,
    input_text TEXT NOT NULL,
    state VARCHAR(20) NOT NULL DEFAULT 'QUEUED',
    attempt_count INT NOT NULL DEFAULT 0,
    max_attempts INT NOT NULL,
    lease_owner VARCHAR(100),
    lease_token BIGINT NOT NULL DEFAULT 0,
    lease_expires_at TIMESTAMPTZ,
    heartbeat_at TIMESTAMPTZ,
    cancel_requested_at TIMESTAMPTZ,
    deadline_at TIMESTAMPTZ NOT NULL,
    current_stage VARCHAR(60),
    stage_progress JSONB NOT NULL DEFAULT '[]'::jsonb,
    checkpoint JSONB NOT NULL DEFAULT '{}'::jsonb,
    error_code VARCHAR(60),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    CONSTRAINT fk_jobs_investigation_owner FOREIGN KEY (investigation_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT uq_jobs_owner_idempotency UNIQUE (owner_id, idempotency_key),
    CONSTRAINT chk_jobs_state CHECK (state IN (
        'QUEUED', 'RUNNING', 'COMPLETED', 'PARTIAL_FAILURE', 'FAILED', 'CANCELLED', 'INTERRUPTED'
    )),
    CONSTRAINT chk_jobs_attempts CHECK (attempt_count >= 0 AND attempt_count <= max_attempts),
    CONSTRAINT chk_jobs_max_attempts CHECK (max_attempts BETWEEN 1 AND 5),
    CONSTRAINT chk_jobs_lease CHECK (
        (state = 'RUNNING' AND lease_expires_at IS NOT NULL AND lease_owner IS NOT NULL) OR
        (state <> 'RUNNING' AND lease_expires_at IS NULL AND lease_owner IS NULL)
    ),
    CONSTRAINT chk_jobs_finished CHECK (
        (state IN ('QUEUED', 'RUNNING') AND finished_at IS NULL) OR
        (state NOT IN ('QUEUED', 'RUNNING') AND finished_at IS NOT NULL)
    ),
    CONSTRAINT chk_jobs_fingerprint CHECK (LENGTH(request_fingerprint) = 64)
);
CREATE INDEX IF NOT EXISTS idx_jobs_state_created ON investigation_jobs(state, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_owner_created ON investigation_jobs(owner_id, created_at);

-- Dispatch intent is written and committed before an attempt makes any external provider call.
-- An attempt that never settles (crash, lost lease) is UNCERTAIN and stays accounted at its full
-- reservation, because some or all of the reserved requests may have reached a provider.
-- Rows survive investigation deletion (investigation_id becomes NULL) so deleting a report does
-- not restore quota. They are removed with the owner's account.
CREATE TABLE IF NOT EXISTS provider_dispatch_ledger (
    id UUID PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    investigation_id UUID REFERENCES investigations(id) ON DELETE SET NULL,
    attempt_number INT NOT NULL,
    lease_token BIGINT NOT NULL,
    outcome VARCHAR(20) NOT NULL DEFAULT 'DISPATCHED',
    reserved_model_requests INT NOT NULL,
    accounted_model_requests INT NOT NULL,
    observed_model_requests INT,
    observed_search_requests INT,
    intent_at TIMESTAMPTZ NOT NULL,
    settled_at TIMESTAMPTZ,
    CONSTRAINT chk_ledger_outcome CHECK (outcome IN ('DISPATCHED', 'SETTLED', 'UNCERTAIN')),
    CONSTRAINT chk_ledger_reserved CHECK (reserved_model_requests >= 0 AND accounted_model_requests >= 0)
);
CREATE INDEX IF NOT EXISTS idx_ledger_owner_intent ON provider_dispatch_ledger(owner_id, intent_at);
CREATE INDEX IF NOT EXISTS idx_ledger_intent ON provider_dispatch_ledger(intent_at);
CREATE INDEX IF NOT EXISTS idx_ledger_investigation ON provider_dispatch_ledger(investigation_id);

-- Share tokens. Only the SHA-256 of the token is stored. A share always expires.
CREATE TABLE IF NOT EXISTS share_tokens (
    id UUID PRIMARY KEY,
    investigation_id UUID NOT NULL,
    owner_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    token_hash VARCHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    CONSTRAINT fk_share_investigation_owner FOREIGN KEY (investigation_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT uq_share_token_hash UNIQUE (token_hash),
    CONSTRAINT chk_share_hash CHECK (LENGTH(token_hash) = 64),
    CONSTRAINT chk_share_expiry CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS idx_share_tokens_investigation ON share_tokens(investigation_id);
