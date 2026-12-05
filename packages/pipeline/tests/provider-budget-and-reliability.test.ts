import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { AtomicClaim, EvidenceSource } from '@ghostwriter/core';
import { InvestigationReportSchema, StatementFramingAssessmentSchema } from '@ghostwriter/core';
import {
  BudgetExhaustedError,
  BudgetReservedError,
  DEFAULT_PRODUCTION_BUDGET_CONFIG,
  GeminiLLMProvider,
  GeminiRateLimitError,
  InvestigationTimeoutError,
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
  ProviderBudgetCoordinator,
} from '@ghostwriter/providers';
import { ClaimSourceComparisonStage, InvestigationPipeline } from '../src';

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

describe('Phase 2F.2: Provider Budget and Reliability Regression Suite', () => {
  // Scenario 1: No nested retry amplification (1 coordinator dispatch = 1 inner HTTP attempt)
  it('1. No nested retry amplification: inner provider retries are disabled when wrapped', async () => {
    let physicalFetchAttempts = 0;
    const mockFetch = async () => {
      physicalFetchAttempts++;
      return new Response(JSON.stringify({ error: { message: 'Resource exhausted' } }), {
        status: 429,
        headers: { 'retry-after': '1' },
      });
    };

    const geminiProvider = new GeminiLLMProvider({
      apiKey: 'test-key',
      fetchFn: mockFetch as unknown as typeof fetch,
      maxRetries: 2, // Default standalone retries
      sleepFn: () => Promise.resolve(),
    });

    const coordinator = new ProviderBudgetCoordinator({
      maxRetries: 1, // Coordinator allows 1 retry = 2 attempts total
      sleepFn: () => Promise.resolve(),
    });

    const coordinated = coordinator.wrapProvider(geminiProvider);

    // Standalone would have done 3 attempts. Wrapped coordinator must ensure single retry ownership!
    await expect(coordinated.generateText('test prompt')).rejects.toThrow(GeminiRateLimitError);

    // Initial attempt (1) + 1 coordinator retry = exactly 2 physical fetches
    expect(physicalFetchAttempts).toBe(2);
    expect(coordinator.getTelemetry().physicalAttempts).toBe(2);
    expect(coordinator.getTelemetry().retryAttempts).toBe(1);
    expect(coordinator.getTelemetry().logicalOperations).toBe(1);
  });

  // Scenario 2: Every physical retry consumes budget
  it('2. Every physical retry consumes budget against maxTotalBudget', async () => {
    let attempts = 0;
    const coordinator = new ProviderBudgetCoordinator({
      maxTotalBudget: 2,
      reservedForFraming: 0,
      maxRetries: 3,
      sleepFn: () => Promise.resolve(),
    });

    // Operation 1 fails once with 429, then succeeds on retry -> consumes 2 physical attempts
    const res1 = await coordinator.execute(async () => {
      attempts++;
      if (attempts === 1) {
        throw new GeminiRateLimitError('Rate limited', 10);
      }
      return 'op1-ok';
    });

    expect(res1).toBe('op1-ok');
    expect(coordinator.getTelemetry().physicalAttempts).toBe(2);
    expect(coordinator.getTelemetry().successfulOperations).toBe(1);
    expect(coordinator.getTelemetry().retryAttempts).toBe(1);

    // Operation 2 should be rejected because total budget of 2 physical attempts is exhausted!
    await expect(coordinator.execute(async () => 'op2')).rejects.toThrow(BudgetExhaustedError);
  });

  // Scenario 3: Rolling-window limit under concurrent requests
  it('3. Rolling-window limiter pauses dispatches when RPM limit is reached', async () => {
    const sleepCalls: number[] = [];
    const coordinator = new ProviderBudgetCoordinator({
      maxConcurrency: 4,
      minIntervalMs: 0,
      maxRequestsPerWindow: 2,
      rollingWindowMs: 1000,
      sleepFn: (ms) => {
        sleepCalls.push(ms);
        return Promise.resolve();
      },
    });

    // Run 2 requests immediately
    await coordinator.execute(async () => 'r1');
    await coordinator.execute(async () => 'r2');

    expect(coordinator.getTelemetry().physicalAttempts).toBe(2);
    expect(sleepCalls).toHaveLength(0);

    // 3rd request arrives while window is full -> must wait for rolling window
    await coordinator.execute(async () => 'r3');

    expect(coordinator.getTelemetry().physicalAttempts).toBe(3);
    expect(sleepCalls.length).toBeGreaterThanOrEqual(1);
    expect(coordinator.getTelemetry().rateLimitWaitMs).toBeGreaterThan(0);
  });

  // Scenario 4: No dispatch after deadline
  it('4. Rejects request without dispatch when deadline is already passed', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      deadlineMs: Date.now() - 100,
    });

    let executed = false;
    await expect(
      coordinator.execute(async () => {
        executed = true;
        return 'done';
      }),
    ).rejects.toThrow(InvestigationTimeoutError);

    expect(executed).toBe(false);
    expect(coordinator.getTelemetry().blockedRequests).toBe(1);
  });

  // Scenario 5: Cancellation while waiting for a concurrency slot
  it('5. Cancels cleanly and unblocks queue when aborted while waiting for a slot', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      maxConcurrency: 1,
    });

    const controller = new AbortController();
    let slot1Release: () => void;
    const slot1Promise = new Promise<void>((r) => {
      slot1Release = r;
    });

    // Request 1 occupies the only slot
    const p1 = coordinator.execute(async () => {
      await slot1Promise;
      return 'r1-done';
    });

    // Request 2 waits in queue
    const p2 = coordinator.execute(async () => 'r2-should-not-run', 'NORMAL', {
      signal: controller.signal,
    });

    // Abort Request 2 while waiting in queue
    controller.abort();

    await expect(p2).rejects.toThrow(/cancelled|aborted/i);
    expect(coordinator.getTelemetry().cancelledOperations).toBe(1);

    // Release Request 1
    slot1Release!();
    const r1 = await p1;
    expect(r1).toBe('r1-done');

    // Request 3 can now acquire the released slot cleanly without deadlocks
    const r3 = await coordinator.execute(async () => 'r3-done');
    expect(r3).toBe('r3-done');
  });

  // Scenario 6: Cancellation during retry sleep
  it('6. Cancels cleanly when abort signal fires during retry backoff sleep', async () => {
    const controller = new AbortController();
    let attempts = 0;

    const coordinator = new ProviderBudgetCoordinator({
      maxRetries: 3,
      baseDelayMs: 5000,
    });

    const taskPromise = coordinator.execute(
      async () => {
        attempts++;
        throw new GeminiRateLimitError('Rate limited', 5000);
      },
      'NORMAL',
      { signal: controller.signal },
    );

    // Give it a brief instant to enter backoff sleep, then abort
    await new Promise((r) => setTimeout(r, 20));
    controller.abort();

    await expect(taskPromise).rejects.toThrow(/cancelled|aborted/i);
    expect(attempts).toBe(1);
    expect(coordinator.getTelemetry().cancelledOperations).toBe(1);
  });

  // Scenario 7: Cancellation of active HTTP fetch
  it('7. Propagates external AbortSignal to in-flight HTTP fetch', async () => {
    const controller = new AbortController();
    let fetchSignalAborted = false;

    const mockFetch = async (_url: string, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        fetchSignalAborted = true;
      });
      // Simulate slow in-flight network response
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('AbortError');
          err.name = 'AbortError';
          reject(err);
        });
      });
    };

    const provider = new GeminiLLMProvider({
      apiKey: 'test-key',
      fetchFn: mockFetch as unknown as typeof fetch,
      disableRetries: true,
    });

    const callPromise = provider.generateText('hello', { signal: controller.signal });

    // Abort while fetch is waiting
    setTimeout(() => controller.abort(), 20);

    await expect(callPromise).rejects.toThrow(/cancelled|aborted/i);
    expect(fetchSignalAborted).toBe(true);
  });

  // Scenario 8: Retry hint exceeding remaining deadline
  it('8. Throws InvestigationTimeoutError immediately when retry hint exceeds remaining deadline', async () => {
    const sleepCalls: number[] = [];
    const coordinator = new ProviderBudgetCoordinator({
      deadlineMs: Date.now() + 50,
      maxRetries: 2,
      sleepFn: (ms) => {
        sleepCalls.push(ms);
        return Promise.resolve();
      },
    });

    await expect(
      coordinator.execute(async () => {
        throw new GeminiRateLimitError('429 rate limit', 200);
      }),
    ).rejects.toThrow(InvestigationTimeoutError);

    expect(sleepCalls).toHaveLength(0);
    expect(coordinator.getTelemetry().failedOperations).toBe(1);
  });

  // Scenario 9: Critical requests cannot exceed total budget
  it('9. Critical framing requests are capped at absolute total budget', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      maxTotalBudget: 2,
      reservedForFraming: 1,
      sleepFn: () => Promise.resolve(),
    });

    const mockInner = new MockLLMProvider({
      textHandler: () => 'ok',
    });
    const coordinated = coordinator.wrapProvider(mockInner);

    // Call 1: NORMAL -> uses 1 attempt (1 remaining, which is reserved for framing)
    await coordinated.generateText('normal 1');
    expect(coordinator.getTelemetry().physicalAttempts).toBe(1);

    // Call 2: NORMAL -> rejected because remaining <= reservedForFraming (1)
    expect(coordinator.canAffordNonCritical()).toBe(false);
    await expect(coordinated.generateText('normal 2')).rejects.toThrow(BudgetReservedError);

    // Call 3: CRITICAL -> allowed because 1 reserved slot remains
    coordinated.setPriority('CRITICAL');
    const framingRes = await coordinated.generateText('critical framing');
    expect(framingRes).toBe('ok');
    expect(coordinator.getTelemetry().physicalAttempts).toBe(2);

    // Call 4: CRITICAL -> rejected because absolute total budget (2) is reached!
    await expect(coordinated.generateText('excess critical')).rejects.toThrow(BudgetExhaustedError);
  });

  // Scenario 10: Framing reservation active in CLI and web configuration
  it('10. DEFAULT_PRODUCTION_BUDGET_CONFIG defines active quotas and reservation', () => {
    expect(DEFAULT_PRODUCTION_BUDGET_CONFIG.maxTotalBudget).toBe(19);
    expect(DEFAULT_PRODUCTION_BUDGET_CONFIG.protectedComparisonBudget).toBe(8);
    expect(DEFAULT_PRODUCTION_BUDGET_CONFIG.reservedForFraming).toBe(3);
    expect(DEFAULT_PRODUCTION_BUDGET_CONFIG.maxRequestsPerWindow).toBe(12);
    expect(DEFAULT_PRODUCTION_BUDGET_CONFIG.rollingWindowMs).toBe(60000);
    expect(DEFAULT_PRODUCTION_BUDGET_CONFIG.maxConcurrency).toBe(2);

    const pipeline = new InvestigationPipeline({
      comparisonConcurrency: 2,
      requestPacingMs: 100,
    });
    expect(pipeline).toBeDefined();
  });

  // Scenario 11: Neutral numerical counterevidence is not skipped by lexical heuristics
  it('11. Neutral numerical counterevidence without adversarial keywords is NOT skipped', async () => {
    const claim: AtomicClaim = {
      id: crypto.randomUUID(),
      claimText: 'The Titanic was equipped with 20 lifeboats.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
    };

    const s1Text = 'Royal Maritime Records: The Titanic was equipped with 20 lifeboats in total.';
    const s2Text = 'Shipyard manifest: The Titanic was equipped with 20 lifeboats.';
    const s3Text =
      'Board of Trade safety regulations of 1894 stipulated a baseline scale of 16 boats for vessels over 10,000 tons.';

    const s1: EvidenceSource = {
      id: 'src-1',
      url: 'https://rmg.co.uk/records',
      title: 'RMG Official',
      trustTier: 'PRIMARY_OFFICIAL',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: sha256(s1Text),
    };
    const s2: EvidenceSource = {
      id: 'src-2',
      url: 'https://archives.gov.uk/manifest',
      title: 'UK Archives',
      trustTier: 'PRIMARY_OFFICIAL',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: sha256(s2Text),
    };
    const s3: EvidenceSource = {
      id: 'src-3',
      url: 'https://legislation.gov.uk/regulations-1894',
      title: 'Board of Trade Regulations',
      trustTier: 'PRIMARY_OFFICIAL',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: sha256(s3Text),
    };

    const snapshots = new Map<string, string>([
      ['src-1', s1Text],
      ['src-2', s2Text],
      ['src-3', s3Text],
    ]);

    const evaluatedSourceIds: string[] = [];

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt) => {
        if (prompt.includes('rmg.co.uk')) {
          evaluatedSourceIds.push('src-1');
          return {
            proposedQuote: 'The Titanic was equipped with 20 lifeboats in total.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            quantityScope: 'EXACT_SAME_METRIC_AND_SCOPE',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            hasMaterialOmission: false,
            divergenceNotes: 'Verified support.',
          };
        }
        if (prompt.includes('archives.gov.uk')) {
          evaluatedSourceIds.push('src-2');
          return {
            proposedQuote: 'The Titanic was equipped with 20 lifeboats.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            quantityScope: 'EXACT_SAME_METRIC_AND_SCOPE',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            hasMaterialOmission: false,
            divergenceNotes: 'Verified manifest.',
          };
        }
        if (prompt.includes('legislation.gov.uk')) {
          evaluatedSourceIds.push('src-3');
          return {
            proposedQuote: 'baseline scale of 16 boats for vessels over 10,000 tons.',
            stance: 'INSUFFICIENT',
            relevance: 'DIRECTLY_RELEVANT',
            quantityScope: 'TOTAL_VS_SUBSET',
            predicateRelation: 'COMPATIBLE_NON_ENTAILING',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'NEUTRAL_OR_INSUFFICIENT',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            divergenceNotes: 'Regulations specified baseline of 16 boats.',
          };
        }
        return {};
      },
    });

    const stage = new ClaimSourceComparisonStage(mockLLM, snapshots, {
      concurrency: 1,
      maxComparisonsPerClaim: 5,
    });

    await stage.executeStage({
      claims: [claim],
      sources: [s1, s2, s3],
    });

    expect(evaluatedSourceIds).toEqual(expect.arrayContaining(['src-1', 'src-2', 'src-3']));
    expect(evaluatedSourceIds).toHaveLength(3);
    expect(stage.metrics.earlyStoppingCount).toBe(0);
    expect(stage.diagnostics.some((d) => d.matchResult === 'SATISFIED_EARLY_STOP')).toBe(false);
  });

  // Scenario 12: High-quality contradictory sources remain eligible
  it('12. High-quality contradictory sources remain eligible regardless of prior supporting sources', async () => {
    const claim: AtomicClaim = {
      id: crypto.randomUUID(),
      claimText: 'The Eiffel Tower was moved to Tokyo in 1985.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
    };

    const s1Text = 'Travel blog: Some claim the Eiffel Tower was moved to Tokyo in 1985.';
    const s2Text = 'Encyclopedia: The Eiffel Tower has remained permanently in Paris since 1889.';

    const s1: EvidenceSource = {
      id: 'src-1',
      url: 'https://blog.com/eiffel',
      title: 'Blog',
      trustTier: 'SECONDARY_REPORTING',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: sha256(s1Text),
    };
    const s2: EvidenceSource = {
      id: 'src-2',
      url: 'https://britannica.com/eiffel',
      title: 'Britannica',
      trustTier: 'PRIMARY_OFFICIAL',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: sha256(s2Text),
    };

    const evaluated: string[] = [];
    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt) => {
        if (prompt.includes('blog.com')) {
          evaluated.push('src-1');
          return { stance: 'INSUFFICIENT', divergenceNotes: 'Blog rumor' };
        }
        if (prompt.includes('britannica.com')) {
          evaluated.push('src-2');
          return {
            proposedQuote: 'The Eiffel Tower has remained permanently in Paris since 1889.',
            stance: 'CONTRADICTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'MUTUALLY_EXCLUSIVE',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            quantityScope: 'EXACT_SAME_METRIC_AND_SCOPE',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            hasMaterialOmission: false,
            divergenceNotes: 'Refutes move to Tokyo.',
          };
        }
        return {};
      },
    });

    const stage = new ClaimSourceComparisonStage(
      mockLLM,
      new Map([
        ['src-1', s1Text],
        ['src-2', s2Text],
      ]),
      { concurrency: 1, maxComparisonsPerClaim: 5 },
    );

    await stage.executeStage({ claims: [claim], sources: [s1, s2] });
    expect(evaluated).toContain('src-2');
  });

  // Scenario 13: Missing-denominator evidence remains eligible
  it('13. Missing-denominator and subset-quantity evidence remain eligible for comparison', async () => {
    const claim: AtomicClaim = {
      id: crypto.randomUUID(),
      claimText: 'The Titanic carried 20 lifeboats.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
    };

    const s1Text =
      'Official enquiry: The ship had 16 lifeboats under davits and 4 collapsible boats.';
    const s1: EvidenceSource = {
      id: 'src-davits',
      url: 'https://titanicinquiry.org/davits',
      title: 'Inquiry Records',
      trustTier: 'PRIMARY_OFFICIAL',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: sha256(s1Text),
    };

    let evaluated = false;
    const mockLLM = new MockLLMProvider({
      structuredHandler: () => {
        evaluated = true;
        return {
          proposedQuote: '16 lifeboats under davits and 4 collapsible boats.',
          stance: 'SUPPORTS',
          relevance: 'DIRECTLY_RELEVANT',
          entityAlignment: 'EXACT_MATCH',
          predicateRelation: 'EQUIVALENT',
          temporalAlignment: 'EXACT_OR_CONTAINED',
          quantityScope: 'TOTAL_VS_SUBSET',
          modality: 'FACTUAL_HISTORICAL',
          evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
          contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
          quoteSubstantiatesStance: true,
          hasMaterialOmission: false,
          divergenceNotes: '16 under davits + 4 collapsible = 20 total.',
        };
      },
    });

    const stage = new ClaimSourceComparisonStage(mockLLM, new Map([['src-davits', s1Text]]), {
      concurrency: 1,
      maxComparisonsPerClaim: 5,
    });

    await stage.executeStage({ claims: [claim], sources: [s1] });
    expect(evaluated).toBe(true);
  });

  // Scenario 14: Stage records explicit BUDGET_RESERVED_FOR_FRAMING diagnostics
  it('14. Stage records explicit BUDGET_RESERVED_FOR_FRAMING diagnostics and marks budget exhausted', async () => {
    const coordinator = new ProviderBudgetCoordinator({
      maxTotalBudget: 2,
      reservedForFraming: 1,
      sleepFn: () => Promise.resolve(),
    });

    const claim: AtomicClaim = {
      id: crypto.randomUUID(),
      claimText: 'The Titanic carried 20 lifeboats.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
    };

    const s1Text = 'Source 1 text';
    const s2Text = 'Source 2 text';

    const s1: EvidenceSource = {
      id: 'src-1',
      url: 'https://example.com/1',
      title: 'Source 1',
      trustTier: 'PRIMARY_OFFICIAL',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: sha256(s1Text),
    };
    const s2: EvidenceSource = {
      id: 'src-2',
      url: 'https://example.com/2',
      title: 'Source 2',
      trustTier: 'PRIMARY_OFFICIAL',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: sha256(s2Text),
    };

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        stance: 'INSUFFICIENT',
        divergenceNotes: 'Insufficient',
      }),
    });

    const coordinated = coordinator.wrapProvider(mockLLM);
    const stage = new ClaimSourceComparisonStage(
      coordinated,
      new Map([
        ['src-1', s1Text],
        ['src-2', s2Text],
      ]),
      { concurrency: 1, maxComparisonsPerClaim: 5, budgetCoordinator: coordinator },
    );

    await stage.executeStage({ claims: [claim], sources: [s1, s2] });

    expect(stage.metrics.attemptedComparisons).toBe(1);
    expect(stage.metrics.skippedComparisons).toBe(1);
    expect(stage.metrics.budgetReservedCount).toBe(1);
    expect(stage.metrics.isBudgetExhausted).toBe(true);

    const reservedDiag = stage.diagnostics.find(
      (d) => d.matchResult === 'BUDGET_RESERVED_FOR_FRAMING',
    );
    expect(reservedDiag).toBeDefined();
    expect(reservedDiag?.divergenceNotesSnippet).toContain('preserve provider budget');
  });

  // Scenario 15: Stage records BUDGET_EXCLUDED when per-claim comparisons limit is reached
  it('15. Stage records BUDGET_EXCLUDED diagnostics for candidate sources exceeding maxComparisonsPerClaim', async () => {
    const claim: AtomicClaim = {
      id: crypto.randomUUID(),
      claimText: 'The Titanic carried 20 lifeboats.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
    };

    const s1Text = 'S1';
    const s2Text = 'S2';
    const s3Text = 'S3';

    const s1: EvidenceSource = {
      id: 's1',
      url: 'https://s1.com',
      title: 'S1',
      trustTier: 'PRIMARY_OFFICIAL',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: sha256(s1Text),
    };
    const s2: EvidenceSource = {
      id: 's2',
      url: 'https://s2.com',
      title: 'S2',
      trustTier: 'PRIMARY_OFFICIAL',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: sha256(s2Text),
    };
    const s3: EvidenceSource = {
      id: 's3',
      url: 'https://s3.com',
      title: 'S3',
      trustTier: 'PRIMARY_OFFICIAL',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: sha256(s3Text),
    };

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({ stance: 'INSUFFICIENT', divergenceNotes: 'ok' }),
    });

    // maxComparisonsPerClaim = 2, but 3 eligible sources
    const stage = new ClaimSourceComparisonStage(
      mockLLM,
      new Map([
        ['s1', s1Text],
        ['s2', s2Text],
        ['s3', s3Text],
      ]),
      { concurrency: 1, maxComparisonsPerClaim: 2 },
    );

    await stage.executeStage({ claims: [claim], sources: [s1, s2, s3] });

    expect(stage.metrics.unevaluatedCandidateCount).toBe(1);
    const excludedDiag = stage.diagnostics.find((d) => d.matchResult === 'BUDGET_EXCLUDED');
    expect(excludedDiag).toBeDefined();
    expect(excludedDiag?.divergenceNotesSnippet).toContain('budget limit');
  });

  // Scenario 16: Telemetry reports accurate metrics across physical, logical, and wait times
  it('16. Telemetry reports accurate metrics across logical operations and physical attempts', async () => {
    let attempts = 0;
    const coordinator = new ProviderBudgetCoordinator({
      maxConcurrency: 2,
      minIntervalMs: 0,
      maxRetries: 2,
      sleepFn: () => Promise.resolve(),
    });

    await coordinator.execute(async () => {
      attempts++;
      if (attempts === 1) {
        throw new GeminiRateLimitError('Rate limited', 100);
      }
      return 'done';
    });

    const tel = coordinator.getTelemetry();
    expect(tel.logicalOperations).toBe(1);
    expect(tel.physicalAttempts).toBe(2);
    expect(tel.successfulOperations).toBe(1);
    expect(tel.retryAttempts).toBe(1);
    expect(tel.rateLimitHits).toBe(1);
    expect(tel.backoffWaitMs).toBe(100);
    expect(tel.totalWaitTimeMs).toBe(100);
    expect(tel.cancelledOperations).toBe(0);
  });

  // Scenario 17: Atomic factual verdict invariance during framing failure
  it('17. Preserves atomic factual accuracy verdicts when framing fails with PROVIDER_QUOTA_EXCEEDED', async () => {
    const statement = 'The Titanic was equipped with 20 lifeboats.';
    const sourceText = 'Royal Maritime Archives: The Titanic was equipped with 20 lifeboats.';
    const sourceUrl = 'https://www.rmg.co.uk/titanic';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement, quoteInInput: statement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Titanic 20 lifeboats'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'The Titanic was equipped with 20 lifeboats.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            quantityScope: 'EXACT_SAME_METRIC_AND_SCOPE',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            hasMaterialOmission: false,
            divergenceNotes: 'Verified archival support.',
          };
        }
        if (prompt.includes('epistemological framing analyst')) {
          throw new GeminiRateLimitError('429 Resource Exhausted: API quota exceeded', 429);
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [
          {
            title: 'Royal Maritime Archives',
            url: sourceUrl,
            snippet: 'Official records of Titanic lifeboats.',
          },
        ],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: {
          [sourceUrl]: { body: sourceText, status: 200 },
        },
      }),
    });

    const result = await pipeline.runInvestigation(statement);

    // 1. Atomic factual claims must remain FACTUALLY_ACCURATE!
    expect(result.report.claims.length).toBe(1);
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');

    // 2. Verified evidence citation must remain certified
    expect(result.report.citations.length).toBeGreaterThan(0);
    expect(result.report.citations[0]!.verificationStatus).toBe('EXACT_MATCH_VERIFIED');

    // 3. Statement framing fails closed to PROVIDER_QUOTA_EXCEEDED with zero fabricated spans
    expect(result.statementFraming).toBeDefined();
    expect(result.statementFraming?.evidenceOutcome).toBe('PROVIDER_QUOTA_EXCEEDED');
    expect(result.statementFraming?.framingClassification).toBe('UNDETERMINED');
    expect(result.statementFraming?.isVerified).toBe(false);
    expect(result.statementFraming?.verifiedSpans).toEqual([]);

    // 4. Uncertainty notes and explanation report provider limit without breaking report
    expect(result.statementFraming?.explanation).toContain('provider rate limit or quota');
    // Provider error text is never copied into the report
    expect(result.statementFraming?.explanation).not.toContain('provider error:');
    expect(result.statementFraming?.explanation).not.toContain('Resource Exhausted');

    // 5. Schemas validate cleanly
    expect(StatementFramingAssessmentSchema.safeParse(result.statementFraming).success).toBe(true);
    expect(InvestigationReportSchema.safeParse(result.report).success).toBe(true);
  });
});
