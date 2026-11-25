-- 003_statement_framing.sql: Add statement_framing JSONB column to investigations table
ALTER TABLE investigations ADD COLUMN IF NOT EXISTS statement_framing JSONB;
