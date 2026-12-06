-- EMERGENCY ROLLBACK of 006. Never run automatically. Destroys all jobs, dispatch ledger rows
-- and share tokens. Take a backup (or a Neon branch / snapshot) first. See docs/database.md.
BEGIN;
DROP TABLE IF EXISTS share_tokens;
DROP TABLE IF EXISTS provider_dispatch_ledger;
DROP TABLE IF EXISTS investigation_jobs;
DELETE FROM schema_migrations WHERE version = 6;
COMMIT;
