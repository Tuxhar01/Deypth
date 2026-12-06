import { betterAuth } from 'better-auth';
import type { Pool } from 'pg';
import { getDatabasePool } from '../db-client';
import { isEmailAllowed, readAuthConfig, type AuthConfig } from './config';

/** Session lifetime and refresh. Sessions are server-side rows in auth_sessions. */
export const SESSION_EXPIRES_IN_SECONDS = 7 * 24 * 60 * 60;
export const SESSION_UPDATE_AGE_SECONDS = 24 * 60 * 60;
/** A session younger than this may perform destructive account operations. */
export const SESSION_FRESH_AGE_SECONDS = 24 * 60 * 60;

/**
 * Builds the Better Auth instance: OAuth only (no passwords), database sessions in the
 * auth_* tables from migration 004, encrypted OAuth tokens, no implicit account linking, an
 * optional signup allowlist, and secure, HTTP-only, SameSite=Lax cookies.
 */
export function createAuth(
  config: AuthConfig,
  pool: Pool,
  /** Better Auth checks the live schema on first use. Tests on the emulator turn it off. */
  options: { validateSchema?: boolean } = {},
) {
  const socialProviders: Record<string, { clientId: string; clientSecret: string }> = {};
  if (config.providers.github) socialProviders['github'] = config.providers.github;
  if (config.providers.google) socialProviders['google'] = config.providers.google;

  return betterAuth({
    appName: 'Deypth',
    baseURL: config.baseUrl,
    basePath: '/api/auth',
    secret: config.secret,
    database: pool,
    trustedOrigins: [config.origin],
    emailAndPassword: { enabled: false },
    socialProviders,
    user: {
      modelName: 'auth_users',
      fields: {
        emailVerified: 'email_verified',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    session: {
      modelName: 'auth_sessions',
      expiresIn: SESSION_EXPIRES_IN_SECONDS,
      updateAge: SESSION_UPDATE_AGE_SECONDS,
      freshAge: SESSION_FRESH_AGE_SECONDS,
      cookieCache: { enabled: false },
      fields: {
        userId: 'user_id',
        expiresAt: 'expires_at',
        ipAddress: 'ip_address',
        userAgent: 'user_agent',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    account: {
      modelName: 'auth_accounts',
      encryptOAuthTokens: true,
      accountLinking: { enabled: false },
      fields: {
        accountId: 'account_id',
        providerId: 'provider_id',
        userId: 'user_id',
        accessToken: 'access_token',
        refreshToken: 'refresh_token',
        idToken: 'id_token',
        accessTokenExpiresAt: 'access_token_expires_at',
        refreshTokenExpiresAt: 'refresh_token_expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    verification: {
      modelName: 'auth_verifications',
      fields: {
        expiresAt: 'expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    rateLimit: { enabled: true, window: 60, max: 30 },
    advanced: {
      database: { validateSchema: options.validateSchema ?? true },
      cookiePrefix: 'deypth',
      useSecureCookies: config.secureCookies,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
        secure: config.secureCookies,
        path: '/',
      },
      // Without a trusted proxy the client address is not trustworthy, so it is not stored.
      ipAddress: config.trustProxy
        ? { ipAddressHeaders: ['x-forwarded-for'] }
        : { disableIpTracking: true },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            // Reject signups outside the allowlist. Returning false aborts user creation.
            if (!isEmailAllowed(config, user.email)) return false;
            return undefined;
          },
        },
      },
    },
  });
}

export type DeypthAuth = ReturnType<typeof createAuth>;

let authInstance: DeypthAuth | null = null;
let authOverride: DeypthAuth | null | undefined;

/** The process-wide auth instance, or null when workspace sign-in is not configured. */
export function getAuth(): DeypthAuth | null {
  if (authOverride !== undefined) return authOverride;
  if (authInstance) return authInstance;
  const result = readAuthConfig();
  if (!result.configured) return null;
  const pool = getDatabasePool();
  if (!pool) return null;
  authInstance = createAuth(result.config, pool);
  return authInstance;
}

export function setAuthForTesting(auth: DeypthAuth | null | undefined): void {
  authOverride = auth;
}
