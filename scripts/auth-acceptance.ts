/**
 * Automated authentication acceptance against a running local server (start it with
 * `pnpm dev:testdb`, which uses the TEST database). No GitHub login is performed: the script
 * checks everything up to the redirect to GitHub and the server's handling of callbacks it did
 * not issue. Prints names, statuses and attributes only, never cookie or token values.
 *
 *   pnpm exec tsx scripts/auth-acceptance.ts [baseUrl]
 */
import { Pool } from 'pg';
import { resolvePoolSettings } from '../packages/db/src/config';
import { loadWebEnv } from './lib/web-env';

const { env } = loadWebEnv('development');
const base = process.argv[2] ?? env['BETTER_AUTH_URL'] ?? 'http://localhost:3000';
const origin = new URL(base).origin;
const results: Array<[boolean, string]> = [];
const check = (ok: boolean, label: string) => {
  results.push([ok, label]);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
};

function cookieSummary(res: Response): string[] {
  const raw = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  return raw.map((c) => {
    const [pair, ...attrs] = c.split(';').map((s) => s.trim());
    const name = pair!.split('=')[0];
    return `${name} [${attrs.map((a) => a.split('=')[0]!.toLowerCase()).join(', ')}]`;
  });
}

async function main() {
  const testUrl = env['TEST_DATABASE_URL'];
  const pool = testUrl
    ? new Pool({
        ...resolvePoolSettings({ DATABASE_URL: testUrl, NODE_ENV: 'production' })!,
        max: 1,
      })
    : null;
  const count = async (table: string) =>
    pool ? Number((await pool.query(`SELECT COUNT(*) AS n FROM public.${table};`)).rows[0].n) : -1;

  const account = await fetch(`${base}/api/account`);
  const acc = (await account.json()) as {
    workspaceEnabled: boolean;
    providers: string[];
    signedIn: boolean;
  };
  check(
    account.status === 200 && acc.workspaceEnabled,
    'Better Auth initialized; workspace enabled',
  );
  check(acc.providers.includes('github'), 'GitHub provider configured');
  check(!acc.signedIn, 'No session without a cookie');

  const verificationsBefore = await count('auth_verifications');
  const signIn = await fetch(`${base}/api/auth/sign-in/social`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ provider: 'github', callbackURL: '/workspace' }),
    redirect: 'manual',
  });
  const signInBody = (await signIn.json()) as { url?: string; redirect?: boolean };
  check(signIn.status === 200 && !!signInBody.url, 'Sign-in returns an authorization URL');
  if (signInBody.url) {
    const u = new URL(signInBody.url);
    check(
      u.origin === 'https://github.com' && u.pathname === '/login/oauth/authorize',
      'Redirects to GitHub authorize endpoint',
    );
    check(
      u.searchParams.get('client_id') === env['GITHUB_CLIENT_ID'],
      'client_id matches GITHUB_CLIENT_ID (value not printed)',
    );
    const redirectUri = u.searchParams.get('redirect_uri');
    check(
      redirectUri === `${origin}/api/auth/callback/github`,
      `redirect_uri is ${origin}/api/auth/callback/github`,
    );
    check((u.searchParams.get('state') ?? '').length >= 16, 'state parameter present');
    console.log(`INFO  scope: ${u.searchParams.get('scope')}`);
    check(
      !u.searchParams.has('code_challenge') ||
        u.searchParams.get('code_challenge_method') === 'S256',
      'PKCE (if used) is S256',
    );
  }
  const cookies = cookieSummary(signIn);
  console.log(`INFO  sign-in cookies: ${cookies.join('; ') || 'none'}`);
  check(
    cookies.every((c) => c.includes('httponly') && c.includes('samesite')),
    'Sign-in cookies are HttpOnly with SameSite',
  );
  const verificationsAfter = await count('auth_verifications');
  check(
    verificationsAfter === verificationsBefore + 1,
    'OAuth state stored server-side (auth_verifications)',
  );

  const evil = await fetch(`${base}/api/auth/sign-in/social`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ provider: 'github', callbackURL: '/workspace' }),
    redirect: 'manual',
  });
  check(evil.status === 403, `Sign-in from a foreign origin is refused (${evil.status})`);

  const openRedirect = await fetch(`${base}/api/auth/sign-in/social`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ provider: 'github', callbackURL: 'https://evil.example/steal' }),
    redirect: 'manual',
  });
  check(
    openRedirect.status === 403 || openRedirect.status === 400,
    `Foreign callbackURL is refused (${openRedirect.status})`,
  );

  const sessionsBefore = await count('auth_sessions');
  const forgedCallback = await fetch(
    `${base}/api/auth/callback/github?code=forged-code&state=forged-state`,
    { redirect: 'manual' },
  );
  const forgedCookies = cookieSummary(forgedCallback);
  check(
    forgedCallback.status >= 300 &&
      !forgedCookies.some((c) => c.startsWith('deypth.session_token')),
    `Callback with an unknown state sets no session (${forgedCallback.status})`,
  );
  const location = forgedCallback.headers.get('location') ?? '';
  check(
    !location || location.startsWith(origin) || location.startsWith('/'),
    'Callback error redirect stays on the app origin',
  );
  check(
    (await count('auth_sessions')) === sessionsBefore,
    'No session row created by the forged callback',
  );

  const forgedSession = await fetch(`${base}/api/workspace/investigations`, {
    headers: { cookie: 'deypth.session_token=forged.value' },
  });
  check(
    forgedSession.status === 401,
    'Forged session cookie is rejected by the workspace API (401)',
  );
  check(
    (forgedSession.headers.get('cache-control') ?? '').includes('no-store'),
    'Workspace error responses are no-store',
  );
  const csrf = await fetch(`${base}/api/workspace/investigations`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'https://evil.example',
      'idempotency-key': 'acceptance-0001',
    },
    body: JSON.stringify({ text: 'x' }),
  });
  check(csrf.status === 403, 'Cross-origin workspace mutation is refused (403)');
  const shared = await fetch(`${base}/api/shared`, {
    headers: { 'x-share-token': 'x'.repeat(43) },
  });
  check(shared.status === 404, 'Unknown share token returns 404');
  const legacy = await fetch(`${base}/api/investigations/00000000-0000-4000-8000-000000000001`);
  check(legacy.status === 404, 'Public by-id endpoint does not reveal unknown records');

  await pool?.end();
  const failed = results.filter(([ok]) => !ok).length;
  console.log(
    failed === 0 ? '\nAutomated authentication acceptance passed.' : `\n${failed} check(s) failed.`,
  );
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(`Acceptance run failed (${err instanceof Error ? err.name : 'Error'}).`);
  process.exit(1);
});
