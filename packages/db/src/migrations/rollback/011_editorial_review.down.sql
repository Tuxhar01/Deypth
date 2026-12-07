-- EMERGENCY ROLLBACK of 011. Never run automatically. Destroys every review, its draft, triage
-- result, selection, recommendation states and check links, and deletes the linked check
-- investigations and their own Challenges, so no private record survives without its review.
-- Take a backup first. See docs/database.md.
--
-- Dependent rows are deleted explicitly first, in the same order as deleteInvestigationTree,
-- because some 001 composite foreign keys use ON DELETE SET NULL and must not be reached by a
-- cascade. Innermost investigations are deleted first, so each statement's target set depends
-- only on links that the statement itself does not remove.
BEGIN;
DELETE FROM challenge_results WHERE investigation_id IN (
    SELECT investigation_id FROM investigation_jobs WHERE job_kind = 'REVIEW'
    UNION SELECT child_investigation_id FROM review_checks
    UNION SELECT ch.child_investigation_id FROM investigation_challenges ch
        JOIN review_checks c ON c.child_investigation_id = ch.parent_investigation_id
);
DELETE FROM citations WHERE investigation_id IN (
    SELECT child_investigation_id FROM review_checks
    UNION SELECT ch.child_investigation_id FROM investigation_challenges ch
        JOIN review_checks c ON c.child_investigation_id = ch.parent_investigation_id
);
DELETE FROM missing_context_gaps WHERE investigation_id IN (
    SELECT child_investigation_id FROM review_checks
    UNION SELECT ch.child_investigation_id FROM investigation_challenges ch
        JOIN review_checks c ON c.child_investigation_id = ch.parent_investigation_id
);
DELETE FROM claim_source_comparisons WHERE investigation_id IN (
    SELECT child_investigation_id FROM review_checks
    UNION SELECT ch.child_investigation_id FROM investigation_challenges ch
        JOIN review_checks c ON c.child_investigation_id = ch.parent_investigation_id
);
DELETE FROM deterministic_verification_records WHERE source_id IN (
    SELECT id FROM evidence_sources WHERE investigation_id IN (
        SELECT child_investigation_id FROM review_checks
        UNION SELECT ch.child_investigation_id FROM investigation_challenges ch
            JOIN review_checks c ON c.child_investigation_id = ch.parent_investigation_id
    )
);
DELETE FROM claim_relationships WHERE investigation_id IN (
    SELECT child_investigation_id FROM review_checks
    UNION SELECT ch.child_investigation_id FROM investigation_challenges ch
        JOIN review_checks c ON c.child_investigation_id = ch.parent_investigation_id
);
DELETE FROM investigations WHERE id IN (
    SELECT ch.child_investigation_id FROM investigation_challenges ch
        JOIN review_checks c ON c.child_investigation_id = ch.parent_investigation_id
);
DELETE FROM investigations WHERE id IN (SELECT child_investigation_id FROM review_checks);
DELETE FROM investigations WHERE id IN (
    SELECT investigation_id FROM investigation_jobs WHERE job_kind = 'REVIEW'
);
DROP TABLE IF EXISTS review_recommendation_states;
DROP TABLE IF EXISTS review_checks;
DROP TABLE IF EXISTS review_selections;
DROP TABLE IF EXISTS review_results;
DROP TABLE IF EXISTS review_drafts;
ALTER TABLE investigation_jobs DROP CONSTRAINT IF EXISTS chk_jobs_kind;
ALTER TABLE investigation_jobs ADD CONSTRAINT chk_jobs_kind CHECK (job_kind IN ('INVESTIGATION', 'CHALLENGE', 'COMPARE'));
DELETE FROM schema_migrations WHERE version = 11;
COMMIT;
