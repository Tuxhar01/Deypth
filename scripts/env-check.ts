/**
 * Verifies the web environment without printing any value.
 *
 *   pnpm env:check
 *
 * Reports which files Next.js loads, which variables are present, the shape of each database
 * URL (pooled or direct, TLS mode, hashed endpoint fingerprints) and whether the auth URL matches
 * the configured port. Exit code 1 when a required check fails.
 */
import { readAuthConfig } from '../apps/web/src/lib/auth/config';
import { describeDatabaseUrl, loadWebEnv } from './lib/web-env';

const { env, files } = loadWebEnv('development');
const failures: string[] = [];
const out = (line: string) => console.log(line);
const check = (ok: boolean, label: string) => {
  out(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures.push(label);
};

out(`Env files loaded by Next.js (development): ${files.join(', ') || 'none'}`);
out(
  `Root scripts and Vitest load no env files; they use scripts/lib/web-env.ts or explicit variables.`,
);

const required = [
  'DATABASE_URL',
  'DATABASE_URL_UNPOOLED',
  'TEST_DATABASE_URL',
  'GITHUB_CLIENT_ID',
  'GITHUB_CLIENT_SECRET',
  'BETTER_AUTH_SECRET',
  'BETTER_AUTH_URL',
  'WORKSPACE_ALLOWED_EMAILS',
];
for (const name of required) check(!!env[name]?.trim(), `${name} present`);

const prodPooled = describeDatabaseUrl(env['DATABASE_URL']);
const prodDirect = describeDatabaseUrl(env['DATABASE_URL_UNPOOLED']);
const test = describeDatabaseUrl(env['TEST_DATABASE_URL']);
for (const [name, f] of [
  ['DATABASE_URL', prodPooled],
  ['DATABASE_URL_UNPOOLED', prodDirect],
  ['TEST_DATABASE_URL', test],
] as const) {
  out(
    `INFO  ${name}: scheme=${f.scheme} pooled=${f.pooled} endpoint#=${f.endpointFingerprint} db#=${f.databaseFingerprint} sslmode=${f.sslmode} channel_binding=${f.channelBinding}`,
  );
}
check(prodPooled.pooled, 'DATABASE_URL uses a pooled (-pooler) endpoint');
check(!prodDirect.pooled && prodDirect.present, 'DATABASE_URL_UNPOOLED uses a direct endpoint');
check(
  !!prodPooled.endpointFingerprint &&
    prodPooled.endpointFingerprint === prodDirect.endpointFingerprint,
  'DATABASE_URL and DATABASE_URL_UNPOOLED point at the same production endpoint',
);
check(
  !!test.endpointFingerprint && test.endpointFingerprint !== prodPooled.endpointFingerprint,
  'TEST_DATABASE_URL points at a different endpoint (branch) than production',
);
for (const [name, f] of [
  ['DATABASE_URL', prodPooled],
  ['DATABASE_URL_UNPOOLED', prodDirect],
  ['TEST_DATABASE_URL', test],
] as const) {
  check(f.sslmode === 'require' || f.sslmode === 'verify-full', `${name} requests TLS`);
}

const secret = env['BETTER_AUTH_SECRET'] ?? '';
check(secret.length >= 32, 'BETTER_AUTH_SECRET has at least 32 characters');
const allow = (env['WORKSPACE_ALLOWED_EMAILS'] ?? '').split(',').filter((e) => e.trim());
check(
  allow.length > 0 && allow.every((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e.trim())),
  `WORKSPACE_ALLOWED_EMAILS has ${allow.length} well-formed address(es)`,
);

let authOrigin: URL | null = null;
try {
  authOrigin = new URL(env['BETTER_AUTH_URL'] ?? '');
} catch {
  authOrigin = null;
}
const port = env['PORT'] ?? '3000';
const isLocal = !!authOrigin && ['localhost', '127.0.0.1'].includes(authOrigin.hostname);
if (authOrigin && isLocal) out(`INFO  BETTER_AUTH_URL origin: ${authOrigin.origin}`);
const authPort = authOrigin
  ? authOrigin.port || (authOrigin.protocol === 'https:' ? '443' : '80')
  : '';
check(!!authOrigin, 'BETTER_AUTH_URL parses as a URL');
check(!isLocal || authPort === port, `BETTER_AUTH_URL port matches PORT (${port})`);
let appUrl: URL | null = null;
try {
  appUrl = new URL(env['NEXT_PUBLIC_APP_URL'] ?? '');
} catch {
  appUrl = null;
}
check(
  !appUrl || !authOrigin || appUrl.origin === authOrigin.origin,
  'NEXT_PUBLIC_APP_URL and BETTER_AUTH_URL share an origin',
);
out(
  `INFO  NODE_ENV in env file: ${env['NODE_ENV'] ? 'set' : 'unset'} (Next.js ignores non-standard values and sets its own)`,
);

// The same config reader the server uses, with the test database (never production) for
// local authentication acceptance.
const devAuth = readAuthConfig({
  ...env,
  NODE_ENV: 'development',
  DATABASE_URL: env['TEST_DATABASE_URL'],
});
check(devAuth.configured, 'Auth configuration is complete for local development');
if (!devAuth.configured) out(`      missing: ${devAuth.missing.join('; ')}`);
if (devAuth.configured) {
  out(`INFO  OAuth providers: ${Object.keys(devAuth.config.providers).join(', ')}`);
  out(`INFO  GitHub callback path: /api/auth/callback/github on the BETTER_AUTH_URL origin`);
}

const providers = [
  'GEMINI_API_KEY',
  'GEMINI_MODEL',
  'TAVILY_API_KEY',
  'BRAVE_SEARCH_API_KEY',
  'SERPER_API_KEY',
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_API_TOKEN',
  'GROQ_API_KEY',
  'OPENROUTER_API_KEY',
];
out(
  `INFO  Provider variables present: ${providers.filter((p) => env[p]?.trim()).length}/${providers.length} (${providers.filter((p) => !env[p]?.trim()).join(', ') || 'none missing'})`,
);
check(env['CONFIDENTIAL_ROUTING_ENABLED'] !== 'true', 'Confidential routing is not enabled');

out(failures.length === 0 ? '\nAll checks passed.' : `\n${failures.length} check(s) failed.`);
process.exit(failures.length === 0 ? 0 : 1);
