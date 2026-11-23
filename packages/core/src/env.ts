import { z } from 'zod';

export const CoreEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
});

export type CoreEnv = z.infer<typeof CoreEnvSchema>;

export function validateCoreEnv(env: Record<string, string | undefined>): CoreEnv {
  const result = CoreEnvSchema.safeParse(env);
  if (!result.success) {
    throw new Error(
      `Invalid environment configuration: ${JSON.stringify(result.error.format(), null, 2)}`,
    );
  }
  return result.data;
}
