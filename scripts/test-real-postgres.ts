/**
 * Real-PostgreSQL acceptance run against the isolated test branch.
 *
 *   pnpm test:real-postgres
 *
 * Reads TEST_DATABASE_URL from the process environment or apps/web/.env.local. Before running,
 * it checks that the test endpoint differs from the production endpoints, then runs the
 * acceptance suites with DB_ACCEPTANCE=real in a child process whose environment contains
 * TEST_DATABASE_URL and no production database variable. Every test works in its own throwaway
 * schema, dropped afterwards. Values are never printed.
 */
import { spawnSync } from 'node:child_process';
import { dropAcceptanceSchemas } from '../packages/db/src/testing';
import { describeDatabaseUrl, loadWebEnv } from './lib/web-env';

const { env: fileEnv } = loadWebEnv('development');
const testUrl = process.env['TEST_DATABASE_URL'] ?? fileEnv['TEST_DATABASE_URL'];
if (!testUrl || !(testUrl.startsWith('postgresql://') || testUrl.startsWith('postgres://'))) {
  console.error('Set TEST_DATABASE_URL to the isolated test database.');
  process.exit(1);
}

const test = describeDatabaseUrl(testUrl);
for (const name of ['DATABASE_URL', 'DATABASE_URL_UNPOOLED', 'MIGRATION_DATABASE_URL']) {
  const other = describeDatabaseUrl(process.env[name] ?? fileEnv[name]);
  if (other.endpointFingerprint && other.endpointFingerprint === test.endpointFingerprint) {
    console.error(`Refusing: TEST_DATABASE_URL uses the same endpoint as ${name}.`);
    process.exit(1);
  }
}
console.log(`Test endpoint#=${test.endpointFingerprint} pooled=${test.pooled}`);

const childEnv: Record<string, string | undefined> = { ...process.env };
for (const name of ['DATABASE_URL', 'DATABASE_URL_UNPOOLED', 'MIGRATION_DATABASE_URL']) {
  delete childEnv[name];
}
childEnv['TEST_DATABASE_URL'] = testUrl;
childEnv['DB_ACCEPTANCE'] = 'real';

const suites = [
  'packages/db/tests/postgres-integration.test.ts',
  'packages/db/tests/jobs.test.ts',
  'packages/db/tests/workspace.test.ts',
  'apps/web/tests/persistence-fidelity.test.ts',
  'apps/web/tests/workspace-api.test.ts',
  'apps/web/tests/auth-session.test.ts',
  'apps/web/tests/api-routes.test.ts',
  'apps/web/tests/investigation-retrieval.test.ts',
  'apps/web/tests/ingestion-workspace.test.ts',
  'apps/web/tests/phase8-workspace.test.ts',
  'apps/web/tests/phase9-compare.test.ts',
  'apps/web/tests/phase10-review.test.ts',
  'apps/web/tests/phase11-workspace.test.ts',
];
// Test files given on the command line replace the default list; other arguments pass through.
const args = process.argv.slice(2);
const fileArgs = args.filter((a) => a.endsWith('.test.ts'));
const extra = args.filter((a) => !a.endsWith('.test.ts'));
if (fileArgs.length > 0) suites.splice(0, suites.length, ...fileArgs);
const result = spawnSync(
  'pnpm',
  [
    'exec',
    'vitest',
    'run',
    ...suites,
    '--testTimeout=120000',
    '--hookTimeout=120000',
    '--maxWorkers=3',
    '--minWorkers=1',
    ...extra,
  ],
  { stdio: 'inherit', shell: process.platform === 'win32', env: childEnv },
);
dropAcceptanceSchemas(testUrl)
  .then((n) => console.log(`Dropped ${n} acceptance schema(s).`))
  .catch(() => console.error('Could not drop acceptance schemas; run again to clean up.'))
  .finally(() => process.exit(result.status ?? 1));
