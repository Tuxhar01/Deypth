-- Phase 7: submitted documents (multi-format ingestion).
-- One row per owned investigation created from a URL, PDF, image or text submission. Holds the
-- normalized document (blocks, pages, boxes, provenance, original and corrected text) and the
-- investigation scope (selected blocks and their offsets in the investigated text).
-- Original PDF and image files are never stored: they are parsed in the browser.
CREATE TABLE IF NOT EXISTS submitted_documents (
    investigation_id UUID PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    input_kind VARCHAR(10) NOT NULL,
    schema_version INT NOT NULL,
    document JSONB NOT NULL,
    scope JSONB NOT NULL,
    text_sha256 VARCHAR(64) NOT NULL,
    extracted_text_sha256 VARCHAR(64) NOT NULL,
    artifact_verification VARCHAR(20) NOT NULL,
    corrected_block_count INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_submitted_documents_investigation_owner FOREIGN KEY (investigation_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT chk_submitted_documents_kind CHECK (input_kind IN ('TEXT', 'URL', 'PDF', 'IMAGE')),
    CONSTRAINT chk_submitted_documents_verification CHECK (
        artifact_verification IN ('SERVER_VERIFIED', 'CLIENT_REPORTED', 'NOT_AVAILABLE')
    ),
    CONSTRAINT chk_submitted_documents_hashes CHECK (
        LENGTH(text_sha256) = 64 AND LENGTH(extracted_text_sha256) = 64
    ),
    -- A file parsed in the browser can never be recorded as server-verified.
    CONSTRAINT chk_submitted_documents_client_files CHECK (
        input_kind NOT IN ('PDF', 'IMAGE') OR artifact_verification <> 'SERVER_VERIFIED'
    )
);
CREATE INDEX IF NOT EXISTS idx_submitted_documents_owner ON submitted_documents(owner_id);
