-- EMERGENCY ROLLBACK of 007. Never run automatically. Removes the saved flag: every owned
-- investigation becomes subject to the unsaved retention period at the next purge. Take a
-- backup first. See docs/database.md.
BEGIN;
DROP INDEX IF EXISTS idx_investigations_retention;
ALTER TABLE investigations DROP CONSTRAINT IF EXISTS chk_investigations_saved_owner;
ALTER TABLE investigations DROP COLUMN IF EXISTS saved_at;
DELETE FROM schema_migrations WHERE version = 7;
COMMIT;
