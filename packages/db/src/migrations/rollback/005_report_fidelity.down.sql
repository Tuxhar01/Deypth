-- EMERGENCY ROLLBACK of 005. Never run automatically. Requires 006 to be rolled back first.
-- Destroys every stored report and the claim, source and citation fidelity columns. Reports
-- cannot be reconstructed afterwards. Take a backup first. See docs/database.md.
BEGIN;
DROP TABLE IF EXISTS investigation_reports;
ALTER TABLE citations DROP CONSTRAINT IF EXISTS chk_citations_verdict_role;
ALTER TABLE citations DROP CONSTRAINT IF EXISTS chk_citations_evidence_class;
ALTER TABLE citations DROP CONSTRAINT IF EXISTS chk_citations_stance;
ALTER TABLE citations DROP COLUMN IF EXISTS verdict_role;
ALTER TABLE citations DROP COLUMN IF EXISTS evidence_class;
ALTER TABLE citations DROP COLUMN IF EXISTS is_contextual_source;
ALTER TABLE citations DROP COLUMN IF EXISTS stance;
ALTER TABLE evidence_sources DROP COLUMN IF EXISTS discovered_for_claim_ids;
ALTER TABLE evidence_sources DROP COLUMN IF EXISTS is_contextual;
ALTER TABLE atomic_claims DROP COLUMN IF EXISTS report_position;
ALTER TABLE atomic_claims DROP COLUMN IF EXISTS uncertainty_reasons;
ALTER TABLE atomic_claims DROP COLUMN IF EXISTS context_notes;
DELETE FROM schema_migrations WHERE version = 5;
COMMIT;
