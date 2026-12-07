-- EMERGENCY ROLLBACK of 010. Never run automatically. Destroys every comparison, its submitted
-- documents, results and verification links, and deletes the linked verification
-- investigations and their own Challenges, so no private record survives without its
-- comparison. Take a backup first. See docs/database.md.
--
-- The targets are comparisons, their verification investigations, and the Challenges of those
-- verifications. Dependent rows are deleted explicitly first, in the same order as
-- deleteInvestigationTree, because some 001 composite foreign keys use ON DELETE SET NULL and
-- must not be reached by a cascade. The link tables stay intact until the investigations are
-- deleted, and go with them through their cascades.
BEGIN;
DELETE FROM challenge_results WHERE investigation_id IN (
    SELECT investigation_id FROM investigation_jobs WHERE job_kind = 'COMPARE'
    UNION SELECT child_investigation_id FROM comparison_verifications
    UNION SELECT ch.child_investigation_id FROM investigation_challenges ch
        JOIN comparison_verifications v ON v.child_investigation_id = ch.parent_investigation_id
);
DELETE FROM citations WHERE investigation_id IN (
    SELECT investigation_id FROM investigation_jobs WHERE job_kind = 'COMPARE'
    UNION SELECT child_investigation_id FROM comparison_verifications
    UNION SELECT ch.child_investigation_id FROM investigation_challenges ch
        JOIN comparison_verifications v ON v.child_investigation_id = ch.parent_investigation_id
);
DELETE FROM missing_context_gaps WHERE investigation_id IN (
    SELECT investigation_id FROM investigation_jobs WHERE job_kind = 'COMPARE'
    UNION SELECT child_investigation_id FROM comparison_verifications
    UNION SELECT ch.child_investigation_id FROM investigation_challenges ch
        JOIN comparison_verifications v ON v.child_investigation_id = ch.parent_investigation_id
);
DELETE FROM claim_source_comparisons WHERE investigation_id IN (
    SELECT investigation_id FROM investigation_jobs WHERE job_kind = 'COMPARE'
    UNION SELECT child_investigation_id FROM comparison_verifications
    UNION SELECT ch.child_investigation_id FROM investigation_challenges ch
        JOIN comparison_verifications v ON v.child_investigation_id = ch.parent_investigation_id
);
DELETE FROM deterministic_verification_records WHERE source_id IN (
    SELECT id FROM evidence_sources WHERE investigation_id IN (
        SELECT investigation_id FROM investigation_jobs WHERE job_kind = 'COMPARE'
        UNION SELECT child_investigation_id FROM comparison_verifications
        UNION SELECT ch.child_investigation_id FROM investigation_challenges ch
            JOIN comparison_verifications v ON v.child_investigation_id = ch.parent_investigation_id
    )
);
DELETE FROM claim_relationships WHERE investigation_id IN (
    SELECT investigation_id FROM investigation_jobs WHERE job_kind = 'COMPARE'
    UNION SELECT child_investigation_id FROM comparison_verifications
    UNION SELECT ch.child_investigation_id FROM investigation_challenges ch
        JOIN comparison_verifications v ON v.child_investigation_id = ch.parent_investigation_id
);
-- Innermost first, so each statement's target set depends only on links that the statement
-- itself does not remove.
DELETE FROM investigations WHERE id IN (
    SELECT ch.child_investigation_id FROM investigation_challenges ch
        JOIN comparison_verifications v ON v.child_investigation_id = ch.parent_investigation_id
);
DELETE FROM investigations WHERE id IN (SELECT child_investigation_id FROM comparison_verifications);
DELETE FROM investigations WHERE id IN (
    SELECT investigation_id FROM investigation_jobs WHERE job_kind = 'COMPARE'
);
DROP TABLE IF EXISTS comparison_verifications;
DROP TABLE IF EXISTS comparison_results;
DROP TABLE IF EXISTS comparison_documents;
ALTER TABLE investigation_jobs DROP CONSTRAINT IF EXISTS chk_jobs_kind;
ALTER TABLE investigation_jobs ADD CONSTRAINT chk_jobs_kind CHECK (job_kind IN ('INVESTIGATION', 'CHALLENGE'));
DELETE FROM schema_migrations WHERE version = 10;
COMMIT;
