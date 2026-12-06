-- EMERGENCY ROLLBACK of 004. Never run automatically. Requires 005 and 006 to be rolled back
-- first. Owned investigations are deleted (not converted to anonymous records), because removing
-- the owner would otherwise leave private data reachable by nobody or, worse, by legacy tokens.
-- Destroys all users, sessions and linked accounts. Take a backup first. See docs/database.md.
BEGIN;
DELETE FROM citations WHERE investigation_id IN (SELECT id FROM investigations WHERE access_mode = 'OWNER');
DELETE FROM missing_context_gaps WHERE investigation_id IN (SELECT id FROM investigations WHERE access_mode = 'OWNER');
DELETE FROM claim_source_comparisons WHERE investigation_id IN (SELECT id FROM investigations WHERE access_mode = 'OWNER');
DELETE FROM investigations WHERE access_mode = 'OWNER';
DROP INDEX IF EXISTS idx_investigations_owner_created;
ALTER TABLE investigations DROP CONSTRAINT IF EXISTS uq_investigations_id_owner;
ALTER TABLE investigations DROP CONSTRAINT IF EXISTS fk_investigations_owner;
ALTER TABLE investigations DROP CONSTRAINT IF EXISTS chk_investigations_access_mode;
ALTER TABLE investigations DROP COLUMN IF EXISTS access_mode;
ALTER TABLE investigations DROP COLUMN IF EXISTS owner_id;
DROP TABLE IF EXISTS auth_verifications;
DROP TABLE IF EXISTS auth_accounts;
DROP TABLE IF EXISTS auth_sessions;
DROP TABLE IF EXISTS auth_users;
DELETE FROM schema_migrations WHERE version = 4;
COMMIT;
