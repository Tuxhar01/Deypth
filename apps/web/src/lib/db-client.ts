import { Pool } from 'pg';
import {
  DatabaseConfigError,
  isPostgresUrl,
  PgDatabaseClient,
  resolvePoolSettings,
  type IDatabaseClient,
} from '@ghostwriter/db';

let poolInstance: Pool | null = null;
let clientInstance: IDatabaseClient | null = null;
let configErrorCode: DatabaseConfigError['code'] | null = null;

/**
 * Returns a singleton database client if DATABASE_URL is configured.
 * Operates in transient non-persisted mode if DATABASE_URL is omitted.
 *
 * A configured but unsafe URL (for example production without TLS, or sslmode=no-verify) does
 * not silently fall back: the client stays null and health reports 'error'.
 */
export function getDatabaseClient(): IDatabaseClient | null {
  if (clientInstance) {
    return clientInstance;
  }

  let settings;
  try {
    settings = resolvePoolSettings(process.env);
  } catch (err) {
    if (err instanceof DatabaseConfigError) {
      if (configErrorCode !== err.code) {
        // Code only: the URL contains credentials.
        console.error(
          JSON.stringify({ level: 'ERROR', event: 'DATABASE_CONFIG_REJECTED', code: err.code }),
        );
      }
      configErrorCode = err.code;
      return null;
    }
    throw err;
  }
  if (!settings) return null;
  configErrorCode = null;

  poolInstance = new Pool(settings);
  // An idle client error must not crash the process. Category only.
  poolInstance.on('error', () => {
    console.error(JSON.stringify({ level: 'ERROR', event: 'DATABASE_POOL_ERROR' }));
  });
  clientInstance = new PgDatabaseClient(poolInstance);
  return clientInstance;
}

/** The raw pool, for libraries that need a pg Pool (the authentication adapter). */
export function getDatabasePool(): Pool | null {
  getDatabaseClient();
  return poolInstance;
}

/** True when DATABASE_URL is set to a PostgreSQL URL, whether or not it was accepted. */
export function isDatabaseConfigured(): boolean {
  return isPostgresUrl(process.env['DATABASE_URL']);
}

export type DatabaseHealthStatus = 'connected' | 'configured' | 'transient' | 'error';

/**
 * Checks connectivity to the configured database.
 * Returns:
 * - 'connected': DATABASE_URL is configured and live query succeeded.
 * - 'configured': DATABASE_URL is set but client has not yet connected or is being initialized.
 * - 'transient': DATABASE_URL is omitted or not a PostgreSQL URL (in-memory mode).
 * - 'error': DATABASE_URL is configured but rejected (unsafe TLS) or the connection failed.
 */
export async function checkDatabaseHealth(): Promise<DatabaseHealthStatus> {
  if (!isDatabaseConfigured()) {
    return 'transient';
  }

  const client = getDatabaseClient();
  if (!client) {
    return configErrorCode ? 'error' : 'configured';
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
  configErrorCode = null;
}
