import { describe, expect, it } from 'vitest';
import type { AtomicClaim, DiscoveredSourceCandidate, EvidenceSource } from '@ghostwriter/core';
import {
  loadValidatedBudgetConfig,
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
  ProviderBudgetCoordinator,
  BudgetReservedError,
} from '@ghostwriter/providers';
import { InvestigationPipeline } from '../src/investigation-pipeline';
import { SourceDiscoveryStage } from '../src/stages/source-discovery';
import { ReportReconstructionStage } from '../src/stages/report-reconstruction';
import { ClaimSourceComparisonStage } from '../src/stages/claim-source-comparison';

describe('Phase 4A.3: Investigation Reliability & Capacity Protection Hardening Suite', () => {
  // 1. Validated Configuration Contract
  describe('1. Validated Configuration Contract', () => {
    it('enforces production default invariants (19 budget, 8 protected comparisons, 3 framing reservation)', () => {
      const config = loadValidatedBudgetConfig({});
      expect(config.maxTotalBudget).toBe(19);
      expect(config.protectedComparisonBudget).toBe(8);
      expect(config.reservedForFraming).toBe(3);
      expect(config.maxRequestsPerWindow).toBe(12);
      expect(config.rollingWindowMs).toBe(60000);
      expect(config.maxConcurrency).toBe(2);
      expect(config.maxRetries).toBe(3);
      expect(config.investigationTimeoutMs).toBe(110000);
      expect(config.serviceDeadlineMs).toBe(115000);
      expect(config.investigationTimeoutMs).toBeLessThan(config.serviceDeadlineMs);
      expect(config.protectedComparisonBudget + config.reservedForFraming).toBeLessThanOrEqual(
        config.maxTotalBudget,
      );
    });

    it('rejects invalid configuration where protected comparison + framing exceeds maxTotalBudget', () => {
      expect(() => {
        loadValidatedBudgetConfig({
          MAX_TOTAL_BUDGET: '10',
          PROTECTED_COMPARISON_BUDGET: '8',
          RESERVED_FOR_FRAMING: '3', // 8 + 3 = 11 > 10
        });
      }).toThrow(/protectedComparisonBudget \+ reservedForFraming must not exceed maxTotalBudget/i);
    });

    it('rejects invalid configuration where investigationTimeoutMs >= serviceDeadlineMs', () => {
      expect(() => {
        loadValidatedBudgetConfig({
          INVESTIGATION_TIMEOUT_MS: '120000',
          SERVICE_DEADLINE_MS: '115000',
        });
      }).toThrow(/investigationTimeoutMs must be strictly less than serviceDeadlineMs/i);
    });

    it('rejects non-numeric string values safely without falling back silently', () => {
      expect(() => {
        loadValidatedBudgetConfig({
          MAX_TOTAL_BUDGET: 'not-a-number',
        });
      }).toThrow(/Invalid integer configuration value/i);
    });

    it('maps MAX_RPM to maxRequestsPerWindow and preserves default 12 when omitted', () => {
      const defaultConfig = loadValidatedBudgetConfig({});
      expect(defaultConfig.maxRequestsPerWindow).toBe(12);

      const customConfig = loadValidatedBudgetConfig({ MAX_RPM: '15' });
      expect(customConfig.maxRequestsPerWindow).toBe(15);
    });

    it('demonstrates rolling-window comparison starvation under arbitrary MAX_RPM=4 vs default MAX_RPM=12', () => {
      // At MAX_RPM = 4, over a 110s deadline with rollingWindowMs = 60000:
      // Maximum requests possible: 4 in [0, 60s] + ~3 in [60s, 110s] = at most 7-8 requests.
      // An 11-comparison factual investigation requires at least 11 comparisons + 1 batch search + 1 extraction = 13 requests.
      // 7-8 requests < 13 requests -> guaranteed comparison starvation!
      const starvedConfig = loadValidatedBudgetConfig({ MAX_RPM: '4' });
      const windowMs = starvedConfig.rollingWindowMs; // 60,000ms
      const deadlineMs = starvedConfig.investigationTimeoutMs; // 110,000ms
      const maxDispatchesUnder4Rpm =
        starvedConfig.maxRequestsPerWindow +
        Math.floor(((deadlineMs - windowMs) / windowMs) * starvedConfig.maxRequestsPerWindow);
      expect(maxDispatchesUnder4Rpm).toBeLessThanOrEqual(8);
      expect(maxDispatchesUnder4Rpm).toBeLessThan(11); // Insufficient for 11 factual comparisons

      // At default MAX_RPM = 12:
      // Maximum requests possible: 12 in [0, 60s] + 10 in [60s, 110s] = 22 requests.
      // 22 requests >= 14 requests -> sufficient for 11 comparisons + discovery + framing!
      const validConfig = loadValidatedBudgetConfig({});
      const maxDispatchesUnder12Rpm =
        validConfig.maxRequestsPerWindow +
        Math.floor(((deadlineMs - windowMs) / windowMs) * validConfig.maxRequestsPerWindow);
      expect(maxDispatchesUnder12Rpm).toBeGreaterThanOrEqual(20);
      expect(maxDispatchesUnder12Rpm).toBeGreaterThan(11); // Fully accommodates 11 comparisons
    });
  });

  // 2. Batch Query Generation in SourceDiscoveryStage
  describe('2. Batch Query Generation in SourceDiscoveryStage', () => {
    it('executes exactly 1 batched LLM request for 3 claims instead of 3 sequential requests', async () => {
      let llmCallsCount = 0;
      let recordedPrompt = '';

      const claims: AtomicClaim[] = [
        {
          id: 'c1111111-1111-4111-8111-111111111111',
          claimText: 'The James Webb Space Telescope launched on December 25, 2021.',
          extractedAt: new Date().toISOString(),
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
        {
          id: 'c2222222-2222-4222-8222-222222222222',
          claimText: 'It launched aboard an Ariane 5 rocket.',
          extractedAt: new Date().toISOString(),
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
        {
          id: 'c3333333-3333-4333-8333-333333333333',
          claimText: 'The launch took place from Kourou, French Guiana.',
          extractedAt: new Date().toISOString(),
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
      ];

      const mockLlm = new MockLLMProvider({
        structuredHandler: (prompt: string) => {
          llmCallsCount++;
          recordedPrompt = prompt;
          return {
            claims: [
              {
                claimId: claims[0]!.id,
                queries: ['JWST launch date December 25 2021'],
              },
              {
                claimId: claims[1]!.id,
                queries: ['JWST Ariane 5 rocket launch'],
              },
              {
                claimId: claims[2]!.id,
                queries: ['JWST launch site Kourou French Guiana'],
              },
            ],
          };
        },
      });

      const mockSearch = new MockSearchProvider({
        defaultResults: [
          {
            url: 'https://nasa.gov/jwst-launch',
            title: 'NASA JWST Launch Record',
            snippet: 'Launched on Ariane 5 from Kourou.',
          },
        ],
      });

      const stage = new SourceDiscoveryStage(mockLlm, mockSearch);
      const output = await stage.executeStage({
        claimIds: claims.map((c) => c.id),
        claims,
        maxCandidatesPerClaim: 5,
      });

      expect(llmCallsCount).toBe(1); // Exactly 1 batched LLM call!
      expect(recordedPrompt).toContain(claims[0]!.id);
      expect(recordedPrompt).toContain(claims[1]!.id);
      expect(recordedPrompt).toContain(claims[2]!.id);
      expect(output.candidates.length).toBeGreaterThanOrEqual(3);
      expect(output.candidates.some((c) => c.claimId === claims[0]!.id)).toBe(true);
      expect(output.candidates.some((c) => c.claimId === claims[1]!.id)).toBe(true);
      expect(output.candidates.some((c) => c.claimId === claims[2]!.id)).toBe(true);
    });

    it('falls back deterministically without making sequential LLM calls when batch query generation fails', async () => {
      let callAttempts = 0;
      const claims: AtomicClaim[] = [
        {
          id: 'c1111111-1111-4111-8111-111111111111',
          claimText: 'First claim text.',
          extractedAt: new Date().toISOString(),
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
        {
          id: 'c2222222-2222-4222-8222-222222222222',
          claimText: 'Second claim text.',
          extractedAt: new Date().toISOString(),
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
      ];

      const failingLlm = new MockLLMProvider({
        structuredHandler: () => {
          callAttempts++;
          throw new BudgetReservedError('Budget reserved for comparisons');
        },
      });

      const searchedQueries: string[] = [];
      const mockSearch = new MockSearchProvider();
      mockSearch.search = async (q: string) => {
        searchedQueries.push(q);
        return [{ url: 'https://example.com/record', title: 'Example', snippet: 'Evidence' }];
      };

      const stage = new SourceDiscoveryStage(failingLlm, mockSearch);
      const output = await stage.executeStage({
        claimIds: claims.map((c) => c.id),
        claims,
        maxCandidatesPerClaim: 5,
      });

      expect(callAttempts).toBe(1); // Never makes fallback LLM calls!
      expect(searchedQueries).toEqual(['First claim text.', 'Second claim text.']);
      expect(output.candidates.length).toBe(2);
    });
  });

  // 3. Comparison Capacity Protection & Preliminary Retry Bounding
  describe('3. Comparison Capacity Protection & Preliminary Retry Bounding', () => {
    it('prevents preliminary retries from encroaching on protected comparison capacity', async () => {
      const coordinator = new ProviderBudgetCoordinator({
        maxTotalBudget: 15,
        protectedComparisonBudget: 8,
        reservedForFraming: 3,
        maxRetries: 3,
        sleepFn: () => Promise.resolve(),
      });

      const coordinated = coordinator.wrapProvider(
        new MockLLMProvider({
          structuredHandler: () => {
            throw new Error('503 Service Unavailable');
          },
        }),
      );

      // We simulate 3 physical attempts already used (e.g. extraction + relationship)
      // Remaining before call: 15 - 3 = 12.
      // Threshold: 8 (comparisons) + 3 (framing) = 11.
      // Attempt 1 of preliminary call uses physical attempt 4 (leaving 11).
      // Retry 1 needs physical attempt 5 (leaving 10 < 11).
      // Coordinator must abort preliminary retries immediately with BudgetReservedError!

      await coordinator.execute(async () => 'ok1', 'PRELIMINARY');
      await coordinator.execute(async () => 'ok2', 'PRELIMINARY');
      await coordinator.execute(async () => 'ok3', 'PRELIMINARY');

      expect(coordinator.getTelemetry().physicalAttempts).toBe(3);

      coordinated.setPriority('PRELIMINARY');
      await expect(coordinated.generateStructured('prompt', '{}')).rejects.toThrow(
        BudgetReservedError,
      );

      // Must have stopped retrying immediately to preserve the 8 comparison slots!
      const telemetry = coordinator.getTelemetry();
      expect(telemetry.physicalAttempts).toBe(4);
      expect(coordinator.canAffordComparison()).toBe(true);
      expect(coordinator.getRemainingBudget()).toBe(11);
    });

    it('allows comparison requests to proceed when preliminary requests are rejected due to comparison protection', async () => {
      const coordinator = new ProviderBudgetCoordinator({
        maxTotalBudget: 15,
        protectedComparisonBudget: 8,
        reservedForFraming: 3,
        sleepFn: () => Promise.resolve(),
      });

      // Exhaust non-comparison budget down to exactly protected + framing (8 + 3 = 11 remaining, so 4 used)
      for (let i = 0; i < 4; i++) {
        await coordinator.execute(async () => 'prelim', 'PRELIMINARY');
      }

      expect(coordinator.getTelemetry().physicalAttempts).toBe(4);
      expect(coordinator.getRemainingBudget()).toBe(11);

      // Preliminary request is now blocked
      expect(coordinator.canAffordPreliminary()).toBe(false);
      await expect(coordinator.execute(async () => 'prelim', 'PRELIMINARY')).rejects.toThrow(
        BudgetReservedError,
      );

      // But COMPARISON request CAN proceed!
      expect(coordinator.canAffordComparison()).toBe(true);
      const compResult = await coordinator.execute(async () => 'comparison_ok', 'COMPARISON');
      expect(compResult).toBe('comparison_ok');
      expect(coordinator.getTelemetry().physicalAttempts).toBe(5);
    });
  });

  // 4. Fair Round-Robin Comparison Scheduling for Multi-Claim Statements
  describe('4. Fair Round-Robin Comparison Scheduling for Multi-Claim Statements', () => {
    it('allocates initial comparisons round-robin across all 3 claims under bounded budget', async () => {
      const claims: AtomicClaim[] = [
        {
          id: 'c1111111-1111-4111-8111-111111111111',
          claimText: 'James Webb Space Telescope launched on Dec 25 2021.',
          extractedAt: new Date().toISOString(),
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
        {
          id: 'c2222222-2222-4222-8222-222222222222',
          claimText: 'It launched aboard an Ariane 5 rocket.',
          extractedAt: new Date().toISOString(),
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
        {
          id: 'c3333333-3333-4333-8333-333333333333',
          claimText: 'It launched from Kourou, French Guiana.',
          extractedAt: new Date().toISOString(),
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
      ];

      const sources: EvidenceSource[] = [
        {
          id: 'd1111111-1111-4111-8111-111111111111',
          url: 'https://source1.org/jwst',
          title: 'JWST Launch Info',
          snapshotHashSha256: 'a'.repeat(64),
          retrievedAt: new Date().toISOString(),
          discoveredForClaimIds: [claims[0]!.id],
          trustTier: 'PRIMARY_OFFICIAL',
        },
        {
          id: 'd2222222-2222-4222-8222-222222222222',
          url: 'https://source2.org/ariane',
          title: 'Ariane 5 Launch',
          snapshotHashSha256: 'b'.repeat(64),
          retrievedAt: new Date().toISOString(),
          discoveredForClaimIds: [claims[1]!.id],
          trustTier: 'PRIMARY_OFFICIAL',
        },
        {
          id: 'd3333333-3333-4333-8333-333333333333',
          url: 'https://source3.org/kourou',
          title: 'Kourou Spaceport',
          snapshotHashSha256: 'c'.repeat(64),
          retrievedAt: new Date().toISOString(),
          discoveredForClaimIds: [claims[2]!.id],
          trustTier: 'PRIMARY_OFFICIAL',
        },
      ];

      const candidates: DiscoveredSourceCandidate[] = [
        {
          id: 'cand-1',
          claimId: claims[0]!.id,
          candidateUrl: sources[0]!.url,
          queryUsed: 'q1',
          searchEngineRank: 1,
          snippet: 'snippet1',
          discoveredAt: new Date().toISOString(),
          origin: 'EXTERNAL_UNTRUSTED',
        },
        {
          id: 'cand-2',
          claimId: claims[1]!.id,
          candidateUrl: sources[1]!.url,
          queryUsed: 'q2',
          searchEngineRank: 1,
          snippet: 'snippet2',
          discoveredAt: new Date().toISOString(),
          origin: 'EXTERNAL_UNTRUSTED',
        },
        {
          id: 'cand-3',
          claimId: claims[2]!.id,
          candidateUrl: sources[2]!.url,
          queryUsed: 'q3',
          searchEngineRank: 1,
          snippet: 'snippet3',
          discoveredAt: new Date().toISOString(),
          origin: 'EXTERNAL_UNTRUSTED',
        },
      ];

      const snapshots = new Map<string, string>();
      snapshots.set(sources[0]!.id, 'Webb launched Dec 25 2021 on Ariane 5 from Kourou.');
      snapshots.set(sources[1]!.id, 'Ariane 5 delivered Webb to orbit.');
      snapshots.set(sources[2]!.id, 'Kourou was the launch site for JWST.');

      const mockLlm = new MockLLMProvider({
        structuredHandler: () => ({
          proposedQuote: 'Webb launched',
          stance: 'SUPPORTS',
          relevance: 'DIRECTLY_RELEVANT',
          quoteSubstantiatesStance: true,
          divergenceNotes: 'Corroborated.',
        }),
      });

      const coordinator = new ProviderBudgetCoordinator({
        maxTotalBudget: 6,
        protectedComparisonBudget: 3,
        reservedForFraming: 1,
      });

      const comparisonStage = new ClaimSourceComparisonStage(mockLlm, snapshots, {
        concurrency: 1,
        maxComparisonsPerClaim: 2,
        budgetCoordinator: coordinator,
      });

      const output = await comparisonStage.executeStage({
        claims,
        sources,
        candidates,
      });

      // Under round-robin, all 3 claims get comparison opportunities
      expect(output.comparisons.length).toBeGreaterThanOrEqual(3);
      const evaluatedClaimIds = new Set(output.comparisons.map((c) => c.claimId));
      expect(evaluatedClaimIds.size).toBe(3);
      expect(evaluatedClaimIds.has(claims[0]!.id)).toBe(true);
      expect(evaluatedClaimIds.has(claims[1]!.id)).toBe(true);
      expect(evaluatedClaimIds.has(claims[2]!.id)).toBe(true);
    });
  });

  // 5. Outcome Semantics & Truthful Reporting
  describe('5. Outcome Semantics & Truthful Reporting', () => {
    it('produces EVALUATION_INCOMPLETE report summary when 0 sources are evaluated due to budget', async () => {
      const claims: AtomicClaim[] = [
        {
          id: 'c1111111-1111-4111-8111-111111111111',
          claimText: 'James Webb Space Telescope launched Dec 25 2021.',
          extractedAt: new Date().toISOString(),
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
        {
          id: 'c2222222-2222-4222-8222-222222222222',
          claimText: 'Aboard an Ariane 5 rocket.',
          extractedAt: new Date().toISOString(),
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
        {
          id: 'c3333333-3333-4333-8333-333333333333',
          claimText: 'From Kourou, French Guiana.',
          extractedAt: new Date().toISOString(),
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
      ];

      const sources: EvidenceSource[] = [
        {
          id: 'd1111111-1111-4111-8111-111111111111',
          url: 'https://example.com/source1',
          title: 'Source 1',
          snapshotHashSha256: 'a'.repeat(64),
          retrievedAt: new Date().toISOString(),
          trustTier: 'PRIMARY_OFFICIAL',
        },
        {
          id: 'd2222222-2222-4222-8222-222222222222',
          url: 'https://example.com/source2',
          title: 'Source 2',
          snapshotHashSha256: 'b'.repeat(64),
          retrievedAt: new Date().toISOString(),
          trustTier: 'PRIMARY_OFFICIAL',
        },
      ];

      const reportStage = new ReportReconstructionStage();
      const output = await reportStage.executeStage({
        inputId: '11111111-1111-4111-8111-111111111111',
        documentId: '22222222-2222-4222-8222-222222222222',
        claims,
        relationships: [],
        sources,
        evidenceSpans: [],
        contextGaps: [],
        verifications: [],
        citations: [],
        timelineEvents: [],
        hasSufficientEvidence: false,
        evidenceCoverage: {
          totalDiscoveredSources: 2,
          evaluatedSources: 0, // 0 completed comparisons!
          skippedComparisons: 6,
          isBudgetExhausted: true,
        },
      });

      // Truthful summary: does NOT claim that claims were evaluated!
      expect(output.report.executiveSummary).toContain(
        'evidence evaluation could not be completed',
      );
      expect(output.report.executiveSummary).toContain('allocated provider budget');
      expect(output.report.executiveSummary).not.toMatch(/investigation evaluated 3 claim/i);
    });

    it('distinguishes INSUFFICIENT_EVIDENCE when sources were evaluated but evidence was inconclusive', async () => {
      const claims: AtomicClaim[] = [
        {
          id: 'c1111111-1111-4111-8111-111111111111',
          claimText: 'James Webb Space Telescope launched Dec 25 2021.',
          extractedAt: new Date().toISOString(),
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
        },
      ];

      const sources: EvidenceSource[] = [
        {
          id: 'd1111111-1111-4111-8111-111111111111',
          url: 'https://example.com/source1',
          title: 'Source 1',
          snapshotHashSha256: 'a'.repeat(64),
          retrievedAt: new Date().toISOString(),
          trustTier: 'PRIMARY_OFFICIAL',
        },
      ];

      const reportStage = new ReportReconstructionStage();
      const output = await reportStage.executeStage({
        inputId: '11111111-1111-4111-8111-111111111111',
        documentId: '22222222-2222-4222-8222-222222222222',
        claims,
        relationships: [],
        sources,
        evidenceSpans: [],
        contextGaps: [],
        verifications: [],
        citations: [],
        timelineEvents: [],
        hasSufficientEvidence: false,
        evidenceCoverage: {
          totalDiscoveredSources: 1,
          evaluatedSources: 1, // 1 source WAS evaluated!
          skippedComparisons: 0,
          isBudgetExhausted: false,
        },
      });

      expect(output.report.executiveSummary).toContain(
        'Investigation evaluated evidence for 1 source(s) across 1 claim(s)',
      );
      expect(output.report.executiveSummary).toContain('Insufficient corroborating evidence');
    });
  });

  // 6. End-to-End Pipeline Multi-Claim Investigation Under Production Defaults
  describe('6. End-to-End Pipeline Multi-Claim Investigation Under Production Defaults', () => {
    it('completes multi-claim investigation with batched query generation and fair comparison capacity', async () => {
      const statement =
        'The James Webb Space Telescope launched on December 25, 2021, aboard an Ariane 5 rocket from Kourou, French Guiana.';

      const mockLlm = new MockLLMProvider({
        structuredHandler: (prompt: string) => {
          if (prompt.includes('extract atomic, verifiable factual claims')) {
            return {
              claims: [
                {
                  claimText: 'The James Webb Space Telescope launched on December 25, 2021.',
                  quoteInInput: 'The James Webb Space Telescope launched on December 25, 2021',
                },
                {
                  claimText: 'The James Webb Space Telescope launched aboard an Ariane 5 rocket.',
                  quoteInInput: 'aboard an Ariane 5 rocket',
                },
                {
                  claimText: 'The launch took place from Kourou, French Guiana.',
                  quoteInInput: 'from Kourou, French Guiana',
                },
              ],
            };
          }
          if (prompt.includes('generate 1 to 2 targeted, neutral web search queries')) {
            // Batch query generator
            const claimIdMatches = Array.from(prompt.matchAll(/ID:\s*([a-f0-9-]+)/gi)).map(
              (m) => m[1]!,
            );
            return {
              claims: claimIdMatches.map((id) => ({
                claimId: id,
                queries: ['JWST Ariane 5 Kourou launch December 25 2021'],
              })),
            };
          }
          if (prompt.includes('forensic evidence comparison agent')) {
            return {
              proposedQuote:
                'James Webb Space Telescope on an Ariane 5 rocket from Europe Spaceport in Kourou on December 25 2021.',
              stance: 'SUPPORTS',
              relevance: 'DIRECTLY_RELEVANT',
              quoteSubstantiatesStance: true,
              divergenceNotes: 'Verified official launch details.',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'EQUIVALENT',
              temporalAlignment: 'EXACT_OR_CONTAINED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            };
          }
          if (prompt.includes('Statement Framing Synthesis')) {
            return {
              proposedFraming: 'ACCURATELY_FRAMED',
              materialImplication: 'Accurate representation of the JWST mission launch.',
              framingClassification: 'ACCURATELY_FRAMED',
              explanation: 'Statement accurately states the launch date, vehicle, and site.',
            };
          }
          return {};
        },
      });

      const mockSearch = new MockSearchProvider({
        defaultResults: [
          {
            url: 'https://esa.int/jwst-ariane5',
            title: 'ESA Ariane 5 JWST Launch',
            snippet: 'JWST Ariane 5 launch from Kourou on Dec 25 2021.',
          },
        ],
      });

      const mockFetch = new MockContentFetchProvider({
        urlMap: {
          'https://esa.int/jwst-ariane5': {
            body: 'NASA and ESA launched the James Webb Space Telescope on an Ariane 5 rocket from Europe Spaceport in Kourou on December 25 2021.',
          },
        },
      });

      const pipeline = new InvestigationPipeline({
        llmProvider: mockLlm,
        searchProvider: mockSearch,
        fetchProvider: mockFetch,
        maxTotalBudget: 19,
        protectedComparisonBudget: 8,
        reservedForFraming: 3,
      });

      const result = await pipeline.runInvestigation(statement);

      expect(result.pipelineRun.isCompleted).toBe(true);
      expect(result.report.claims.length).toBe(3);
      expect(result.report.sources.length).toBe(1);
      expect(result.report.citations.length).toBeGreaterThanOrEqual(1);
      expect(result.report.evidenceCoverage?.evaluatedSources).toBe(1);
      expect(result.report.hasSufficientEvidence).toBe(true);
      expect(result.statementFraming).toBeDefined();
    });
  });
});
