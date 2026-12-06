/**
 * Applies pending migrations, or checks history and checksums with --verify.
 *
 *   $env:MIGRATION_DATABASE_URL='postgresql://...'   # direct (non-pooled) connection
 *   pnpm migrate            # apply pending migrations
 *   pnpm migrate --verify   # read-only check
 */
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrateCommand } from '../packages/db/src/migrate-command';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

runMigrateCommand(path.resolve(__dirname, '../packages/db/src/migrations')).then((code) =>
  process.exit(code),
);
