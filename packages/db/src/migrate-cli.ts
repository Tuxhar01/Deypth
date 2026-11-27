import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { PgDatabaseClient } from './client';
import { MigrationRunner } from './migrations/runner';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function run(): Promise<void> {
  const dbUrl = process.env['DATABASE_URL'];
  if (!dbUrl || !dbUrl.startsWith('postgresql://')) {
    console.error('ERROR: DATABASE_URL environment variable is not configured or invalid.');
    console.error(
      'Usage: DATABASE_URL=postgresql://user:pass@host:port/dbname pnpm --filter @ghostwriter/db migrate',
    );
    process.exit(1);
  }

  console.log('Connecting to PostgreSQL database...');
  const pool = new Pool({
    connectionString: dbUrl,
    max: 2,
    ssl: process.env['DB_SSL'] === 'true' ? { rejectUnauthorized: false } : undefined,
  });

  const client = new PgDatabaseClient(pool);
  const migrationsDir = path.join(__dirname, 'migrations');
  const runner = new MigrationRunner(client, migrationsDir);

  try {
    const isConnected = await client.isConnected();
    if (!isConnected) {
      throw new Error('Connection check failed. Check DATABASE_URL and database availability.');
    }

    console.log(`Running migrations from ${migrationsDir}...`);
    const result = await runner.runMigrations();
    console.log(
      `✓ Migration run complete: ${result.applied.length} applied, ${result.alreadyApplied.length} already current.`,
    );
    if (result.applied.length > 0) {
      for (const name of result.applied) {
        console.log(`  + Applied: ${name}`);
      }
    }
  } catch (err) {
    console.error('✗ Migration execution failed:', err);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

run();
