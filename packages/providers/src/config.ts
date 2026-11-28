import { z } from 'zod';

export const ProductionBudgetConfigSchema = z
  .object({
    maxTotalBudget: z.number().int().min(1).max(100).default(19),
    protectedComparisonBudget: z.number().int().min(1).max(50).default(8),
    reservedForFraming: z.number().int().min(0).max(10).default(3),
    maxRequestsPerWindow: z.number().int().min(1).max(120).default(12),
    rollingWindowMs: z.number().int().min(100).default(60000),
    maxConcurrency: z.number().int().min(1).max(10).default(2),
    maxRetries: z.number().int().min(0).max(5).default(3),
    baseDelayMs: z.number().int().min(0).default(1000),
    maxDelayMs: z.number().int().min(0).default(30000),
    minIntervalMs: z.number().int().min(0).default(250),
    investigationTimeoutMs: z.number().int().min(1).default(110000),
    serviceDeadlineMs: z.number().int().min(1).default(115000),
    maxComparisonsPerClaim: z.number().int().min(1).max(20).default(4),
  })
  .refine((cfg) => cfg.protectedComparisonBudget + cfg.reservedForFraming <= cfg.maxTotalBudget, {
    message: 'protectedComparisonBudget + reservedForFraming must not exceed maxTotalBudget',
    path: ['protectedComparisonBudget'],
  })
  .refine((cfg) => cfg.investigationTimeoutMs < cfg.serviceDeadlineMs, {
    message: 'investigationTimeoutMs must be strictly less than serviceDeadlineMs',
    path: ['investigationTimeoutMs'],
  });

export type ProductionBudgetConfig = z.infer<typeof ProductionBudgetConfigSchema>;

export const DEFAULT_PRODUCTION_BUDGET_CONFIG: ProductionBudgetConfig = {
  maxConcurrency: 2,
  minIntervalMs: 250,
  maxRetries: 3,
  baseDelayMs: 1000,
  maxDelayMs: 30000,
  maxTotalBudget: 19,
  protectedComparisonBudget: 8,
  reservedForFraming: 3,
  maxRequestsPerWindow: 12,
  rollingWindowMs: 60000,
  investigationTimeoutMs: 110000,
  serviceDeadlineMs: 115000,
  maxComparisonsPerClaim: 4,
};

function parseOptionalInt(val: string | undefined): number | undefined {
  if (val === undefined || val.trim() === '') return undefined;
  const num = Number(val);
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid integer configuration value: "${val}"`);
  }
  return num;
}

/**
 * Loads, normalizes, and validates provider budget configuration from environment variables.
 * Enforces architectural invariants:
 * 1. protectedComparisonBudget + reservedForFraming <= maxTotalBudget
 * 2. investigationTimeoutMs < serviceDeadlineMs
 */
export function loadValidatedBudgetConfig(
  env: Record<string, string | undefined> = process.env,
): ProductionBudgetConfig {
  const raw: Record<string, unknown> = {};

  const mapping: Record<keyof ProductionBudgetConfig, string> = {
    maxTotalBudget: 'MAX_TOTAL_BUDGET',
    protectedComparisonBudget: 'PROTECTED_COMPARISON_BUDGET',
    reservedForFraming: 'RESERVED_FOR_FRAMING',
    maxRequestsPerWindow: 'MAX_RPM',
    rollingWindowMs: 'ROLLING_WINDOW_MS',
    maxConcurrency: 'MAX_CONCURRENCY',
    maxRetries: 'MAX_RETRIES',
    baseDelayMs: 'BASE_DELAY_MS',
    maxDelayMs: 'MAX_DELAY_MS',
    minIntervalMs: 'MIN_INTERVAL_MS',
    investigationTimeoutMs: 'INVESTIGATION_TIMEOUT_MS',
    serviceDeadlineMs: 'SERVICE_DEADLINE_MS',
    maxComparisonsPerClaim: 'MAX_COMPARISONS_PER_CLAIM',
  };

  for (const [key, envVar] of Object.entries(mapping) as [keyof ProductionBudgetConfig, string][]) {
    const parsed = parseOptionalInt(env[envVar]);
    if (parsed !== undefined) {
      raw[key] = parsed;
    }
  }

  // Compatibility aliases
  if (raw['maxConcurrency'] === undefined && env['COMPARISON_CONCURRENCY'] !== undefined) {
    const parsed = parseOptionalInt(env['COMPARISON_CONCURRENCY']);
    if (parsed !== undefined) {
      raw['maxConcurrency'] = parsed;
    }
  }

  if (raw['serviceDeadlineMs'] === undefined && env['INVESTIGATION_DEADLINE_MS'] !== undefined) {
    const parsed = parseOptionalInt(env['INVESTIGATION_DEADLINE_MS']);
    if (parsed !== undefined) {
      raw['serviceDeadlineMs'] = parsed;
    }
  }

  // Auto-align deadlines if one is explicitly configured and the other is default
  if (raw['serviceDeadlineMs'] !== undefined && raw['investigationTimeoutMs'] === undefined) {
    const sDeadline = raw['serviceDeadlineMs'] as number;
    if (sDeadline <= 5000) {
      raw['investigationTimeoutMs'] = Math.max(1, Math.floor(sDeadline * 0.9));
    } else {
      raw['investigationTimeoutMs'] = sDeadline - 5000;
    }
  } else if (
    raw['investigationTimeoutMs'] !== undefined &&
    raw['serviceDeadlineMs'] === undefined
  ) {
    const iTimeout = raw['investigationTimeoutMs'] as number;
    raw['serviceDeadlineMs'] = iTimeout + 5000;
  }

  // Auto-align protected budgets if total budget is explicitly scaled down
  if (raw['maxTotalBudget'] !== undefined && raw['protectedComparisonBudget'] === undefined) {
    const maxB = raw['maxTotalBudget'] as number;
    const reservedF = (raw['reservedForFraming'] as number) ?? 3;
    if (maxB < 8 + reservedF) {
      raw['protectedComparisonBudget'] = Math.max(1, maxB - reservedF);
    }
  }

  const result = ProductionBudgetConfigSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid provider budget configuration: ${issues}`);
  }
  return result.data;
}
