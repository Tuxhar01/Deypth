import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { AtomicClaim, EvidenceSource } from '@ghostwriter/core';
import { InvestigationReportSchema, StatementFramingAssessmentSchema } from '@ghostwriter/core';
import {
  BudgetReservedError,
  GeminiAuthError,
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

describe('Phase 2F: Provider Budget and Framing Reliability Suite', () => {
  // Scenario 1: Shared concurrency limits
  it('1. Peak concurrency never exceeds configured maxConcurrency', async () => {
    let currentConcurrency = 0;
    let maxObservedConcurrency = 0;

    const coordinator = new ProviderBudgetCoordinator({
      maxConcurrency: 2,
      minIntervalMs: 0,
      sleepFn: () => Promise.resolve(),
    });

    const runTask = async (id: number) => {
      return coordinator.execute(async () => {
        currentConcurrency++;
        if (currentConcurrency > maxObservedConcurrency) {
          maxObservedConcurrency = currentConcurrency;
        }
        // Small async delay to simulate in-flight execution
        await new Promise((r) => setTimeout(r, 20));
        currentConcurrency--;
        return id;
      });
    };

    const results = await Promise.all([runTask(1), runTask(2), runTask(3), runTask(4), runTask(5)]);

    expect(results).toEqual([1, 2, 3, 4, 5]);
    expect(maxObservedConcurrency).toBeLessThanOrEqual(2);
    expect(coordinator.getTelemetry().peakConcurrency).toBeLessThanOrEqual(2);
    expect(coordinator.getTelemetry().completedRequests).toBe(5);
  });

  // Scenario 2: Request pacing
  it('2. Enforces minimum request pacing interval between consecutive dispatches', async () => {
    const sleepCalls: number[] = [];
    const coordinator = new ProviderBudgetCoordinator({
      maxConcurrency: 5,
      minIntervalMs: 50,
      sleepFn: (ms) => {
        sleepCalls.push(ms);
        return Promise.resolve();
      },
    });

    // Execute first request
    await coordinator.execute(async () => 'req1');
    // Execute second request immediately
    await coordinator.execute(async () => 'req2');

    // The coordinator should have enforced pacing via sleepFn
    expect(sleepCalls.length).toBeGreaterThanOrEqual(1);
    expect(sleepCalls[0]).toBeGreaterThan(0);
    expect(sleepCalls[0]).toBeLessThanOrEqual(50);
  });

  // Scenario 3: 429 with retry hint
  it('3. Respects exact retry delay hint from rate limit errors', async () => {
    const sleepCalls: number[] = [];
    let attempts = 0;

    const coordinator = new ProviderBudgetCoordinator({
      maxRetries: 3,
      sleepFn: (ms) => {
        sleepCalls.push(ms);
        return Promise.resolve();
      },
    });

    const result = await coordinator.execute(async () => {
      attempts++;
      if (attempts === 1) {
        throw new GeminiRateLimitError('Rate limit exceeded', 350);
      }
      return 'success-after-rate-limit';
    });

    expect(result).toBe('success-after-rate-limit');
    expect(attempts).toBe(2);
    expect(sleepCalls).toHaveLength(1);
    expect(sleepCalls[0]).toBe(350);

    const telemetry = coordinator.getTelemetry();
    expect(telemetry.retriedRequests).toBe(1);
    expect(telemetry.rateLimitHits).toBe(1);
    expect(telemetry.completedRequests).toBe(1);
  });

  // Scenario 4: 429 without retry hint (exponential backoff)
  it('4. Applies exponential backoff with bounded delay when retry hint is absent', async () => {
    const sleepCalls: number[] = [];
    let attempts = 0;

    const coordinator = new ProviderBudgetCoordinator({
      maxRetries: 3,
      baseDelayMs: 200,
      sleepFn: (ms) => {
        sleepCalls.push(ms);
        return Promise.resolve();
      },
    });

    const result = await coordinator.execute(async () => {
      attempts++;
      if (attempts < 3) {
        throw new GeminiRateLimitError('Rate limit without header');
      }
      return 'success-after-backoff';
    });

    expect(result).toBe('success-after-backoff');
    expect(attempts).toBe(3);
    expect(sleepCalls).toHaveLength(2);
    // Backoff attempt 0: baseDelay (200) + jitter
    expect(sleepCalls[0]).toBeGreaterThanOrEqual(200);
    // Backoff attempt 1: baseDelay * 2 (400) + jitter
    expect(sleepCalls[1]).toBeGreaterThanOrEqual(400);

    const telemetry = coordinator.getTelemetry();
    expect(telemetry.retriedRequests).toBe(2);
    expect(telemetry.rateLimitHits).toBe(2);
    expect(telemetry.completedRequests).toBe(1);
  });

  // Scenario 5: Retry exhaustion
  it('5. Fails cleanly with telemetry when max retries are exhausted', async () => {
    let attempts = 0;
    const coordinator = new ProviderBudgetCoordinator({
      maxRetries: 2,
      baseDelayMs: 10,
      sleepFn: () => Promise.resolve(),
    });

    await expect(
      coordinator.execute(async () => {
        attempts++;
        throw new GeminiRateLimitError('Persistent rate limit', 429);
      }),
    ).rejects.toThrow(GeminiRateLimitError);

    // Initial attempt (1) + 2 retries = 3 attempts total
    expect(attempts).toBe(3);
    const telemetry = coordinator.getTelemetry();
    expect(telemetry.retriedRequests).toBe(2);
    expect(telemetry.failedRequests).toBe(1);
    expect(telemetry.completedRequests).toBe(0);
  });

  // Scenario 6: Non-retryable errors
  it('6. Non-retryable errors fail immediately without retry attempts', async () => {
    let attempts = 0;
    const sleepCalls: number[] = [];

    const coordinator = new ProviderBudgetCoordinator({
      maxRetries: 3,
      sleepFn: (ms) => {
        sleepCalls.push(ms);
        return Promise.resolve();
      },
    });

    await expect(
      coordinator.execute(async () => {
        attempts++;
        throw new GeminiAuthError('API Key invalid');
      }),
    ).rejects.toThrow(GeminiAuthError);

    expect(attempts).toBe(1);
    expect(sleepCalls).toHaveLength(0);
    const telemetry = coordinator.getTelemetry();
    expect(telemetry.retriedRequests).toBe(0);
    expect(telemetry.failedRequests).toBe(1);
  });

  // Scenario 7: Finite investigation timeout
  it('7. Throws InvestigationTimeoutError when deadline is exceeded', async () => {
    const expiredDeadline = Date.now() - 50;
    const coordinator = new ProviderBudgetCoordinator({
      deadlineMs: expiredDeadline,
    });

    let executed = false;
    await expect(
      coordinator.execute(async () => {
        executed = true;
        return 'should-not-run';
      }),
    ).rejects.toThrow(InvestigationTimeoutError);

    expect(executed).toBe(false);
  });

  // Scenario 8: Framing budget preservation
  it('8. Preserves reserved budget for framing and rejects non-critical calls when budget is low', async () => {
    const mockInner = new MockLLMProvider({
      textHandler: () => 'model output',
      structuredHandler: () => ({ result: 'ok' }),
    });

    const coordinator = new ProviderBudgetCoordinator({
      maxTotalBudget: 3,
      reservedForFraming: 2,
      sleepFn: () => Promise.resolve(),
    });

    const coordinated = coordinator.wrapProvider(mockInner);

    // Call 1: NORMAL priority -> total attempts = 1, remaining = 2
    await coordinated.generateText('first normal call');
    expect(coordinator.getTelemetry().attemptedRequests).toBe(1);

    // Call 2: NORMAL priority -> remaining = 2 <= reservedForFraming (2), should be rejected!
    expect(coordinator.canAffordNonCritical()).toBe(false);
    await expect(coordinated.generateText('second normal call')).rejects.toThrow(
      BudgetReservedError,
    );

    // Call 3: CRITICAL priority (Framing) -> bypasses reservation check!
    coordinated.setPriority('CRITICAL');
    const framingOutput = await coordinated.generateText('critical framing synthesis');
    expect(framingOutput).toBe('model output');
    expect(coordinator.getTelemetry().attemptedRequests).toBe(2);
  });

  // Scenario 9: Comparison coverage accounting
  it('9. Records explicit partial coverage diagnostics (BUDGET_RESERVED_FOR_FRAMING) and metrics', async () => {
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

    const s1Text = 'Archival document: The Titanic was equipped with 20 lifeboats in total.';
    const s2Text = 'Historical records state the vessel was equipped with 20 lifeboats.';
    const s1: EvidenceSource = {
      id: 'src-1',
      url: 'https://rmg.co.uk/titanic-1',
      title: 'RMG Archival Record',
      trustTier: 'PRIMARY_OFFICIAL',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: sha256(s1Text),
    };
    const s2: EvidenceSource = {
      id: 'src-2',
      url: 'https://nationalarchives.gov.uk/titanic-2',
      title: 'National Archives Record',
      trustTier: 'PRIMARY_OFFICIAL',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: sha256(s2Text),
    };

    const snapshots = new Map<string, string>([
      ['src-1', s1Text],
      ['src-2', s2Text],
    ]);

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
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
      }),
    });

    const coordinatedLLM = coordinator.wrapProvider(mockLLM);

    const stage = new ClaimSourceComparisonStage(coordinatedLLM, snapshots, {
      concurrency: 1,
      maxComparisonsPerClaim: 4,
      budgetCoordinator: coordinator,
    });

    await stage.executeStage({
      claims: [claim],
      sources: [s1, s2],
    });

    // 1st comparison attempted and succeeded (used 1 request, leaving 1 reserved for framing)
    // 2nd comparison was skipped because canAffordNonCritical() returned false!
    expect(stage.metrics.attemptedComparisons).toBe(1);
    expect(stage.metrics.successfulComparisons).toBe(1);
    expect(stage.metrics.skippedComparisons).toBe(1);
    expect(stage.metrics.budgetReservedCount).toBe(1);
    expect(stage.metrics.isBudgetExhausted).toBe(true);

    const reservedDiag = stage.diagnostics.find(
      (d) => d.matchResult === 'BUDGET_RESERVED_FOR_FRAMING',
    );
    expect(reservedDiag).toBeDefined();
    expect(reservedDiag?.sourceId).toBe('src-1');
  });

  // Scenario 10: Genuine contradictory evidence protection
  it('10. Does NOT early-stop candidate sources containing contradiction keywords', async () => {
    const claim: AtomicClaim = {
      id: crypto.randomUUID(),
      claimText: 'The Titanic was equipped with 20 lifeboats.',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
    };

    const s1Text = 'Royal Museums Greenwich records: The Titanic was equipped with 20 lifeboats.';
    const s2Text = 'British Parliamentary Report: The vessel was equipped with 20 lifeboats.';
    // Candidate 3 has contradiction keyword: "dispute"
    const s3Text =
      'Historians dispute whether 20 lifeboats were adequate, claiming the number was deficient.';
    // Candidate 4 has no contradiction keywords
    const s4Text = 'Southampton port logs: Titanic departed on maiden voyage in April 1912.';

    const s1: EvidenceSource = {
      id: 'src-rmg',
      url: 'https://rmg.co.uk/lifeboats',
      title: 'RMG Official',
      trustTier: 'PRIMARY_OFFICIAL',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: sha256(s1Text),
    };
    const s2: EvidenceSource = {
      id: 'src-gov',
      url: 'https://parliament.uk/inquiry',
      title: 'UK Parliament',
      trustTier: 'PRIMARY_OFFICIAL',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: sha256(s2Text),
    };
    const s3: EvidenceSource = {
      id: 'src-dispute',
      url: 'https://reuters.com/dispute-article',
      title: 'Dispute Article',
      trustTier: 'REPUTABLE_NEWS_AGENCY',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: sha256(s3Text),
    };
    const s4: EvidenceSource = {
      id: 'src-neutral',
      url: 'https://bbc.co.uk/maiden-voyage',
      title: 'BBC Neutral',
      trustTier: 'REPUTABLE_NEWS_AGENCY',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: sha256(s4Text),
    };

    const snapshots = new Map<string, string>([
      ['src-rmg', s1Text],
      ['src-gov', s2Text],
      ['src-dispute', s3Text],
      ['src-neutral', s4Text],
    ]);

    const evaluatedSources: string[] = [];

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt) => {
        if (prompt.includes('rmg.co.uk')) {
          evaluatedSources.push('src-rmg');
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
            divergenceNotes: 'Direct official support.',
          };
        }
        if (prompt.includes('parliament.uk')) {
          evaluatedSources.push('src-gov');
          return {
            proposedQuote: 'The vessel was equipped with 20 lifeboats.',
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
            divergenceNotes: 'Direct parliamentary support.',
          };
        }
        if (prompt.includes('dispute-article')) {
          evaluatedSources.push('src-dispute');
          return {
            stance: 'INSUFFICIENT',
            relevance: 'DIRECTLY_RELEVANT',
            divergenceNotes: 'Discusses adequacy dispute.',
          };
        }
        return { stance: 'INSUFFICIENT', divergenceNotes: 'Neutral' };
      },
    });

    const stage = new ClaimSourceComparisonStage(mockLLM, snapshots, {
      concurrency: 1, // run sequentially to test state-driven early stopping
      maxComparisonsPerClaim: 5,
    });

    await stage.executeStage({
      claims: [claim],
      sources: [s1, s2, s3, s4],
    });

    // src-rmg and src-gov evaluated and verified
    expect(evaluatedSources).toContain('src-rmg');
    expect(evaluatedSources).toContain('src-gov');

    // src-dispute contains "dispute", so early stopping MUST NOT suppress it!
    expect(evaluatedSources).toContain('src-dispute');

    // src-neutral has no contradiction keywords, so it WAS safely early stopped!
    expect(evaluatedSources).not.toContain('src-neutral');
    expect(stage.metrics.earlyStoppingCount).toBe(1);

    const earlyStopDiag = stage.diagnostics.find((d) => d.matchResult === 'SATISFIED_EARLY_STOP');
    expect(earlyStopDiag).toBeDefined();
    expect(earlyStopDiag?.sourceId).toBe('src-neutral');
  });

  // Scenario 11: Atomic factual verdict invariance under framing quota exhaustion
  it('11. Preserves atomic factual accuracy verdicts when framing fails with PROVIDER_QUOTA_EXCEEDED', async () => {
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
          // Simulate 429 quota exhaustion specifically at Stage 9b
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
  });

  // Scenario 12: API/UI fallback serialization
  it('12. Fallback framing assessments validate cleanly against StatementFramingAssessmentSchema and InvestigationReportSchema', async () => {
    const statement = 'The Titanic exceeded British safety regulations.';
    const sourceText = 'Board of Trade: The vessel exceeded regulations with 20 lifeboats.';
    const sourceUrl = 'https://www.legislation.gov.uk/titanic';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement, quoteInInput: statement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Titanic exceeded regulations'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'The vessel exceeded regulations with 20 lifeboats.',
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
        if (prompt.includes('epistemological framing analyst')) {
          // Simulate investigation deadline timeout
          throw new InvestigationTimeoutError(
            'Investigation exceeded allocated deadline of 30000ms.',
          );
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [
          {
            title: 'UK Legislation Archives',
            url: sourceUrl,
            snippet: 'Board of Trade records.',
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

    // Validate that the resulting framing assessment conforms to core domain schema
    expect(result.statementFraming).toBeDefined();
    const parseFramingResult = StatementFramingAssessmentSchema.safeParse(result.statementFraming);
    expect(parseFramingResult.success).toBe(true);

    if (parseFramingResult.success) {
      expect(parseFramingResult.data.evidenceOutcome).toBe('INVESTIGATION_TIMEOUT');
      expect(parseFramingResult.data.framingClassification).toBe('UNDETERMINED');
      expect(parseFramingResult.data.isVerified).toBe(false);
      expect(parseFramingResult.data.verifiedSpans).toEqual([]);
    }

    // Validate that the entire report conforms to InvestigationReportSchema
    const parseReportResult = InvestigationReportSchema.safeParse(result.report);
    expect(parseReportResult.success).toBe(true);

    // Validate telemetry is recorded and exposed
    expect(result.providerTelemetry).toBeDefined();
    expect(result.providerTelemetry?.completedRequests).toBeGreaterThanOrEqual(1);
  });
});
