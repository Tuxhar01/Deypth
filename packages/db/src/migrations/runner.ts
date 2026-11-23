import * as fs from 'node:fs';
import * as path from 'node:path';
import type { IDatabaseClient } from '../client';

export interface MigrationFile {
  version: number;
  name: string;
  sql: string;
}

export interface MigrationResult {
  applied: string[];
  alreadyApplied: string[];
}

export class MigrationRunner {
  private client: IDatabaseClient;
  private migrationsDir: string;

  constructor(client: IDatabaseClient, migrationsDir?: string) {
    this.client = client;
    this.migrationsDir = migrationsDir ?? path.join(__dirname);
  }

  /**
   * Discovers and parses all versioned .sql files.
   * Format: 001_initial_schema.sql -> { version: 1, name: '001_initial_schema', sql: ... }
   */
  loadMigrationFiles(): MigrationFile[] {
    if (!fs.existsSync(this.migrationsDir)) {
      return [];
    }

    const files = fs
      .readdirSync(this.migrationsDir)
      .filter((file) => file.endsWith('.sql'))
      .sort();

    return files.map((file) => {
      const match = file.match(/^(\d+)_(.+)\.sql$/);
      if (!match) {
        throw new Error(
          `Invalid migration filename format: ${file}. Expected format: <version>_<name>.sql (e.g., 001_initial_schema.sql)`,
        );
      }
      const version = parseInt(match[1]!, 10);
      const name = match[2]!;
      const fullPath = path.join(this.migrationsDir, file);
      const sql = fs.readFileSync(fullPath, 'utf8');

      return { version, name, sql };
    });
  }

  /**
   * Ensures schema_migrations tracking table exists.
   */
  async ensureMigrationsTable(): Promise<void> {
    await this.client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INT PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
  }

  /**
   * Retrieves versions of already applied migrations.
   */
  async getAppliedVersions(): Promise<Set<number>> {
    await this.ensureMigrationsTable();
    const res = await this.client.query<{ version: number }>(
      'SELECT version FROM schema_migrations ORDER BY version ASC;',
    );
    return new Set(res.rows.map((r) => r.version));
  }

  /**
   * Executes all pending migrations in ascending version order.
   * Safe to run multiple times (idempotent).
   */
  async runMigrations(migrations?: MigrationFile[]): Promise<MigrationResult> {
    // Acquire PostgreSQL advisory lock to serialize concurrent migration executions
    let hasAdvisoryLock = false;
    try {
      await this.client.query('SELECT pg_advisory_lock(4281982);');
      hasAdvisoryLock = true;
    } catch {
      // In-memory emulator (pg-mem) does not support advisory lock functions
    }

    try {
      const allMigrations = migrations ?? this.loadMigrationFiles();
      allMigrations.sort((a, b) => a.version - b.version);

      const appliedVersions = await this.getAppliedVersions();
      const applied: string[] = [];
      const alreadyApplied: string[] = [];

      for (const mig of allMigrations) {
        // Double-check applied status before execution
        let isAlreadyApplied = appliedVersions.has(mig.version);
        if (!isAlreadyApplied) {
          const check = await this.client.query<{ version: number }>(
            'SELECT version FROM schema_migrations WHERE version = $1;',
            [mig.version],
          );
          if (check.rows.length > 0) {
            isAlreadyApplied = true;
          }
        }

        if (isAlreadyApplied) {
          alreadyApplied.push(`${mig.version}_${mig.name}`);
          continue;
        }

        await this.client.transaction(async (session) => {
          // Re-verify inside transaction to prevent concurrent dual application
          const innerCheck = await session.query<{ version: number }>(
            'SELECT version FROM schema_migrations WHERE version = $1;',
            [mig.version],
          );
          if (innerCheck.rows.length > 0) {
            return;
          }

          // Execute DDL
          await session.query(mig.sql);

          // Record migration
          await session.query(
            'INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, NOW()) ON CONFLICT (version) DO NOTHING;',
            [mig.version, mig.name],
          );
        });

        applied.push(`${mig.version}_${mig.name}`);
      }

      return { applied, alreadyApplied };
    } finally {
      if (hasAdvisoryLock) {
        try {
          await this.client.query('SELECT pg_advisory_unlock(4281982);');
        } catch {
          // preserve lock state
        }
      }
    }
  }
}
