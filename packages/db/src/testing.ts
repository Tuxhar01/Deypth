/**
 * Test-only database factories (pg-mem emulator and opt-in real PostgreSQL). Imported only by
 * test suites through @ghostwriter/db/testing; never by application code.
 */
import * as crypto from 'node:crypto';
import { DataType, newDb, type IMemoryDb } from 'pg-mem';
import { Pool } from 'pg';
import { PgDatabaseClient, type IDatabaseClient, type IDatabaseSession } from './client';
import { resolvePoolSettings } from './config';
import { MigrationRunner } from './migrations/runner';

export interface TestDatabaseContext {
  client: IDatabaseClient;
  runner: MigrationRunner;
  isRealPostgres: boolean;
  /** Underlying pg-compatible pool (pg-mem adapter or real pg Pool). */
  pool?: Pool;
  /** Throwaway schema name (real PostgreSQL only). */
  schema?: string;
  cleanup: () => Promise<void>;
}

/**
 * Real PostgreSQL for the opt-in integration suite. Reads TEST_DATABASE_URL only (never
 * DATABASE_URL), and each call works in a fresh schema that is dropped on cleanup.
 */
export async function createRealPostgresDatabase(
  options: { fresh?: boolean } = {},
): Promise<TestDatabaseContext | null> {
  const url = process.env['TEST_DATABASE_URL'];
  if (!url || !(url.startsWith('postgresql://') || url.startsWith('postgres://'))) return null;
  assertNotProduction(url);
  if (!options.fresh) return sharedRealDatabase(url);
  // Same verified-TLS policy as the application.
  const settings = resolvePoolSettings({ DATABASE_URL: url, NODE_ENV: 'production' })!;
  const schema = `phase6_test_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const admin = new Pool({ ...settings, max: 1, connectionTimeoutMillis: 20_000 });
  admin.on('error', () => undefined);
  await withConnectRetry(() => admin.query(`CREATE SCHEMA ${schema};`));
  await admin.end();
  const pool = new Pool({ ...settings, max: 6, connectionTimeoutMillis: 20_000 });
  // Every pooled connection works only inside this test's schema (direct connections only).
  pool.on('connect', (c) => {
    void c.query(`SET search_path TO ${schema}`);
  });
  pool.on('error', () => undefined);
  const client = new PgDatabaseClient(pool);
  return {
    client,
    runner: new MigrationRunner(client),
    isRealPostgres: true,
    pool,
    schema,
    cleanup: async () => {
      await pool.query(`DROP SCHEMA ${schema} CASCADE;`);
      await pool.end();
    },
  };
}

interface SharedReal {
  pool: Pool;
  client: PgDatabaseClient;
  schema: string;
  tables: string[];
}
let sharedReal: Promise<SharedReal> | null = null;

/**
 * One migrated schema per test worker process, truncated before each test. Migrating a fresh
 * schema for every test costs dozens of round trips to a remote database; truncation gives the
 * same isolation (each test starts from empty tables) for one statement. Schemas are named
 * phase6_acc_<pid> and recreated at the first use in each worker.
 */
async function sharedRealDatabase(url: string): Promise<TestDatabaseContext> {
  if (!sharedReal) {
    sharedReal = (async () => {
      const settings = resolvePoolSettings({ DATABASE_URL: url, NODE_ENV: 'production' })!;
      const schema = `phase6_acc_${process.pid}`;
      const pool = new Pool({ ...settings, max: 6, connectionTimeoutMillis: 20_000 });
      pool.on('connect', (c) => {
        void c.query(`SET search_path TO ${schema}`);
      });
      pool.on('error', () => undefined);
      await withConnectRetry(() => pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE;`));
      await pool.query(`CREATE SCHEMA ${schema};`);
      const client = new PgDatabaseClient(pool);
      await new MigrationRunner(client).runMigrations();
      const res = await pool.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = $1 AND table_type = 'BASE TABLE' AND table_name <> 'schema_migrations';`,
        [schema],
      );
      return { pool, client, schema, tables: res.rows.map((r) => r.table_name) };
    })();
  }
  const shared = await sharedReal;
  await withConnectRetry(() =>
    shared.pool.query(
      `TRUNCATE ${shared.tables.map((t) => `${shared.schema}.${t}`).join(', ')} RESTART IDENTITY CASCADE;`,
    ),
  );
  return {
    client: shared.client,
    // Migrations are already applied; running them again is a no-op that verifies checksums.
    runner: new MigrationRunner(shared.client),
    isRealPostgres: true,
    pool: shared.pool,
    schema: shared.schema,
    // The pool and schema are reused by the next test in this worker.
    cleanup: async () => undefined,
  };
}

/** Drops every acceptance schema left on the test database (used by the acceptance runner). */
export async function dropAcceptanceSchemas(url: string): Promise<number> {
  assertNotProduction(url);
  const settings = resolvePoolSettings({ DATABASE_URL: url, NODE_ENV: 'production' })!;
  const pool = new Pool({ ...settings, max: 1 });
  try {
    const res = await pool.query<{ nspname: string }>(
      `SELECT nspname FROM pg_namespace WHERE nspname LIKE 'phase6\\_%';`,
    );
    for (const row of res.rows) await pool.query(`DROP SCHEMA ${row.nspname} CASCADE;`);
    return res.rows.length;
  } finally {
    await pool.end();
  }
}

/**
 * Retries transient connection failures (DNS hiccups, a serverless compute waking up) while
 * setting up a test database. Query errors are not retried.
 */
async function withConnectRetry<T>(fn: () => Promise<T>, attempts = 5): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      const message = err instanceof Error ? `${err.name} ${err.message}` : String(err);
      const transient =
        /ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|connection timeout|Connection terminated|AggregateError/i.test(
          message,
        ) ||
        (err instanceof Error && err.constructor.name === 'AggregateError');
      if (!transient) throw err;
      last = err;
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    }
  }
  throw last;
}

/**
 * Refuses a test URL that matches the configured production database endpoint. The acceptance
 * runner also removes DATABASE_URL from the test environment; this is a second guard.
 */
function assertNotProduction(testUrl: string): void {
  const endpoint = (u: string) => {
    try {
      const host = new URL(u).hostname.toLowerCase();
      return host.replace(/^([^.]+)-pooler\./, '$1.');
    } catch {
      return null;
    }
  };
  const test = endpoint(testUrl);
  for (const name of ['DATABASE_URL', 'DATABASE_URL_UNPOOLED', 'MIGRATION_DATABASE_URL']) {
    const other = process.env[name];
    if (other && endpoint(other) === test) {
      throw new Error(`TEST_DATABASE_URL points at the same endpoint as ${name}; refusing to run.`);
    }
  }
}

/** True when the acceptance suites should run against TEST_DATABASE_URL (DB_ACCEPTANCE=real). */
export function isRealAcceptanceMode(): boolean {
  return process.env['DB_ACCEPTANCE'] === 'real' && !!process.env['TEST_DATABASE_URL'];
}

/**
 * The database for acceptance suites: real PostgreSQL in a throwaway schema when
 * DB_ACCEPTANCE=real, otherwise the in-memory emulator.
 */
export async function createAcceptanceDatabase(): Promise<TestDatabaseContext> {
  if (isRealAcceptanceMode()) {
    const real = await createRealPostgresDatabase();
    if (!real) throw new Error('DB_ACCEPTANCE=real requires a PostgreSQL TEST_DATABASE_URL.');
    return real;
  }
  return createMemoryDatabase();
}

/** Always the in-memory emulator, regardless of DATABASE_URL. */
export async function createMemoryDatabase(): Promise<TestDatabaseContext> {
  return createTestDatabase({ forceMemory: true });
}

export async function insertTestUser(
  client: IDatabaseClient,
  id: string,
  email = `${id}@example.test`,
): Promise<void> {
  await client.query(
    `INSERT INTO auth_users (id, name, email, email_verified, created_at, updated_at)
     VALUES ($1, $2, $3, true, NOW(), NOW());`,
    [id, `User ${id}`, email],
  );
}

export async function createTestDatabase(
  options: { forceMemory?: boolean } = {},
): Promise<TestDatabaseContext> {
  const realUrl = process.env.DATABASE_URL;

  if (!options.forceMemory && realUrl && realUrl.startsWith('postgresql://')) {
    const pool = new Pool({ connectionString: realUrl, max: 2 });
    const client = new PgDatabaseClient(pool);
    const runner = new MigrationRunner(client);

    return {
      client,
      runner,
      isRealPostgres: true,
      cleanup: async () => {
        await pool.end();
      },
    };
  }

  // Fallback to isolated in-memory PostgreSQL emulator
  const memDb = newDb({
    noAstCoverageCheck: true,
    autoCreateForeignKeyIndices: true,
  });

  // Register functions that pg-mem does not provide natively
  memDb.public.registerFunction({
    name: 'length',
    args: [DataType.text],
    returns: DataType.integer,
    implementation: (str: string) => (str ? str.length : 0),
  });

  const { Pool: MemPool } = memDb.adapters.createPg();
  const pool = new MemPool();

  class MemDatabaseClient extends PgDatabaseClient {
    private db: IMemoryDb;

    constructor(p: Pool, db: IMemoryDb) {
      super(p);
      this.db = db;
    }

    override async transaction<T>(fn: (session: IDatabaseSession) => Promise<T>): Promise<T> {
      const backup = this.db.backup();
      try {
        return await super.transaction(fn);
      } catch (err) {
        backup.restore();
        throw err;
      }
    }
  }

  const client = new MemDatabaseClient(pool, memDb);
  const runner = new MigrationRunner(client);

  return {
    client,
    runner,
    pool,
    isRealPostgres: false,
    cleanup: async () => {
      await pool.end();
    },
  };
}
