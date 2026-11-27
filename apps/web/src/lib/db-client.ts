import { Pool } from 'pg';
import { PgDatabaseClient, type IDatabaseClient } from '@ghostwriter/db';

let poolInstance: Pool | null = null;
let clientInstance: IDatabaseClient | null = null;

/**
 * Returns a singleton database client if DATABASE_URL is configured.
 * Operates in transient non-persisted mode if DATABASE_URL is omitted or invalid.
 */
export function getDatabaseClient(): IDatabaseClient | null {
  if (clientInstance) {
    return clientInstance;
  }

  const dbUrl = process.env['DATABASE_URL'];
  if (!dbUrl || !dbUrl.startsWith('postgresql://')) {
    return null;
  }

  if (!clientInstance) {
    const maxConnections = Number(process.env['DB_MAX_CONNECTIONS']) || 5;
    const ssl = process.env['DB_SSL'] === 'true';

    poolInstance = new Pool({
      connectionString: dbUrl,
      max: maxConnections,
      idleTimeoutMillis: 30000,
      ssl: ssl ? { rejectUnauthorized: false } : undefined,
    });

    clientInstance = new PgDatabaseClient(poolInstance);
  }

  return clientInstance;
}

/**
 * Checks connectivity to the configured database.
 */
export async function checkDatabaseHealth(): Promise<'connected' | 'transient' | 'error'> {
  const dbUrl = process.env['DATABASE_URL'];
  if (!dbUrl || !dbUrl.startsWith('postgresql://')) {
    return 'transient';
  }

  const client = getDatabaseClient();
  if (!client) {
    return 'transient';
  }

  try {
    const isConnected = await client.isConnected();
    return isConnected ? 'connected' : 'error';
  } catch {
    return 'error';
  }
}

/**
 * Shuts down database connection pool cleanly.
 */
export async function closeDatabaseClient(): Promise<void> {
  if (poolInstance) {
    try {
      await poolInstance.end();
    } catch {
      // ignore close errors during shutdown
    }
    poolInstance = null;
    clientInstance = null;
  }
}

/**
 * Test helper to inject mock database client.
 */
export function setDatabaseClientForTesting(client: IDatabaseClient | null): void {
  clientInstance = client;
}
