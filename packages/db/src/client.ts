import type { Pool, PoolClient } from 'pg';

export interface QueryResult<R = Record<string, unknown>> {
  rows: R[];
  rowCount: number | null;
}

export interface IDatabaseSession {
  query<R = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<R>>;
}

export interface IDatabaseClient extends IDatabaseSession {
  transaction<T>(fn: (session: IDatabaseSession) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  isConnected(): Promise<boolean>;
}

export class PgDatabaseClient implements IDatabaseClient {
  private pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  async query<R = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<QueryResult<R>> {
    const res = await this.pool.query(sql, params);
    return {
      rows: res.rows as R[],
      rowCount: res.rowCount,
    };
  }

  async transaction<T>(fn: (session: IDatabaseSession) => Promise<T>): Promise<T> {
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const session: IDatabaseSession = {
        query: async <R = Record<string, unknown>>(
          sql: string,
          params?: unknown[],
        ): Promise<QueryResult<R>> => {
          const res = await client.query(sql, params);
          return {
            rows: res.rows as R[],
            rowCount: res.rowCount,
          };
        },
      };

      const result = await fn(session);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // preserve original error
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async isConnected(): Promise<boolean> {
    try {
      const res = await this.pool.query('SELECT 1 as connected');
      return (res.rowCount ?? 0) > 0;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
