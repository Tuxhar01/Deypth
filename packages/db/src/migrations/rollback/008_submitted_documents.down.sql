-- EMERGENCY ROLLBACK of 008. Never run automatically. Destroys every stored submitted document
-- (normalized text, blocks, provenance, corrections). Reports keep their summaries. Take a backup
-- first. See docs/database.md.
BEGIN;
DROP TABLE IF EXISTS submitted_documents;
DELETE FROM schema_migrations WHERE version = 8;
COMMIT;
