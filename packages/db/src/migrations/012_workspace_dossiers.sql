-- Phase 11: unified workspace, dossiers and manual reinvestigation.

-- An owner-chosen display title. Never used as evidence or sent to a provider.
ALTER TABLE investigations ADD COLUMN IF NOT EXISTS display_title VARCHAR(200);

-- Named collections of an owner's saved investigations, comparisons and reviews.
CREATE TABLE IF NOT EXISTS dossiers (
    id UUID PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    name VARCHAR(120) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_dossiers_id_owner UNIQUE (id, owner_id)
);
CREATE INDEX IF NOT EXISTS idx_dossiers_owner ON dossiers(owner_id);

-- Membership. Deleting a dossier removes only its membership rows; deleting a report removes
-- it from every dossier. Both sides must belong to the same owner (composite foreign keys).
CREATE TABLE IF NOT EXISTS dossier_items (
    dossier_id UUID NOT NULL,
    investigation_id UUID NOT NULL,
    owner_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (dossier_id, investigation_id),
    CONSTRAINT fk_dossier_items_dossier FOREIGN KEY (dossier_id, owner_id)
        REFERENCES dossiers(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT fk_dossier_items_investigation FOREIGN KEY (investigation_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_dossier_items_investigation ON dossier_items(investigation_id);

-- A manual rerun of a saved investigation: a new, independent investigation of the same
-- confirmed input. The original report is never modified.
CREATE TABLE IF NOT EXISTS investigation_versions (
    child_investigation_id UUID PRIMARY KEY,
    original_investigation_id UUID NOT NULL,
    owner_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_versions_child FOREIGN KEY (child_investigation_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT fk_versions_original FOREIGN KEY (original_investigation_id, owner_id)
        REFERENCES investigations(id, owner_id) ON DELETE CASCADE,
    CONSTRAINT chk_versions_not_self CHECK (child_investigation_id <> original_investigation_id)
);
CREATE INDEX IF NOT EXISTS idx_versions_original ON investigation_versions(original_investigation_id);
