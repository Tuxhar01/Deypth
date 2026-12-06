import * as crypto from 'node:crypto';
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
  /** Versions recorded before checksums existed, whose checksum was recorded on this run. */
  adoptedChecksums: string[];
}

/**
 * Raised when the migration history and the migration files disagree. Applied migrations are
 * immutable: an edited, removed or unknown migration stops the runner before it changes anything.
 */
export class MigrationIntegrityError extends Error {
  readonly code:
    | 'CHECKSUM_MISMATCH'
    | 'UNKNOWN_APPLIED_VERSION'
    | 'VERSION_GAP'
    | 'DUPLICATE_VERSION'
    | 'OUT_OF_ORDER';
  readonly version: number;

  constructor(code: MigrationIntegrityError['code'], version: number, message: string) {
    super(message);
    this.name = 'MigrationIntegrityError';
    this.code = code;
    this.version = version;
  }
}

/** Advisory lock key that serializes migration runs. */
const MIGRATION_LOCK_KEY = 4281982;

/**
 * SHA-256 of the migration text with line endings normalized, so a checkout with CRLF line
 * endings produces the same checksum as one with LF.
 */
export function computeMigrationChecksum(sql: string): string {
  return crypto.createHash('sha256').update(sql.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

export interface AppliedMigration {
  version: number;
  name: string;
  checksum: string | null;
}

export class MigrationRunner {
  private client: IDatabaseClient;
  private migrationsDir: string;

  constructor(client: IDatabaseClient, migrationsDir?: string) {
    this.client = client;
    this.migrationsDir = migrationsDir ?? path.join(__dirname);
  }

  /**
   * Discovers and parses all versioned .sql files in the migrations directory. Subdirectories
   * (for example `rollback/`) are ignored. Versions must be unique and contiguous from 1.
   * Format: 001_initial_schema.sql -> { version: 1, name: 'initial_schema', sql: ... }
   */
  loadMigrationFiles(): MigrationFile[] {
    if (!fs.existsSync(this.migrationsDir)) {
      return [];
    }

    const files = fs
      .readdirSync(this.migrationsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
      .map((entry) => entry.name)
      .sort();

    const migrations = files.map((file) => {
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

    assertContiguousVersions(migrations);
    return migrations;
  }

  /**
   * Ensures the schema_migrations tracking table exists and has a checksum column. Databases
   * created before checksums were tracked gain the column here.
   */
  async ensureMigrationsTable(): Promise<void> {
    await this.client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INT PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.client.query(
      'ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum VARCHAR(64);',
    );
  }

  /**
   * Retrieves versions of already applied migrations.
   */
  async getAppliedVersions(): Promise<Set<number>> {
    const applied = await this.getAppliedMigrations();
    return new Set(applied.map((r) => r.version));
  }

  async getAppliedMigrations(): Promise<AppliedMigration[]> {
    await this.ensureMigrationsTable();
    const res = await this.client.query<{
      version: number;
      name: string;
      checksum: string | null;
    }>('SELECT version, name, checksum FROM schema_migrations ORDER BY version ASC;');
    return res.rows.map((r) => ({
      version: Number(r.version),
      name: r.name,
      checksum: r.checksum ?? null,
    }));
  }

  /**
   * Read-only comparison of the database history with the migration files. Throws a
   * MigrationIntegrityError when an applied migration was edited or is unknown to this build.
   * Returns the versions that are still pending.
   */
  async verify(migrations?: MigrationFile[]): Promise<{ pending: number[] }> {
    const all = [...(migrations ?? this.loadMigrationFiles())].sort(
      (a, b) => a.version - b.version,
    );
    const applied = await this.getAppliedMigrations();
    checkAppliedAgainstFiles(applied, all);
    const appliedSet = new Set(applied.map((a) => a.version));
    return { pending: all.filter((m) => !appliedSet.has(m.version)).map((m) => m.version) };
  }

  /**
   * Executes all pending migrations in ascending version order, each in its own transaction.
   * Safe to run multiple times. Refuses to run when an applied migration's checksum differs
   * from its file, when the database records a version this build does not know, or when a
   * pending migration would be applied below an already applied version.
   */
  async runMigrations(migrations?: MigrationFile[]): Promise<MigrationResult> {
    const allMigrations = [...(migrations ?? this.loadMigrationFiles())].sort(
      (a, b) => a.version - b.version,
    );

    const xactLockSupported = await this.detectTransactionLockSupport();

    const appliedBefore = await this.getAppliedMigrations();
    checkAppliedAgainstFiles(appliedBefore, allMigrations, { allowPartialFileSet: !!migrations });

    const applied: string[] = [];
    const alreadyApplied: string[] = [];
    const adoptedChecksums: string[] = [];
    const appliedByVersion = new Map(appliedBefore.map((a) => [a.version, a]));
    const highestApplied = appliedBefore.reduce((max, a) => Math.max(max, a.version), 0);

    for (const mig of allMigrations) {
      const checksum = computeMigrationChecksum(mig.sql);
      const label = `${mig.version}_${mig.name}`;
      const existing = appliedByVersion.get(mig.version);

      if (existing) {
        if (existing.checksum === null) {
          // Recorded before checksums were tracked: adopt the current file's checksum once.
          await this.client.query(
            'UPDATE schema_migrations SET checksum = $2 WHERE version = $1 AND checksum IS NULL;',
            [mig.version, checksum],
          );
          adoptedChecksums.push(label);
        }
        alreadyApplied.push(label);
        continue;
      }

      if (mig.version < highestApplied) {
        throw new MigrationIntegrityError(
          'OUT_OF_ORDER',
          mig.version,
          `Migration ${label} is pending but a later version (${highestApplied}) is already applied.`,
        );
      }

      let didApply = false;
      await this.client.transaction(async (session) => {
        // Transaction-scoped lock: released at COMMIT or ROLLBACK on the same connection, so it
        // is also safe behind a transaction-mode pooler.
        if (xactLockSupported) {
          await session.query('SELECT pg_advisory_xact_lock($1);', [MIGRATION_LOCK_KEY]);
        }
        const innerCheck = await session.query<{ version: number; checksum: string | null }>(
          'SELECT version, checksum FROM schema_migrations WHERE version = $1;',
          [mig.version],
        );
        if (innerCheck.rows.length > 0) {
          const recorded = innerCheck.rows[0]!.checksum;
          if (recorded !== null && recorded !== checksum) {
            throw new MigrationIntegrityError(
              'CHECKSUM_MISMATCH',
              mig.version,
              `Migration ${label} was applied concurrently with a different checksum.`,
            );
          }
          return;
        }

        await session.query(mig.sql);
        await session.query(
          'INSERT INTO schema_migrations (version, name, applied_at, checksum) VALUES ($1, $2, NOW(), $3);',
          [mig.version, mig.name, checksum],
        );
        didApply = true;
      });

      if (didApply) applied.push(label);
      else alreadyApplied.push(label);
    }

    return { applied, alreadyApplied, adoptedChecksums };
  }

  /** pg-mem does not implement advisory locks. Real PostgreSQL does. */
  private async detectTransactionLockSupport(): Promise<boolean> {
    try {
      await this.client.query('SELECT pg_advisory_xact_lock($1);', [MIGRATION_LOCK_KEY]);
      return true;
    } catch {
      return false;
    }
  }
}

function assertContiguousVersions(migrations: MigrationFile[]): void {
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  for (let i = 0; i < sorted.length; i++) {
    const mig = sorted[i]!;
    if (i > 0 && sorted[i - 1]!.version === mig.version) {
      throw new MigrationIntegrityError(
        'DUPLICATE_VERSION',
        mig.version,
        `Duplicate migration version ${mig.version}.`,
      );
    }
    if (mig.version !== i + 1) {
      throw new MigrationIntegrityError(
        'VERSION_GAP',
        mig.version,
        `Migration versions must be contiguous from 1. Expected ${i + 1}, found ${mig.version}.`,
      );
    }
  }
}

function checkAppliedAgainstFiles(
  applied: AppliedMigration[],
  files: MigrationFile[],
  options: { allowPartialFileSet?: boolean } = {},
): void {
  const byVersion = new Map(files.map((f) => [f.version, f]));
  for (const record of applied) {
    const file = byVersion.get(record.version);
    if (!file) {
      if (options.allowPartialFileSet) continue;
      throw new MigrationIntegrityError(
        'UNKNOWN_APPLIED_VERSION',
        record.version,
        `The database records migration ${record.version} (${record.name}), which this build does not contain.`,
      );
    }
    if (record.checksum !== null && record.checksum !== computeMigrationChecksum(file.sql)) {
      throw new MigrationIntegrityError(
        'CHECKSUM_MISMATCH',
        record.version,
        `Applied migration ${record.version}_${record.name} differs from its file. Applied migrations are immutable; add a new migration instead.`,
      );
    }
  }
}
