-- EMERGENCY ROLLBACK of 012. Never run automatically. Removes dossiers, their membership,
-- version links and display titles. Reports themselves (including reruns, which are ordinary
-- investigations) are kept. Take a backup first. See docs/database.md.
BEGIN;
DROP TABLE IF EXISTS investigation_versions;
DROP TABLE IF EXISTS dossier_items;
DROP TABLE IF EXISTS dossiers;
ALTER TABLE investigations DROP COLUMN IF EXISTS display_title;
DELETE FROM schema_migrations WHERE version = 12;
COMMIT;
