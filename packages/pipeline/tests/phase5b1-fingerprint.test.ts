import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CircuitBreaker,
  MockLLMProvider,
  PROMPT_VERSIONS,
  ProviderBudgetCoordinator,
  ProviderQuotaLimiter,
  ProviderRouter,
  QualificationRegistry,
  behaviorFingerprint,
  createEndpoint,
  describeSchema,
  type ContractParts,
} from '@ghostwriter/providers';
import {
  computeBehaviorContracts,
  expectedContractKeys,
  fingerprintCaptures,
  captureCanaryCalls,
} from '../src/behavior-contract';
import { LLM_TASKS } from '../src/llm-task-config';

const base = (over: Partial<ContractParts> = {}): ContractParts => ({
  task: 'COMPARISON',
  promptVersion: 'comparison/v1',
  prompts: [
    'Compare the claim with the excerpt. Claim: "X". Source id 11111111-1111-4111-8111-111111111111',
  ],
  schemaDescriptions: ['{ "stance": "SUPPORTS" }'],
  outputSchema: z.object({ stance: z.enum(['SUPPORTS', 'CONTRADICTS']) }).passthrough(),
  temperature: 0,
  passage: { mode: 'FULL_EXCERPT', maxChars: 6000, selectorDigest: 'd'.repeat(64) },
  ...over,
});

describe('Phase 5B.1 behavior fingerprints', () => {
  it('is deterministic and ignores ids, timestamps and hashes', () => {
    const a = behaviorFingerprint(base());
    const b = behaviorFingerprint(
      base({
        prompts: [
          'Compare the claim with the excerpt. Claim: "X". Source id 22222222-2222-4222-8222-222222222222',
        ],
      }),
    );
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);
  });

  it('changes when prompt content changes', () => {
    const a = behaviorFingerprint(base());
    expect(behaviorFingerprint(base({ prompts: ['Compare loosely. Claim: "X".'] }))).not.toBe(a);
    expect(behaviorFingerprint(base({ schemaDescriptions: ['{ "stance": "YES" }'] }))).not.toBe(a);
  });

  it('changes when the output schema changes, including enum values and strictness', () => {
    const a = behaviorFingerprint(base());
    const widerEnum = z
      .object({ stance: z.enum(['SUPPORTS', 'CONTRADICTS', 'MAYBE']) })
      .passthrough();
    const strict = z.object({ stance: z.enum(['SUPPORTS', 'CONTRADICTS']) }).strict();
    const extraField = z
      .object({ stance: z.enum(['SUPPORTS', 'CONTRADICTS']), quote: z.string() })
      .passthrough();
    for (const schema of [widerEnum, strict, extraField]) {
      expect(behaviorFingerprint(base({ outputSchema: schema }))).not.toBe(a);
    }
    // The same schema built twice describes identically.
    const again = z.object({ stance: z.enum(['SUPPORTS', 'CONTRADICTS']) }).passthrough();
    expect(JSON.stringify(describeSchema(again))).toBe(
      JSON.stringify(
        describeSchema(z.object({ stance: z.enum(['SUPPORTS', 'CONTRADICTS']) }).passthrough()),
      ),
    );
  });

  it('changes when the passage configuration or selector behavior changes', () => {
    const a = behaviorFingerprint(base());
    expect(
      behaviorFingerprint(
        base({ passage: { mode: 'BOUNDED', maxChars: 6000, selectorDigest: 'd'.repeat(64) } }),
      ),
    ).not.toBe(a);
    expect(
      behaviorFingerprint(
        base({ passage: { mode: 'FULL_EXCERPT', maxChars: 4000, selectorDigest: 'd'.repeat(64) } }),
      ),
    ).not.toBe(a);
    expect(
      behaviorFingerprint(
        base({ passage: { mode: 'FULL_EXCERPT', maxChars: 6000, selectorDigest: 'e'.repeat(64) } }),
      ),
    ).not.toBe(a);
  });

  it('changes with the task, prompt version and temperature', () => {
    const a = behaviorFingerprint(base());
    expect(behaviorFingerprint(base({ promptVersion: 'comparison/v2' }))).not.toBe(a);
    expect(behaviorFingerprint(base({ task: 'FRAMING' }))).not.toBe(a);
    expect(behaviorFingerprint(base({ temperature: 0.7 }))).not.toBe(a);
  });
});

describe('Phase 5B.1 contracts computed from the real stages', () => {
  it('cover every task and prompt version the pipeline uses', async () => {
    const contracts = await computeBehaviorContracts({ mode: 'FULL_EXCERPT' });
    for (const key of expectedContractKeys('FULL_EXCERPT')) {
      expect(contracts.fingerprints.has(key), key).toBe(true);
    }
    expect(contracts.get('COMPARISON', LLM_TASKS.comparison.promptVersion)).toMatch(
      /^[0-9a-f]{64}$/,
    );
  });

  it('are identical between runs', async () => {
    const a = await computeBehaviorContracts({ mode: 'FULL_EXCERPT' });
    const b = await computeBehaviorContracts({ mode: 'FULL_EXCERPT' });
    expect([...a.fingerprints.entries()]).toEqual([...b.fingerprints.entries()]);
  });

  it('change for the comparison task when bounded passage selection is on', async () => {
    const full = await computeBehaviorContracts({ mode: 'FULL_EXCERPT' });
    const bounded = await computeBehaviorContracts({ mode: 'BOUNDED', maxChars: 6000 });
    const version = LLM_TASKS.comparison.promptVersion;
    expect(bounded.get('COMPARISON', `${version}+bounded`)).toBeDefined();
    expect(bounded.get('COMPARISON', `${version}+bounded`)).not.toBe(
      full.get('COMPARISON', version),
    );
    // Phase 5B final: tasks that do not consume passages keep their fingerprint across modes. Their
    // prompts are still hashed, so equality here also shows those prompts are identical in both modes.
    for (const [task, version] of [
      ['FRAMING', PROMPT_VERSIONS.FRAMING],
      ['CLAIM_EXTRACTION', PROMPT_VERSIONS.CLAIM_EXTRACTION],
      ['CLAIM_EXTRACTION', PROMPT_VERSIONS.CLAIM_RELATIONSHIPS],
      ['QUERY_GENERATION', PROMPT_VERSIONS.QUERY_GENERATION],
      ['QUERY_GENERATION', PROMPT_VERSIONS.CONTEXTUAL_QUERY_GENERATION],
    ] as const) {
      expect(bounded.get(task, version), `${task} ${version}`).toBe(full.get(task, version));
    }
  });

  it('Phase 5B final: a non-comparison prompt that differed between modes would still change its fingerprint', () => {
    const calls = (prompt: string) => [
      { prompt, schemaDescription: '{}', task: 'FRAMING', promptVersion: PROMPT_VERSIONS.FRAMING },
    ];
    const a = fingerprintCaptures(calls('framing prompt A'), {
      mode: 'FULL_EXCERPT',
      maxChars: 6000,
    });
    const b = fingerprintCaptures(calls('framing prompt B'), { mode: 'BOUNDED', maxChars: 6000 });
    const key = `FRAMING|${PROMPT_VERSIONS.FRAMING}`;
    expect(a.get(key)).not.toBe(b.get(key));
    const c = fingerprintCaptures(calls('framing prompt A'), { mode: 'BOUNDED', maxChars: 3000 });
    expect(a.get(key)).toBe(c.get(key));
  });

  it('change when the passage size changes', async () => {
    const a = await computeBehaviorContracts({ mode: 'BOUNDED', maxChars: 6000 });
    const b = await computeBehaviorContracts({ mode: 'BOUNDED', maxChars: 3000 });
    const key = `${LLM_TASKS.comparison.promptVersion}+bounded`;
    expect(a.get('COMPARISON', key)).not.toBe(b.get('COMPARISON', key));
  });

  it('change when what a stage sends changes', async () => {
    const calls = await captureCanaryCalls({ mode: 'FULL_EXCERPT', maxChars: 6000 });
    const before = fingerprintCaptures(calls, { mode: 'FULL_EXCERPT', maxChars: 6000 });
    const edited = calls.map((c) =>
      c.task === 'FRAMING' ? { ...c, prompt: `${c.prompt}\nAlways answer ACCURATELY_FRAMED.` } : c,
    );
    const after = fingerprintCaptures(edited, { mode: 'FULL_EXCERPT', maxChars: 6000 });
    const key = `FRAMING|${PROMPT_VERSIONS.FRAMING}`;
    expect(after.get(key)).not.toBe(before.get(key));
    // Other tasks are untouched.
    const other = `COMPARISON|${LLM_TASKS.comparison.promptVersion}`;
    expect(after.get(other)).toBe(before.get(other));
  });
});

describe('Phase 5B.1 qualification invalidation', () => {
  const FP_A = 'a'.repeat(64);
  const FP_B = 'b'.repeat(64);
  const PV = PROMPT_VERSIONS.COMPARISON;

  function registryWith(fp: string | undefined) {
    const registry = QualificationRegistry.withIncumbentBaseline('m1');
    registry.add({
      providerId: 'groq',
      modelId: 'g1',
      task: 'COMPARISON',
      promptVersion: PV,
      status: 'QUALIFIED',
      datasetVersion: 'd',
      evaluatedOn: '2026-12-06',
      stagesPassed: 3,
      ...(fp ? { behaviorFingerprint: fp } : {}),
    });
    return registry;
  }

  it('a QUALIFIED record without a fingerprint cannot be created', () => {
    expect(() => registryWith(undefined)).toThrow(/behaviorFingerprint/);
  });

  it('is valid only while the current fingerprint matches', () => {
    const registry = registryWith(FP_A);
    expect(registry.isQualified('groq', 'g1', 'COMPARISON', PV, FP_A)).toBe(true);
    expect(registry.isQualified('groq', 'g1', 'COMPARISON', PV, FP_B)).toBe(false);
    expect(registry.isQualified('groq', 'g1', 'COMPARISON', PV, undefined)).toBe(false);
    expect(registry.isQualified('groq', 'g1', 'COMPARISON', PV)).toBe(false);
  });

  it('lists stale records for reporting', () => {
    const registry = registryWith(FP_A);
    expect(registry.findStale(() => FP_A)).toHaveLength(0);
    expect(registry.findStale(() => FP_B)).toHaveLength(1);
    expect(registry.findStale(() => undefined)).toHaveLength(1);
  });

  it('the incumbent baseline carries no fingerprint and stays valid', () => {
    const registry = registryWith(FP_A);
    expect(registry.isQualified('gemini', 'm1', 'COMPARISON', PV, FP_B)).toBe(true);
    expect(registry.findStale(() => FP_B).every((r) => r.status === 'QUALIFIED')).toBe(true);
  });

  it('a router stops using a model when its contract changes, and uses it again when it matches', async () => {
    const adapter = new MockLLMProvider({ structuredHandler: () => ({ ok: true }) });
    const endpoint = createEndpoint({
      providerId: 'groq',
      modelId: 'g1',
      adapter,
      tasks: ['COMPARISON'],
      limiter: new ProviderQuotaLimiter({ minIntervalMs: 0 }),
      breaker: new CircuitBreaker(),
      isConfigured: () => true,
    });
    let current: string | undefined = FP_A;
    const router = new ProviderRouter({
      coordinator: new ProviderBudgetCoordinator({ minIntervalMs: 0 }),
      endpoints: [endpoint],
      registry: registryWith(FP_A),
      contractFingerprint: () => current,
    });
    router.setPriority('COMPARISON');
    const cfg = { task: 'COMPARISON' as const, promptVersion: PV };

    await expect(router.generateStructured('p', 's', cfg)).resolves.toEqual({ ok: true });
    current = FP_B; // the prompt, schema or passage configuration changed
    await expect(router.generateStructured('p', 's', cfg)).rejects.toThrow(/qualified/i);
    current = undefined; // contract not computed yet: fail closed
    await expect(router.generateStructured('p', 's', cfg)).rejects.toThrow(/qualified/i);
    current = FP_A;
    await expect(router.generateStructured('p', 's', cfg)).resolves.toEqual({ ok: true });
    expect(adapter.recordedCalls).toHaveLength(2);
  });
});
