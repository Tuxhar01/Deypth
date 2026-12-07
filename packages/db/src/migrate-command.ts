import { Pool } from 'pg';
import { PgDatabaseClient } from './client';
import { DatabaseConfigError, resolvePoolSettings } from './config';
import { MigrationIntegrityError, MigrationRunner } from './migrations/runner';

export function isPooledNeonUrl(value: string): boolean {
  try {
    return (new URL(value).hostname.split('.')[0] ?? '').endsWith('-pooler');
  } catch {
    return false;
  }
}

/**
 * Shared migration command. Uses MIGRATION_DATABASE_URL, then DATABASE_URL_UNPOOLED (direct,
 * non-pooled connections, as Neon recommends for schema changes), then DATABASE_URL. A pooled
 * Neon endpoint is refused unless --allow-pooled is given. TLS follows the
 * same verified policy as the application. `--verify` only checks history and checksums.
 * Prints names, versions and error codes only; never the connection string.
 */
export async function runMigrateCommand(
  migrationsDir: string,
  argv: string[] = process.argv.slice(2),
): Promise<number> {
  const chosen =
    process.env['MIGRATION_DATABASE_URL'] ??
    process.env['DATABASE_URL_UNPOOLED'] ??
    process.env['DATABASE_URL'];
  if (chosen && isPooledNeonUrl(chosen) && !argv.includes('--allow-pooled')) {
    console.error(
      'ERROR: the migration URL is a pooled (-pooler) endpoint. Use the direct endpoint ' +
        '(MIGRATION_DATABASE_URL or DATABASE_URL_UNPOOLED), or pass --allow-pooled.',
    );
    return 1;
  }
  const env = { ...process.env, DATABASE_URL: chosen };
  let settings;
  try {
    settings = resolvePoolSettings(env);
  } catch (err) {
    if (err instanceof DatabaseConfigError) {
      console.error(`ERROR: database configuration rejected (${err.code}): ${err.message}`);
      return 1;
    }
    throw err;
  }
  if (!settings) {
    console.error('ERROR: set MIGRATION_DATABASE_URL or DATABASE_URL to a PostgreSQL URL.');
    return 1;
  }

  const pool = new Pool({ ...settings, max: 1 });
  const client = new PgDatabaseClient(pool);
  const runner = new MigrationRunner(client, migrationsDir);
  try {
    // Serverless databases (Neon scale-to-zero) can refuse the first connection while waking.
    let connected = false;
    for (let attempt = 1; attempt <= 3 && !connected; attempt++) {
      connected = await client.isConnected();
      if (!connected && attempt < 3) await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
    if (!connected) {
      console.error('ERROR: could not connect to the database (3 attempts).');
      return 1;
    }
    if (argv.includes('--verify')) {
      const { pending } = await runner.verify();
      console.log(
        pending.length === 0
          ? 'Migration history verified: all migrations applied, checksums match.'
          : `Migration history verified. Pending versions: ${pending.join(', ')}`,
      );
      return 0;
    }
    const result = await runner.runMigrations();
    console.log(
      `Migration complete: ${result.applied.length} applied, ${result.alreadyApplied.length} already current.`,
    );
    for (const name of result.applied) console.log(`  + Applied: ${name}`);
    for (const name of result.adoptedChecksums) console.log(`  = Checksum recorded: ${name}`);
    return 0;
  } catch (err) {
    if (err instanceof MigrationIntegrityError) {
      console.error(
        `ERROR: migration integrity check failed (${err.code}, version ${err.version}).`,
      );
      console.error(err.message);
    } else {
      console.error(
        `ERROR: migration failed (${err instanceof Error ? err.name : 'UnknownError'}). The failing migration was rolled back.`,
      );
    }
    return 1;
  } finally {
    await pool.end();
  }
}
