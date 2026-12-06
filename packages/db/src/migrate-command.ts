import { Pool } from 'pg';
import { PgDatabaseClient } from './client';
import { DatabaseConfigError, resolvePoolSettings } from './config';
import { MigrationIntegrityError, MigrationRunner } from './migrations/runner';

/**
 * Shared migration command. Uses MIGRATION_DATABASE_URL when set (a direct, non-pooled
 * connection, as Neon recommends for schema changes), otherwise DATABASE_URL. TLS follows the
 * same verified policy as the application. `--verify` only checks history and checksums.
 * Prints names, versions and error codes only; never the connection string.
 */
export async function runMigrateCommand(
  migrationsDir: string,
  argv: string[] = process.argv.slice(2),
): Promise<number> {
  const env = {
    ...process.env,
    DATABASE_URL: process.env['MIGRATION_DATABASE_URL'] ?? process.env['DATABASE_URL'],
  };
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
    if (!(await client.isConnected())) {
      console.error('ERROR: could not connect to the database.');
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
