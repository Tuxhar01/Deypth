-- Phase 6: identity and investigation ownership.
-- Auth tables follow the Better Auth core schema (user, session, account, verification) with
-- snake_case table and column names mapped in apps/web/src/lib/auth/server.ts.

CREATE TABLE IF NOT EXISTS auth_users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    image TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_auth_users_email UNIQUE (email)
);

CREATE TABLE IF NOT EXISTS auth_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    token TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    ip_address TEXT,
    user_agent TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_auth_sessions_token UNIQUE (token)
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);

-- OAuth only. The password column exists because the Better Auth schema defines it; the CHECK
-- constraint keeps it empty so no password credential can ever be stored.
CREATE TABLE IF NOT EXISTS auth_accounts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    access_token TEXT,
    refresh_token TEXT,
    id_token TEXT,
    access_token_expires_at TIMESTAMPTZ,
    refresh_token_expires_at TIMESTAMPTZ,
    scope TEXT,
    password TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_auth_accounts_provider UNIQUE (provider_id, account_id),
    CONSTRAINT chk_auth_accounts_no_password CHECK (password IS NULL)
);
CREATE INDEX IF NOT EXISTS idx_auth_accounts_user ON auth_accounts(user_id);

CREATE TABLE IF NOT EXISTS auth_verifications (
    id TEXT PRIMARY KEY,
    identifier TEXT NOT NULL,
    value TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_auth_verifications_identifier ON auth_verifications(identifier);

-- Ownership. OWNER records belong to exactly one user and are reachable only through owner-scoped
-- queries or an unexpired, unrevoked share token. LEGACY_TOKEN records (anonymous demo-mode runs)
-- have no owner and are reachable only with their one-time report access token.
ALTER TABLE investigations ADD COLUMN IF NOT EXISTS owner_id TEXT;
ALTER TABLE investigations ADD CONSTRAINT fk_investigations_owner
    FOREIGN KEY (owner_id) REFERENCES auth_users(id) ON DELETE CASCADE;
ALTER TABLE investigations ADD COLUMN IF NOT EXISTS access_mode VARCHAR(20) NOT NULL DEFAULT 'LEGACY_TOKEN';
ALTER TABLE investigations ADD CONSTRAINT chk_investigations_access_mode CHECK (
    (access_mode = 'OWNER' AND owner_id IS NOT NULL) OR
    (access_mode = 'LEGACY_TOKEN' AND owner_id IS NULL)
);
ALTER TABLE investigations ADD CONSTRAINT uq_investigations_id_owner UNIQUE (id, owner_id);
CREATE INDEX IF NOT EXISTS idx_investigations_owner_created ON investigations(owner_id, created_at);
