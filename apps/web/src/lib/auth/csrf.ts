import { readAuthConfig } from './config';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defence for cookie-authenticated workspace mutations. SameSite=Lax cookies already stop
 * most cross-site POSTs; this check additionally requires the request to come from the app's
 * own origin. A request with an Origin header must match the configured app origin exactly. A
 * request without one is accepted only with `Sec-Fetch-Site: same-origin`. Everything else is
 * refused. Safe methods are not checked.
 */
export function checkSameOrigin(
  method: string,
  headers: Headers,
  env: Record<string, string | undefined> = process.env,
): { ok: true } | { ok: false; reason: 'ORIGIN_MISMATCH' | 'ORIGIN_MISSING' } {
  if (SAFE_METHODS.has(method.toUpperCase())) return { ok: true };
  const config = readAuthConfig(env);
  const expected = config.configured ? config.config.origin : null;
  const origin = headers.get('origin');
  if (origin) {
    return expected && origin === expected
      ? { ok: true }
      : { ok: false, reason: 'ORIGIN_MISMATCH' };
  }
  if (headers.get('sec-fetch-site') === 'same-origin') return { ok: true };
  return { ok: false, reason: 'ORIGIN_MISSING' };
}
