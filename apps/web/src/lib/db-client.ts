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

export type DatabaseHealthStatus = 'connected' | 'configured' | 'transient' | 'error';

/**
 * Checks connectivity to the configured database.
 * Returns:
 * - 'connected': DATABASE_URL is configured and live query succeeded.
 * - 'configured': DATABASE_URL is set but client has not yet connected or is being initialized.
 * - 'transient': DATABASE_URL is omitted or not a PostgreSQL URL (in-memory mode).
 * - 'error': DATABASE_URL is configured but connection attempt failed.
 */
export async function checkDatabaseHealth(): Promise<DatabaseHealthStatus> {
  const dbUrl = process.env['DATABASE_URL'];
  if (!dbUrl || !dbUrl.startsWith('postgresql://')) {
    return 'transient';
  }

  const client = getDatabaseClient();
  if (!client) {
    return 'configured';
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

// Register process exit listeners for graceful container shutdown
if (typeof window === 'undefined' && typeof process !== 'undefined') {
  const gracefulShutdown = () => {
    closeDatabaseClient().catch(() => {});
  };
  process.once('SIGTERM', gracefulShutdown);
  process.once('SIGINT', gracefulShutdown);
}

/**
 * Test helper to inject mock database client.
 */
export function setDatabaseClientForTesting(client: IDatabaseClient | null): void {
  clientInstance = client;
}
