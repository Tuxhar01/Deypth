import { isPostgresUrl } from '@ghostwriter/db';

export type OAuthProviderId = 'github' | 'google';

export interface AuthConfig {
  baseUrl: string;
  origin: string;
  secret: string;
  providers: Partial<Record<OAuthProviderId, { clientId: string; clientSecret: string }>>;
  /** Lowercased emails allowed to sign up and use the workspace. Empty means open signup. */
  allowedEmails: ReadonlySet<string>;
  openSignup: boolean;
  secureCookies: boolean;
  trustProxy: boolean;
}

export type AuthConfigResult =
  { configured: true; config: AuthConfig } | { configured: false; missing: string[] };

const MIN_SECRET_LENGTH = 32;

/**
 * Reads the authentication configuration. Workspace sign-in is enabled only when a database,
 * a strong secret, an app URL and at least one OAuth provider are configured. Production also
 * requires https and an explicit signup policy (an allowlist, or WORKSPACE_OPEN_SIGNUP=true),
 * because every account can spend the shared zero-cost provider quota.
 *
 * Returns the names of missing settings, never their values.
 */
export function readAuthConfig(
  env: Record<string, string | undefined> = process.env,
): AuthConfigResult {
  const missing: string[] = [];
  const isProduction = env['NODE_ENV'] === 'production';

  if (!isPostgresUrl(env['DATABASE_URL'])) missing.push('DATABASE_URL');

  const secret = env['BETTER_AUTH_SECRET'] ?? '';
  if (secret.length < MIN_SECRET_LENGTH) missing.push('BETTER_AUTH_SECRET (32+ characters)');

  const rawUrl = env['BETTER_AUTH_URL'] ?? env['NEXT_PUBLIC_APP_URL'] ?? '';
  let baseUrl = '';
  let origin = '';
  try {
    const parsed = new URL(rawUrl);
    if (isProduction && parsed.protocol !== 'https:') {
      missing.push('BETTER_AUTH_URL (https in production)');
    } else {
      baseUrl = parsed.toString().replace(/\/$/, '');
      origin = parsed.origin;
    }
  } catch {
    missing.push('BETTER_AUTH_URL');
  }

  const providers: AuthConfig['providers'] = {};
  if (env['GITHUB_CLIENT_ID'] && env['GITHUB_CLIENT_SECRET']) {
    providers.github = {
      clientId: env['GITHUB_CLIENT_ID'],
      clientSecret: env['GITHUB_CLIENT_SECRET'],
    };
  }
  if (env['GOOGLE_CLIENT_ID'] && env['GOOGLE_CLIENT_SECRET']) {
    providers.google = {
      clientId: env['GOOGLE_CLIENT_ID'],
      clientSecret: env['GOOGLE_CLIENT_SECRET'],
    };
  }
  if (Object.keys(providers).length === 0) {
    missing.push('GITHUB_CLIENT_ID/GITHUB_CLIENT_SECRET or GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET');
  }

  const allowedEmails = new Set(
    (env['WORKSPACE_ALLOWED_EMAILS'] ?? '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e.length > 0),
  );
  const openSignup = env['WORKSPACE_OPEN_SIGNUP'] === 'true';
  if (isProduction && allowedEmails.size === 0 && !openSignup) {
    missing.push('WORKSPACE_ALLOWED_EMAILS (or WORKSPACE_OPEN_SIGNUP=true)');
  }

  if (missing.length > 0) return { configured: false, missing };
  return {
    configured: true,
    config: {
      baseUrl,
      origin,
      secret,
      providers,
      allowedEmails,
      openSignup: allowedEmails.size === 0,
      secureCookies: isProduction || baseUrl.startsWith('https://'),
      trustProxy: env['TRUST_PROXY'] === 'true',
    },
  };
}

export function isEmailAllowed(config: AuthConfig, email: string | null | undefined): boolean {
  if (config.allowedEmails.size === 0) return true;
  return !!email && config.allowedEmails.has(email.trim().toLowerCase());
}
