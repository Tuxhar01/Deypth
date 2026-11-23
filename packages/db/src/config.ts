import { z } from 'zod';

export const DatabaseConfigSchema = z.object({
  url: z.string().url().startsWith('postgresql://'),
  maxConnections: z.number().int().positive().default(10),
  ssl: z.boolean().default(false),
});

export type DatabaseConfig = z.infer<typeof DatabaseConfigSchema>;

export interface IDatabaseClient {
  isConnected(): Promise<boolean>;
  disconnect(): Promise<void>;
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
