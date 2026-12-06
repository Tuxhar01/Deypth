/**
 * Test-only database factories (pg-mem emulator and opt-in real PostgreSQL). Imported only by
 * test suites through @ghostwriter/db/testing; never by application code.
 */
import { DataType, newDb, type IMemoryDb } from 'pg-mem';
import { Pool } from 'pg';
import { PgDatabaseClient, type IDatabaseClient, type IDatabaseSession } from './client';
import { MigrationRunner } from './migrations/runner';

export interface TestDatabaseContext {
  client: IDatabaseClient;
  runner: MigrationRunner;
  isRealPostgres: boolean;
  /** Underlying pg-compatible pool (pg-mem adapter or real pg Pool). */
  pool?: Pool;
  cleanup: () => Promise<void>;
}

/**
 * Real PostgreSQL for the opt-in integration suite. Reads TEST_DATABASE_URL only (never
 * DATABASE_URL), and each call works in a fresh schema that is dropped on cleanup.
 */
export async function createRealPostgresDatabase(): Promise<TestDatabaseContext | null> {
  const url = process.env['TEST_DATABASE_URL'];
  if (!url || !(url.startsWith('postgresql://') || url.startsWith('postgres://'))) return null;
  const schema = `phase6_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const admin = new Pool({ connectionString: url, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema};`);
  await admin.end();
  const pool = new Pool({ connectionString: url, max: 8, options: `-c search_path=${schema}` });
  const client = new PgDatabaseClient(pool);
  return {
    client,
    runner: new MigrationRunner(client),
    isRealPostgres: true,
    cleanup: async () => {
      await pool.query(`DROP SCHEMA ${schema} CASCADE;`);
      await pool.end();
    },
  };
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
