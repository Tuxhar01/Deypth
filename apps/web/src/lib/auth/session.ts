import { isEmailAllowed, readAuthConfig } from './config';
import { getAuth, SESSION_FRESH_AGE_SECONDS } from './server';

/**
 * The authenticated caller, derived only from a server-side session lookup. Request bodies,
 * query strings and headers other than the session cookie never contribute to it.
 */
export interface AuthenticatedPrincipal {
  userId: string;
  sessionId: string;
  sessionCreatedAt: string;
  sessionExpiresAt: string;
  email: string | null;
  name: string | null;
  /** False when the account is no longer on the workspace allowlist. */
  isAllowed: boolean;
}

export type SessionResolver = (headers: Headers) => Promise<AuthenticatedPrincipal | null>;

let resolverOverride: SessionResolver | null = null;

/** Test seam: replaces the Better Auth lookup with a deterministic resolver. */
export function setSessionResolverForTesting(resolver: SessionResolver | null): void {
  resolverOverride = resolver;
}

const toIso = (v: unknown): string | null => {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'string' || typeof v === 'number') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
};

/**
 * Resolves the session cookie to a principal. Returns null for a missing, forged, expired or
 * revoked session, or when sign-in is not configured. Never throws.
 */
export async function resolveSession(headers: Headers): Promise<AuthenticatedPrincipal | null> {
  if (resolverOverride) return resolverOverride(headers);
  const auth = getAuth();
  if (!auth) return null;
  try {
    const result = await auth.api.getSession({ headers });
    if (!result?.session || !result.user) return null;
    const expiresAt = toIso(result.session.expiresAt);
    const createdAt = toIso(result.session.createdAt);
    if (!expiresAt || !createdAt || new Date(expiresAt).getTime() <= Date.now()) return null;
    const config = readAuthConfig();
    return {
      userId: String(result.user.id),
      sessionId: String(result.session.id),
      sessionCreatedAt: createdAt,
      sessionExpiresAt: expiresAt,
      email: result.user.email ?? null,
      name: result.user.name ?? null,
      isAllowed: config.configured ? isEmailAllowed(config.config, result.user.email) : false,
    };
  } catch {
    // Category only; a lookup failure is treated as signed out.
    console.error(JSON.stringify({ level: 'ERROR', event: 'SESSION_LOOKUP_FAILED' }));
    return null;
  }
}

/** True when the session is recent enough for destructive account operations. */
export function isSessionFresh(principal: AuthenticatedPrincipal, now = Date.now()): boolean {
  return now - new Date(principal.sessionCreatedAt).getTime() <= SESSION_FRESH_AGE_SECONDS * 1000;
}
