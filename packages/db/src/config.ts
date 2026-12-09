import { z } from 'zod';

export const DatabaseConfigSchema = z.object({
  url: z
    .string()
    .url()
    .refine((u) => u.startsWith('postgresql://') || u.startsWith('postgres://'), {
      message: 'DATABASE_URL must be a postgresql:// or postgres:// URL',
    }),
  maxConnections: z.number().int().positive().default(10),
  ssl: z.boolean().default(false),
});

export type DatabaseConfig = z.infer<typeof DatabaseConfigSchema>;

export function isPostgresUrl(value: string | undefined): value is string {
  return !!value && (value.startsWith('postgresql://') || value.startsWith('postgres://'));
}

export function parseDatabaseConfig(
  env: Record<string, string | undefined>,
): DatabaseConfig | null {
  const dbUrl = env['DATABASE_URL'];
  if (!dbUrl) {
    return null;
  }
  return DatabaseConfigSchema.parse({
    url: dbUrl,
    maxConnections: env['DB_MAX_CONNECTIONS'] ? Number(env['DB_MAX_CONNECTIONS']) : 10,
    ssl: env['DB_SSL'] === 'true',
  });
}

export class DatabaseConfigError extends Error {
  readonly code: 'INVALID_URL' | 'TLS_REQUIRED' | 'TLS_VERIFICATION_DISABLED';
  constructor(code: DatabaseConfigError['code'], message: string) {
    super(message);
    this.name = 'DatabaseConfigError';
    this.code = code;
  }
}

export interface PoolSettings {
  connectionString: string;
  max: number;
  idleTimeoutMillis: number;
  connectionTimeoutMillis: number;
  /** TLS always verifies the server certificate when enabled. */
  ssl: false | { rejectUnauthorized: true; ca?: string };
}

const TLS_URL_PARAMS = ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'uselibpqcompat'];
const VERIFYING_SSLMODES = new Set(['require', 'verify-ca', 'verify-full']);
const MAX_POOL = 20;

/**
 * Builds node-postgres pool settings from the environment.
 *
 * TLS is enabled by `DB_SSL=true` or a verifying `sslmode` in the URL, and always verifies the
 * certificate chain and host name (`rejectUnauthorized: true`). `DB_SSL_CA` may supply a PEM CA
 * bundle. TLS parameters are removed from the URL so they cannot override this policy, and
 * `sslmode=no-verify` is refused. Production requires TLS.
 *
 * Returns null when no database URL is configured (transient mode).
 */
export function resolvePoolSettings(env: Record<string, string | undefined>): PoolSettings | null {
  const raw = env['DATABASE_URL'];
  if (!raw) return null;
  if (!isPostgresUrl(raw)) {
    throw new DatabaseConfigError('INVALID_URL', 'DATABASE_URL is not a PostgreSQL URL.');
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new DatabaseConfigError('INVALID_URL', 'DATABASE_URL could not be parsed.');
  }

  const sslmode = url.searchParams.get('sslmode')?.toLowerCase();
  if (sslmode === 'no-verify') {
    throw new DatabaseConfigError(
      'TLS_VERIFICATION_DISABLED',
      'sslmode=no-verify disables certificate verification and is not allowed.',
    );
  }
  for (const param of TLS_URL_PARAMS) url.searchParams.delete(param);

  const tlsRequested = env['DB_SSL'] === 'true' || (!!sslmode && VERIFYING_SSLMODES.has(sslmode));
  const isProduction = env['NODE_ENV'] === 'production';
  if (isProduction && !tlsRequested) {
    throw new DatabaseConfigError(
      'TLS_REQUIRED',
      'Production database connections require TLS (DB_SSL=true or sslmode=require).',
    );
  }

  const requestedMax = Number(env['DB_MAX_CONNECTIONS']);
  const max =
    Number.isInteger(requestedMax) && requestedMax > 0 ? Math.min(requestedMax, MAX_POOL) : 10;
  const ca = env['DB_SSL_CA']?.trim();

  return {
    connectionString: url.toString(),
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ssl: tlsRequested ? { rejectUnauthorized: true, ...(ca ? { ca } : {}) } : false,
  };
}
