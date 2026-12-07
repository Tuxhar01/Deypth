/**
 * Applies pending migrations, or checks history and checksums with --verify.
 *
 *   pnpm migrate --target=test [--verify]         # TEST_DATABASE_URL
 *   pnpm migrate --target=production [--verify]   # DATABASE_URL_UNPOOLED (direct endpoint)
 *   pnpm migrate --target=production-pooled --verify   # read-only check through DATABASE_URL
 *   pnpm migrate [--verify]                       # MIGRATION_DATABASE_URL / DATABASE_URL_UNPOOLED /
 *                                                 # DATABASE_URL from the process environment
 *
 * With --target, the URL comes from the process environment or apps/web/.env.local. Production
 * always uses the direct (non-pooled) endpoint. Values are never printed.
 */
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrateCommand } from '../packages/db/src/migrate-command';
import { describeDatabaseUrl, loadWebEnv } from './lib/web-env';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationsDir = path.resolve(__dirname, '../packages/db/src/migrations');

const args = process.argv.slice(2);
const targetArg = args.find((a) => a.startsWith('--target='))?.split('=')[1];
const rest = args.filter((a) => !a.startsWith('--target='));

async function main(): Promise<number> {
  if (!targetArg) return runMigrateCommand(migrationsDir, rest);
  if (targetArg !== 'test' && targetArg !== 'production' && targetArg !== 'production-pooled') {
    console.error('--target must be "test", "production" or "production-pooled" (verify only).');
    return 1;
  }
  if (targetArg === 'production-pooled' && !rest.includes('--verify')) {
    console.error('production-pooled is read-only: use it with --verify.');
    return 1;
  }
  const { env: fileEnv } = loadWebEnv('development');
  const pick = (name: string) => process.env[name] ?? fileEnv[name];
  const url =
    targetArg === 'test'
      ? pick('TEST_DATABASE_URL')
      : targetArg === 'production'
        ? pick('DATABASE_URL_UNPOOLED')
        : pick('DATABASE_URL');
  if (!url) {
    console.error(
      `${targetArg === 'test' ? 'TEST_DATABASE_URL' : 'DATABASE_URL_UNPOOLED'} is not configured.`,
    );
    return 1;
  }
  const facts = describeDatabaseUrl(url);
  if (facts.pooled && targetArg !== 'production-pooled') {
    console.error('Refusing: migrations need the direct (non-pooled) endpoint.');
    return 1;
  }
  if (targetArg === 'production-pooled') rest.push('--allow-pooled');
  const prod = describeDatabaseUrl(pick('DATABASE_URL_UNPOOLED') ?? pick('DATABASE_URL'));
  if (targetArg === 'test' && facts.endpointFingerprint === prod.endpointFingerprint) {
    console.error('Refusing: TEST_DATABASE_URL uses the production endpoint.');
    return 1;
  }
  console.log(
    `Target: ${targetArg} (endpoint#=${facts.endpointFingerprint}, ${facts.pooled ? 'pooled' : 'direct'})`,
  );
  // Only the chosen URL reaches the command; NODE_ENV=production enforces verified TLS.
  process.env['MIGRATION_DATABASE_URL'] = url;
  process.env['NODE_ENV'] = 'production';
  return runMigrateCommand(migrationsDir, rest);
}

main().then((code) => process.exit(code));
