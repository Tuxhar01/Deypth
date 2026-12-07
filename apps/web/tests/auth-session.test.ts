import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { getAuthTables } from 'better-auth/db';
import { isRealAcceptanceMode } from '@ghostwriter/db/testing';
import { isEmailAllowed, readAuthConfig, type AuthConfig } from '../src/lib/auth/config';
import { checkSameOrigin } from '../src/lib/auth/csrf';
import { createAuth, setAuthForTesting } from '../src/lib/auth/server';
import { isSessionFresh, resolveSession } from '../src/lib/auth/session';
import { POST as authPost } from '../src/app/api/auth/[...all]/route';
import {
  applyEnv,
  AUTH_TEST_ENV,
  createWorkspaceDb,
  type WorkspaceDb,
} from './helpers/phase6-fixtures';

/** Signs a session token the way Better Auth's cookie layer does (HMAC-SHA256, base64). */
function signToken(token: string, secret: string): string {
  const sig = crypto.createHmac('sha256', secret).update(token).digest('base64');
  return encodeURIComponent(`${token}.${sig}`);
}

describe('Authentication configuration', () => {
  it('reports missing setting names without values', () => {
    const result = readAuthConfig({ NODE_ENV: 'production', BETTER_AUTH_SECRET: 'short-secret' });
    expect(result.configured).toBe(false);
    if (result.configured) return;
    expect(result.missing.join(' ')).toContain('DATABASE_URL');
    expect(result.missing.join(' ')).toContain('BETTER_AUTH_SECRET');
    expect(result.missing.join(' ')).not.toContain('short-secret');
  });

  it('requires https and an explicit signup policy in production', () => {
    const base = { ...AUTH_TEST_ENV, NODE_ENV: 'production' };
    const http = readAuthConfig(base);
    expect(http.configured).toBe(false);
    if (!http.configured) {
      expect(http.missing.some((m) => m.includes('https'))).toBe(true);
      expect(http.missing.some((m) => m.includes('WORKSPACE_ALLOWED_EMAILS'))).toBe(true);
    }
    const ok = readAuthConfig({
      ...base,
      BETTER_AUTH_URL: 'https://deypth.example',
      WORKSPACE_ALLOWED_EMAILS: 'Owner@Example.test, second@example.test',
    });
    expect(ok.configured).toBe(true);
    if (ok.configured) {
      expect(ok.config.secureCookies).toBe(true);
      expect(isEmailAllowed(ok.config, 'owner@example.test')).toBe(true);
      expect(isEmailAllowed(ok.config, 'intruder@example.test')).toBe(false);
      expect(isEmailAllowed(ok.config, null)).toBe(false);
    }
  });

  it('enables secure cookies whenever the app URL is https', () => {
    const r = readAuthConfig({ ...AUTH_TEST_ENV, BETTER_AUTH_URL: 'https://preview.example' });
    expect(r.configured && r.config.secureCookies).toBe(true);
  });
});

describe('Same-origin (CSRF) check', () => {
  const env = AUTH_TEST_ENV;
  const h = (init: Record<string, string>) => new Headers(init);

  it('allows safe methods and same-origin mutations', () => {
    expect(checkSameOrigin('GET', h({}), env).ok).toBe(true);
    expect(checkSameOrigin('POST', h({ origin: 'http://localhost:3000' }), env).ok).toBe(true);
    expect(checkSameOrigin('DELETE', h({ 'sec-fetch-site': 'same-origin' }), env).ok).toBe(true);
  });

  it('refuses foreign, look-alike and missing origins', () => {
    for (const origin of [
      'https://evil.example',
      'http://localhost:3000.evil.example',
      'http://localhost:3001',
      'null',
    ]) {
      expect(checkSameOrigin('POST', h({ origin }), env).ok).toBe(false);
    }
    expect(checkSameOrigin('POST', h({}), env).ok).toBe(false);
    expect(checkSameOrigin('POST', h({ 'sec-fetch-site': 'cross-site' }), env).ok).toBe(false);
  });
});

describe('Better Auth database sessions (pg-mem)', () => {
  let db: WorkspaceDb;
  let restoreEnv: () => void;
  let config: AuthConfig;
  const secret = AUTH_TEST_ENV['BETTER_AUTH_SECRET']!;

  beforeEach(async () => {
    restoreEnv = applyEnv(AUTH_TEST_ENV);
    db = await createWorkspaceDb();
    const result = readAuthConfig();
    if (!result.configured) throw new Error('auth config expected');
    config = result.config;
    setAuthForTesting(
      createAuth(config, db.pool as unknown as Pool, { validateSchema: isRealAcceptanceMode() }),
    );
  });
  afterEach(async () => {
    setAuthForTesting(undefined);
    await db.cleanup();
    restoreEnv();
  });

  async function insertSession(token: string, expiresInMs: number, userId = 'alice') {
    await db.client.query(
      `INSERT INTO auth_sessions (id, user_id, token, expires_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, NOW(), NOW());`,
      [crypto.randomUUID(), userId, token, new Date(Date.now() + expiresInMs).toISOString()],
    );
  }

  const cookieHeaders = (value: string) => new Headers({ cookie: `deypth.session_token=${value}` });

  it('resolves a correctly signed session cookie to its owner', async () => {
    await insertSession('valid-session-token-abc', 3_600_000);
    const principal = await resolveSession(
      cookieHeaders(signToken('valid-session-token-abc', secret)),
    );
    expect(principal?.userId).toBe('alice');
    expect(principal?.isAllowed).toBe(true);
    expect(principal && isSessionFresh(principal)).toBe(true);
  });

  it('rejects forged, unsigned, wrongly signed, expired and revoked sessions', async () => {
    await insertSession('real-token-xyz', 3_600_000);
    await insertSession('expired-token', -60_000);

    expect(await resolveSession(new Headers())).toBeNull();
    expect(await resolveSession(cookieHeaders('real-token-xyz'))).toBeNull();
    expect(
      await resolveSession(
        cookieHeaders(signToken('real-token-xyz', 'another-secret-of-sufficient-length')),
      ),
    ).toBeNull();
    expect(await resolveSession(cookieHeaders(signToken('guessed-token', secret)))).toBeNull();
    expect(await resolveSession(cookieHeaders(signToken('expired-token', secret)))).toBeNull();

    // Revocation: deleting the server-side session invalidates the cookie immediately.
    expect(await resolveSession(cookieHeaders(signToken('real-token-xyz', secret)))).not.toBeNull();
    await db.client.query(`DELETE FROM auth_sessions WHERE token = 'real-token-xyz';`);
    expect(await resolveSession(cookieHeaders(signToken('real-token-xyz', secret)))).toBeNull();
  });

  it('marks a session of a user outside the allowlist as not allowed', async () => {
    const restore = applyEnv({ WORKSPACE_ALLOWED_EMAILS: 'bob@example.test' });
    try {
      await insertSession('alice-token', 3_600_000, 'alice');
      const principal = await resolveSession(cookieHeaders(signToken('alice-token', secret)));
      expect(principal?.isAllowed).toBe(false);
    } finally {
      restore();
    }
  });

  it('maps every Better Auth table and field onto a column created by migration 004', async () => {
    const auth = createAuth(config, db.pool as unknown as Pool, {
      validateSchema: isRealAcceptanceMode(),
    });
    const tables = getAuthTables(auth.options);
    for (const table of Object.values(tables)) {
      const cols = await db.client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = $1;`,
        [table.modelName],
      );
      const names = new Set(cols.rows.map((r) => r.column_name));
      expect(names.size, `table ${table.modelName}`).toBeGreaterThan(0);
      expect(names.has('id'), `${table.modelName}.id`).toBe(true);
      for (const field of Object.values(table.fields)) {
        expect(names.has(field.fieldName!), `${table.modelName}.${field.fieldName}`).toBe(true);
      }
    }
  });

  it('enforces the email allowlist when a user is created', async () => {
    const restore = applyEnv({ WORKSPACE_ALLOWED_EMAILS: 'owner@example.test' });
    try {
      const result = readAuthConfig();
      if (!result.configured) throw new Error('config');
      const auth = createAuth(result.config, db.pool as unknown as Pool, {
        validateSchema: isRealAcceptanceMode(),
      });
      const ctx = await auth.$context;
      // The same internal path OAuth sign-up uses; database hooks run on it.
      const createUser = ctx.internalAdapter.createUser.bind(ctx.internalAdapter) as unknown as (
        user: Record<string, unknown>,
      ) => Promise<unknown>;
      const create = (email: string) =>
        createUser({ email, name: email, emailVerified: true })
          .then((u) => u ?? null)
          .catch(() => null);
      expect(await create('intruder@example.test')).toBeNull();
      expect(await create('owner@example.test')).not.toBeNull();
      const rows = await db.client.query<{ email: string }>(
        `SELECT email FROM auth_users WHERE email IN ('intruder@example.test', 'owner@example.test');`,
      );
      expect(rows.rows.map((r) => r.email)).toEqual(['owner@example.test']);
    } finally {
      restore();
    }
  });

  it('refuses OAuth sign-in initiated from a foreign or missing origin', async () => {
    const call = (headers: Record<string, string>) =>
      authPost(
        new Request('http://localhost:3000/api/auth/sign-in/social', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify({ provider: 'github', callbackURL: '/workspace' }),
        }),
      );
    expect((await call({ origin: 'https://evil.example' })).status).toBe(403);
    expect((await call({})).status).toBe(403);
    const ok = await call({ origin: 'http://localhost:3000' });
    expect(ok.status).toBe(200);
    const url = new URL(((await ok.json()) as { url: string }).url);
    expect(url.origin).toBe('https://github.com');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'http://localhost:3000/api/auth/callback/github',
    );
  });

  it('builds an OAuth-only configuration without a password provider', () => {
    const auth = createAuth(config, db.pool as unknown as Pool, {
      validateSchema: isRealAcceptanceMode(),
    });
    expect(auth.options.emailAndPassword?.enabled).toBe(false);
    expect(Object.keys(auth.options.socialProviders ?? {})).toEqual(['github']);
    expect(auth.options.account?.encryptOAuthTokens).toBe(true);
    expect(auth.options.advanced?.defaultCookieAttributes).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
    });
  });
});
