-- EMERGENCY ROLLBACK of 009. Never run automatically. Destroys every Challenge result and the
-- links between Challenges and their parent investigations. Challenge child investigations stay
-- as owned investigations without a report and would then be listed and purged like any other;
-- delete them first if they must not survive. Take a backup first. See docs/database.md.
BEGIN;
DELETE FROM investigations WHERE id IN (SELECT child_investigation_id FROM investigation_challenges);
DROP TABLE IF EXISTS challenge_results;
DROP TABLE IF EXISTS investigation_challenges;
ALTER TABLE investigation_jobs DROP CONSTRAINT IF EXISTS chk_jobs_kind;
ALTER TABLE investigation_jobs DROP COLUMN IF EXISTS job_kind;
DELETE FROM schema_migrations WHERE version = 9;
COMMIT;
