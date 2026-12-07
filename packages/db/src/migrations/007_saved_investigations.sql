-- Phase 6 acceptance: explicit saving replaces the blanket retention period.
-- A saved investigation is kept until its owner deletes it (or deletes the account).
-- An unsaved investigation expires after the unsaved retention period (default 7 days).
-- Only owned investigations can be saved; anonymous demo-mode records always expire.
ALTER TABLE investigations ADD COLUMN IF NOT EXISTS saved_at TIMESTAMPTZ;
ALTER TABLE investigations ADD CONSTRAINT chk_investigations_saved_owner CHECK (
    saved_at IS NULL OR access_mode = 'OWNER'
);
CREATE INDEX IF NOT EXISTS idx_investigations_retention ON investigations(access_mode, saved_at, created_at);
