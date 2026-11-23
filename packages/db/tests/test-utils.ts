import { DataType, newDb, type IMemoryDb } from 'pg-mem';
import { Pool } from 'pg';
import { PgDatabaseClient, type IDatabaseClient, type IDatabaseSession } from '../src/client';
import { MigrationRunner } from '../src/migrations/runner';

export interface TestDatabaseContext {
  client: IDatabaseClient;
  runner: MigrationRunner;
  isRealPostgres: boolean;
  cleanup: () => Promise<void>;
}

export async function createTestDatabase(): Promise<TestDatabaseContext> {
  const realUrl = process.env.DATABASE_URL;

  if (realUrl && realUrl.startsWith('postgresql://')) {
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
    isRealPostgres: false,
    cleanup: async () => {
      await pool.end();
    },
  };
}
