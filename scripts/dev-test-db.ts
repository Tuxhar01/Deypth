/**
 * Starts `next dev` for local authentication acceptance against the TEST database.
 *
 *   pnpm dev:testdb
 *
 * Next.js would otherwise load DATABASE_URL (production) from apps/web/.env.local. Process
 * environment variables take precedence over .env files, so this launcher sets DATABASE_URL to
 * TEST_DATABASE_URL and removes the production direct URL for the child process. It refuses to
 * start if the two endpoints are the same. Values are never printed.
 */
import { spawn } from 'node:child_process';
import { describeDatabaseUrl, loadWebEnv, WEB_DIR } from './lib/web-env';

const { env } = loadWebEnv('development');
const testUrl = env['TEST_DATABASE_URL'];
if (!testUrl) {
  console.error('TEST_DATABASE_URL is not configured.');
  process.exit(1);
}
const test = describeDatabaseUrl(testUrl);
const prod = describeDatabaseUrl(env['DATABASE_URL']);
if (!test.endpointFingerprint || test.endpointFingerprint === prod.endpointFingerprint) {
  console.error('Refusing: TEST_DATABASE_URL is missing or uses the production endpoint.');
  process.exit(1);
}

const childEnv: Record<string, string | undefined> = { ...process.env };
childEnv['DATABASE_URL'] = testUrl;
childEnv['DATABASE_URL_UNPOOLED'] = '';
delete childEnv['NODE_ENV'];
const port = env['PORT'] ?? '3000';
console.log(
  `Starting next dev on port ${port} with the TEST database (endpoint#=${test.endpointFingerprint}).`,
);
const child = spawn('pnpm', ['exec', 'next', 'dev', '-p', port], {
  cwd: WEB_DIR,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: childEnv,
});
child.on('exit', (code) => process.exit(code ?? 0));
