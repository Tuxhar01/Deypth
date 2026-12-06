/**
 * Runs the real-PostgreSQL integration suite against a disposable database.
 *
 *   $env:TEST_DATABASE_URL='postgresql://postgres:<password>@localhost:5432/deypth_test'
 *   pnpm test:real-postgres
 *
 * Each test creates and drops its own schema. TEST_DATABASE_URL must never point at a database
 * holding real data. DATABASE_URL is not read.
 */
import { spawnSync } from 'node:child_process';

const url = process.env['TEST_DATABASE_URL'];
if (!url || !(url.startsWith('postgresql://') || url.startsWith('postgres://'))) {
  console.error('Set TEST_DATABASE_URL to a disposable PostgreSQL database.');
  process.exit(1);
}

const result = spawnSync(
  'pnpm',
  ['exec', 'vitest', 'run', 'packages/db/tests/postgres-integration.test.ts'],
  { stdio: 'inherit', shell: process.platform === 'win32' },
);
process.exit(result.status ?? 1);
