-- 002_framing_metadata.sql: Add typed framing_metadata JSONB column to claim_source_comparisons
ALTER TABLE claim_source_comparisons ADD COLUMN IF NOT EXISTS framing_metadata JSONB;
