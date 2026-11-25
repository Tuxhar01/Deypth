import { describe, expect, it } from 'vitest';
import { ClaimSourceComparisonStage, getRegisteredDomain, InvestigationPipeline } from '../src';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import type { AtomicClaim, EvidenceSource } from '@ghostwriter/core';

describe('Phase 2D.1.1: Scheduling Integrity and Coverage Transparency', () => {
  describe('A. Deterministic Candidate Selection (Normalized URL Tie-Breaking)', () => {
    it('produces identical candidate selection across different random source UUIDs', async () => {
      const claimId = crypto.randomUUID();
      const claim: AtomicClaim = {
        id: claimId,
        documentId: crypto.randomUUID(),
        claimText: 'The Apollo 11 mission landed humans on the Moon in July 1969.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };

      // 6 sources with identical scores and identical URLs, but randomized UUIDs
      const urls = [
        'https://nasa.gov/mission/apollo-11-c',
        'https://nasa.gov/mission/apollo-11-a',
        'https://nasa.gov/mission/apollo-11-b',
        'https://history.com/apollo-11-c',
        'https://history.com/apollo-11-a',
        'https://history.com/apollo-11-b',
      ];

      const runSelection = async (randomizedIds: boolean) => {
        const snapshots = new Map<string, string>();
        const sources: EvidenceSource[] = urls.map((url, idx) => {
          const id = randomizedIds ? crypto.randomUUID() : `static-id-${idx}`;
          snapshots.set(id, 'Apollo 11 landed on the Moon in July 1969.');
          return {
            id,
            url,
            title: `Title for ${url}`,
            retrievedAt: new Date().toISOString(),
            snapshotHashSha256: 'a'.repeat(64),
            trustTier: 'PRIMARY_OFFICIAL',
            discoveredForClaimIds: [claimId],
          };
        });

        const scheduledUrls: string[] = [];
        const mockLLM = new MockLLMProvider({
          structuredHandler: (_prompt) => {
            for (const s of sources) {
              if (_prompt.includes(s.url)) {
                scheduledUrls.push(s.url);
              }
            }
            return {
              stance: 'SUPPORTS',
              proposedQuote: 'Apollo 11 landed on the Moon',
              relevance: 'DIRECTLY_RELEVANT',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'EQUIVALENT',
              temporalAlignment: 'EXACT_OR_CONTAINED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
              quoteSubstantiatesStance: true,
              divergenceNotes: 'Verified',
            };
          },
        });

        const stage = new ClaimSourceComparisonStage(mockLLM, snapshots, {
          maxComparisonsPerClaim: 3,
        });

        await stage.executeStage({ claims: [claim], sources });
        return scheduledUrls;
      };

      const result1 = await runSelection(true);
      const result2 = await runSelection(true);
      const result3 = await runSelection(false);

      expect(result1).toHaveLength(3);
      // Independent runs with completely different random UUIDs must yield identical selection order
      expect(result1).toEqual(result2);
      expect(result1).toEqual(result3);
    });

    it('tie-breaks deterministically by normalized URL when scores are identical', async () => {
      const claimId = crypto.randomUUID();
      const claim: AtomicClaim = {
        id: claimId,
        documentId: crypto.randomUUID(),
        claimText: 'Historical archive comparison.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };

      const snapshots = new Map<string, string>();
      const sources: EvidenceSource[] = [
        {
          id: crypto.randomUUID(),
          url: 'https://archive-z.org/doc',
          title: 'Archive Z',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '1'.repeat(64),
          trustTier: 'PRIMARY_OFFICIAL',
          discoveredForClaimIds: [claimId],
        },
        {
          id: crypto.randomUUID(),
          url: 'https://archive-a.org/doc',
          title: 'Archive A',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '2'.repeat(64),
          trustTier: 'PRIMARY_OFFICIAL',
          discoveredForClaimIds: [claimId],
        },
        {
          id: crypto.randomUUID(),
          url: 'https://archive-m.org/doc',
          title: 'Archive M',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '3'.repeat(64),
          trustTier: 'PRIMARY_OFFICIAL',
          discoveredForClaimIds: [claimId],
        },
      ];

      for (const s of sources) {
        snapshots.set(s.id, 'Historical archive document.');
      }

      const scheduledUrls: string[] = [];
      const mockLLM = new MockLLMProvider({
        structuredHandler: (_prompt) => {
          for (const s of sources) {
            if (_prompt.includes(s.url)) {
              scheduledUrls.push(s.url);
            }
          }
          return { stance: 'INSUFFICIENT', divergenceNotes: 'Evaluated' };
        },
      });

      const stage = new ClaimSourceComparisonStage(mockLLM, snapshots, {
        maxComparisonsPerClaim: 2,
      });

      await stage.executeStage({ claims: [claim], sources });

      // Deterministic tie-breaking: archive-a precedes archive-m precedes archive-z
      expect(scheduledUrls).toEqual(['https://archive-a.org/doc', 'https://archive-m.org/doc']);
    });
  });

  describe('B. Cross-Claim Evidence Coverage & Adversarial Contradiction', () => {
    it('reserves comparison slot for cross-claim contradictory evidence and evaluates it', async () => {
      const claim1Id = crypto.randomUUID();
      const claim2Id = crypto.randomUUID();

      // Claim 1: False claim that everyone survived
      const claim1: AtomicClaim = {
        id: claim1Id,
        documentId: crypto.randomUUID(),
        claimText: 'All passengers aboard the Titanic survived the disaster.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };

      // Claim 2: Contextual collision claim
      const claim2: AtomicClaim = {
        id: claim2Id,
        documentId: crypto.randomUUID(),
        claimText: 'The Titanic collided with an iceberg on the night of April 14, 1912.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };

      const snapshots = new Map<string, string>();

      // 4 lineage sources for Claim 1 (all claiming survival/rescue)
      const sources: EvidenceSource[] = [
        {
          id: 'src-c1-1',
          url: 'https://example-c1-a.com/rescue1',
          title: 'Rescue 1',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '1'.repeat(64),
          trustTier: 'SECONDARY_REPORTING',
          discoveredForClaimIds: [claim1Id],
        },
        {
          id: 'src-c1-2',
          url: 'https://example-c1-b.com/rescue2',
          title: 'Rescue 2',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '2'.repeat(64),
          trustTier: 'SECONDARY_REPORTING',
          discoveredForClaimIds: [claim1Id],
        },
        {
          id: 'src-c1-3',
          url: 'https://example-c1-c.com/rescue3',
          title: 'Rescue 3',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '3'.repeat(64),
          trustTier: 'SECONDARY_REPORTING',
          discoveredForClaimIds: [claim1Id],
        },
        {
          id: 'src-c1-4',
          url: 'https://example-c1-d.com/rescue4',
          title: 'Rescue 4',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '4'.repeat(64),
          trustTier: 'SECONDARY_REPORTING',
          discoveredForClaimIds: [claim1Id],
        },
        // 1 authoritative institutional source discovered under Claim 2 that refutes Claim 1
        {
          id: 'src-c2-refute',
          url: 'https://rmg.co.uk/titanic-fatalities',
          title: 'Royal Museums Greenwich Titanic Casualty Record',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '5'.repeat(64),
          trustTier: 'PRIMARY_OFFICIAL',
          discoveredForClaimIds: [claim2Id], // Discovered under Claim 2!
        },
      ];

      snapshots.set('src-c1-1', 'Passengers were rescued by Carpathia.');
      snapshots.set('src-c1-2', 'Carpathia arrived and rescued survivors.');
      snapshots.set('src-c1-3', 'Lifeboats safely reached the rescue ship.');
      snapshots.set('src-c1-4', 'Rescued passengers arrived in New York.');
      snapshots.set(
        'src-c2-refute',
        'Over 1,500 passengers and crew perished in the sinking; only 705 survived.',
      );

      const claim1EvaluatedSourceIds: string[] = [];
      const mockLLM = new MockLLMProvider({
        structuredHandler: (_prompt) => {
          if (_prompt.includes(claim1.claimText)) {
            for (const s of sources) {
              if (_prompt.includes(s.url)) {
                claim1EvaluatedSourceIds.push(s.id);
              }
            }
            if (_prompt.includes('rmg.co.uk/titanic-fatalities')) {
              return {
                stance: 'CONTRADICTS',
                proposedQuote: 'Over 1,500 passengers and crew perished in the sinking',
                relevance: 'DIRECTLY_RELEVANT',
                entityAlignment: 'EXACT_MATCH',
                predicateRelation: 'MUTUALLY_EXCLUSIVE',
                temporalAlignment: 'EXACT_OR_CONTAINED',
                modality: 'FACTUAL_HISTORICAL',
                evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
                contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
                quoteSubstantiatesStance: true,
                divergenceNotes: 'Refutes survival proposition: 1500 perished.',
              };
            }
            return {
              stance: 'SUPPORTS',
              proposedQuote: 'Passengers were rescued by Carpathia',
              relevance: 'DIRECTLY_RELEVANT',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'EQUIVALENT',
              temporalAlignment: 'EXACT_OR_CONTAINED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
              quoteSubstantiatesStance: true,
              divergenceNotes: 'Rescue confirmed.',
            };
          }

          return { stance: 'INSUFFICIENT', divergenceNotes: 'Claim 2 evaluation' };
        },
      });

      const stage = new ClaimSourceComparisonStage(mockLLM, snapshots, {
        concurrency: 2,
        maxComparisonsPerClaim: 4,
      });

      const output = await stage.executeStage({
        claims: [claim1, claim2],
        sources,
      });

      // Verification: Claim 1 comparison must include the cross-claim refuting source
      expect(claim1EvaluatedSourceIds).toContain('src-c2-refute');
      // Lineage candidates took 3 slots; cross-claim candidate took 1 slot; total 4 comparisons
      expect(claim1EvaluatedSourceIds).toHaveLength(4);

      // Verify that Claim 1 produced a CONTRADICTS comparison
      const claim1Comparisons = output.comparisons.filter((c) => c.claimId === claim1Id);
      const contradiction = claim1Comparisons.find((c) => c.semanticStance === 'CONTRADICTS');
      expect(contradiction).toBeDefined();
      expect(contradiction?.sourceId).toBe('src-c2-refute');
    });

    it('handles edge case: budget = 1 (top candidate selected without reservation)', async () => {
      const claim1Id = crypto.randomUUID();
      const claim2Id = crypto.randomUUID();

      const claim: AtomicClaim = {
        id: claim1Id,
        documentId: crypto.randomUUID(),
        claimText: 'Single comparison budget claim.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };

      const snapshots = new Map<string, string>([
        ['lineage-src', 'Lineage source text.'],
        ['cross-src', 'Cross-claim source text.'],
      ]);

      const sources: EvidenceSource[] = [
        {
          id: 'lineage-src',
          url: 'https://example.com/lineage',
          title: 'Lineage',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '1'.repeat(64),
          trustTier: 'PRIMARY_OFFICIAL',
          discoveredForClaimIds: [claim1Id],
        },
        {
          id: 'cross-src',
          url: 'https://example.com/cross',
          title: 'Cross',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '2'.repeat(64),
          trustTier: 'PRIMARY_OFFICIAL',
          discoveredForClaimIds: [claim2Id],
        },
      ];

      const stage = new ClaimSourceComparisonStage(
        new MockLLMProvider({
          structuredHandler: () => ({ stance: 'INSUFFICIENT', divergenceNotes: 'Eval' }),
        }),
        snapshots,
        { maxComparisonsPerClaim: 1 },
      );

      const output = await stage.executeStage({ claims: [claim], sources });
      expect(output.metrics?.attemptedComparisons).toBe(1);
      expect(output.metrics?.skippedComparisons).toBe(1);
    });

    it('handles edge case: single claim investigation (all sources lineage or unassigned)', async () => {
      const claimId = crypto.randomUUID();
      const claim: AtomicClaim = {
        id: claimId,
        documentId: crypto.randomUUID(),
        claimText: 'Single claim investigation.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };

      const snapshots = new Map<string, string>();
      const sources: EvidenceSource[] = [1, 2, 3].map((i) => {
        const id = `src-${i}`;
        snapshots.set(id, `Source ${i} content.`);
        return {
          id,
          url: `https://domain-${i}.com/page`,
          title: `Source ${i}`,
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: `${i}`.repeat(64),
          discoveredForClaimIds: [claimId],
        };
      });

      const stage = new ClaimSourceComparisonStage(
        new MockLLMProvider({
          structuredHandler: () => ({ stance: 'INSUFFICIENT', divergenceNotes: 'Eval' }),
        }),
        snapshots,
        { maxComparisonsPerClaim: 4 },
      );

      const output = await stage.executeStage({ claims: [claim], sources });
      expect(output.metrics?.attemptedComparisons).toBe(3);
      expect(output.metrics?.skippedComparisons).toBe(0);
      expect(output.metrics?.isBudgetExhausted).toBe(false);
    });

    it('handles edge case: only cross-claim sources exist for a claim', async () => {
      const claimId = crypto.randomUUID();
      const claim: AtomicClaim = {
        id: claimId,
        documentId: crypto.randomUUID(),
        claimText: 'Claim with no direct search lineage.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };

      const snapshots = new Map<string, string>();
      const sources: EvidenceSource[] = [1, 2, 3].map((i) => {
        const id = `cross-${i}`;
        snapshots.set(id, `Cross source ${i} content.`);
        return {
          id,
          url: `https://cross-${i}.org/page`,
          title: `Cross ${i}`,
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: `${i}`.repeat(64),
          discoveredForClaimIds: ['other-claim-id'],
        };
      });

      const stage = new ClaimSourceComparisonStage(
        new MockLLMProvider({
          structuredHandler: () => ({ stance: 'INSUFFICIENT', divergenceNotes: 'Eval' }),
        }),
        snapshots,
        { maxComparisonsPerClaim: 2 },
      );

      const output = await stage.executeStage({ claims: [claim], sources });
      expect(output.metrics?.attemptedComparisons).toBe(2);
      expect(output.metrics?.skippedComparisons).toBe(1);
      expect(output.metrics?.isBudgetExhausted).toBe(true);
    });
  });

  describe('C. Publisher Diversity via Registered Domains (eTLD+1)', () => {
    it('correctly extracts registered domains across standard and ccTLD suffixes', () => {
      expect(getRegisteredDomain('https://news.bbc.co.uk/story/123')).toBe('bbc.co.uk');
      expect(getRegisteredDomain('https://www.bbc.co.uk/sport')).toBe('bbc.co.uk');
      expect(getRegisteredDomain('https://bbc.co.uk/')).toBe('bbc.co.uk');
      expect(getRegisteredDomain('https://sub.agency.gov.uk/data')).toBe('agency.gov.uk');
      expect(getRegisteredDomain('https://www.nytimes.com/article')).toBe('nytimes.com');
      expect(getRegisteredDomain('https://rmg.co.uk/titanic')).toBe('rmg.co.uk');
      expect(getRegisteredDomain('https://bl.uk/collection')).toBe('bl.uk');
      expect(getRegisteredDomain('https://si.edu/ocean')).toBe('si.edu');
      expect(getRegisteredDomain('https://en.wikipedia.org/wiki/RMS_Titanic')).toBe(
        'wikipedia.org',
      );
      expect(getRegisteredDomain('https://portal.sydney.edu.au/research')).toBe('sydney.edu.au');
      expect(getRegisteredDomain('https://blog.google.com/ai')).toBe('google.com');
    });

    it('handles adversarial UK domains, subdomains, multi-label suffixes, and lookalikes', () => {
      // Statutory and public UK multi-label suffixes
      expect(getRegisteredDomain('https://data.parliament.uk/dataset/123')).toBe('parliament.uk');
      expect(getRegisteredDomain('https://crime.met.police.uk/news')).toBe('met.police.uk');
      expect(getRegisteredDomain('https://ox.ac.uk/admissions')).toBe('ox.ac.uk');
      expect(getRegisteredDomain('https://nationalarchives.gov.uk/titanic')).toBe(
        'nationalarchives.gov.uk',
      );
      expect(getRegisteredDomain('https://www.nhs.uk/conditions')).toBe('www.nhs.uk');
      expect(getRegisteredDomain('https://trust.nhs.uk/services')).toBe('trust.nhs.uk');

      // Private suffixes: distinct tenants must not collapse into a single publisher
      expect(getRegisteredDomain('https://author1.github.io/blog')).toBe('author1.github.io');
      expect(getRegisteredDomain('https://author2.github.io/blog')).toBe('author2.github.io');
      expect(getRegisteredDomain('https://company.blogspot.com/post')).toBe('company.blogspot.com');
      expect(getRegisteredDomain('https://mybucket.s3.amazonaws.com/index.html')).toBe(
        'mybucket.s3.amazonaws.com',
      );

      // Lookalikes, attacker suffixes, and typosquatting
      expect(getRegisteredDomain('https://fake-rmg.co.uk/stories')).toBe('fake-rmg.co.uk');
      expect(getRegisteredDomain('https://rmg.co.uk.attacker.com/page')).toBe('attacker.com');
      expect(getRegisteredDomain('https://bl.uk.phishing.org/login')).toBe('phishing.org');
      expect(getRegisteredDomain('https://si.edu.evil.com/fake')).toBe('evil.com');

      // IP addresses, localhost, and malformed URLs
      expect(getRegisteredDomain('http://127.0.0.1:8080/data')).toBe('127.0.0.1');
      expect(getRegisteredDomain('http://[::1]:8080/data')).toBe('::1');
      expect(getRegisteredDomain('http://localhost:3000')).toBe('localhost');
      expect(getRegisteredDomain('not-a-valid-url')).toBe('not-a-valid-url');
      expect(getRegisteredDomain('   ')).toBe('');
    });

    it('blocks subdomain evasion of the diversity cap (caps registered domain at 2)', async () => {
      const claim: AtomicClaim = {
        id: crypto.randomUUID(),
        documentId: crypto.randomUUID(),
        claimText: 'British news coverage diversity audit.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };

      const snapshots = new Map<string, string>();
      // 4 BBC sources across 4 distinct subdomains
      const sources: EvidenceSource[] = [
        {
          id: 'bbc-sub-1',
          url: 'https://news.bbc.co.uk/article1',
          title: 'BBC News 1',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '1'.repeat(64),
          trustTier: 'REPUTABLE_NEWS_AGENCY',
        },
        {
          id: 'bbc-sub-2',
          url: 'https://sport.bbc.co.uk/article2',
          title: 'BBC Sport 2',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '2'.repeat(64),
          trustTier: 'REPUTABLE_NEWS_AGENCY',
        },
        {
          id: 'bbc-sub-3',
          url: 'https://weather.bbc.co.uk/article3',
          title: 'BBC Weather 3',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '3'.repeat(64),
          trustTier: 'REPUTABLE_NEWS_AGENCY',
        },
        {
          id: 'bbc-sub-4',
          url: 'https://www.bbc.co.uk/article4',
          title: 'BBC WWW 4',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '4'.repeat(64),
          trustTier: 'REPUTABLE_NEWS_AGENCY',
        },
        // 2 independent sources
        {
          id: 'reuters-1',
          url: 'https://reuters.com/world/uk',
          title: 'Reuters UK',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '5'.repeat(64),
          trustTier: 'REPUTABLE_NEWS_AGENCY',
        },
        {
          id: 'apnews-1',
          url: 'https://apnews.com/article/uk',
          title: 'AP News UK',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '6'.repeat(64),
          trustTier: 'REPUTABLE_NEWS_AGENCY',
        },
      ];

      for (const s of sources) {
        snapshots.set(s.id, 'British news coverage content snapshot.');
      }

      const scheduledSourceIds: string[] = [];
      const mockLLM = new MockLLMProvider({
        structuredHandler: (_prompt) => {
          for (const s of sources) {
            if (_prompt.includes(s.url)) {
              scheduledSourceIds.push(s.id);
            }
          }
          return { stance: 'INSUFFICIENT', divergenceNotes: 'Evaluated' };
        },
      });

      const stage = new ClaimSourceComparisonStage(mockLLM, snapshots, {
        maxComparisonsPerClaim: 4,
      });

      await stage.executeStage({ claims: [claim], sources });

      expect(scheduledSourceIds).toHaveLength(4);

      // Verify that exactly 2 BBC subdomains were scheduled (not 4)
      const scheduledBbcSources = scheduledSourceIds.filter((id) => id.startsWith('bbc-sub-'));
      expect(scheduledBbcSources).toHaveLength(2);

      // Both independent news agencies were scheduled
      expect(scheduledSourceIds).toContain('reuters-1');
      expect(scheduledSourceIds).toContain('apnews-1');
    });
  });

  describe('D. Diagnostics and Coverage Tracking', () => {
    it('records claimId and BUDGET_EXCLUDED matchResult for omitted candidates', async () => {
      const claim1Id = crypto.randomUUID();
      const claim1: AtomicClaim = {
        id: claim1Id,
        documentId: crypto.randomUUID(),
        claimText: 'Diagnostic coverage tracking verification.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };

      const snapshots = new Map<string, string>();
      const sources: EvidenceSource[] = [1, 2, 3, 4, 5].map((i) => {
        const id = `src-${i}`;
        snapshots.set(id, `Diagnostic verification content ${i}`);
        return {
          id,
          url: `https://source-${i}.org/page`,
          title: `Diagnostic Source ${i}`,
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: `${i}`.repeat(64),
        };
      });

      const stage = new ClaimSourceComparisonStage(
        new MockLLMProvider({
          structuredHandler: () => ({
            stance: 'INSUFFICIENT',
            divergenceNotes: 'Evaluated',
          }),
        }),
        snapshots,
        { maxComparisonsPerClaim: 2 },
      );

      const output = await stage.executeStage({ claims: [claim1], sources });

      expect(output.metrics?.attemptedComparisons).toBe(2);
      expect(output.metrics?.skippedComparisons).toBe(3);
      expect(output.metrics?.isBudgetExhausted).toBe(true);

      // Check per-claim metrics
      expect(output.metrics?.perClaimMetrics).toBeDefined();
      const claim1Metrics = output.metrics?.perClaimMetrics?.[claim1Id];
      expect(claim1Metrics).toBeDefined();
      expect(claim1Metrics?.scheduledComparisons).toBe(2);
      expect(claim1Metrics?.completedComparisons).toBe(2);
      expect(claim1Metrics?.failedComparisons).toBe(0);
      expect(claim1Metrics?.skippedComparisons).toBe(3);

      // Check diagnostics for claimId and BUDGET_EXCLUDED
      const budgetExcludedDiags = stage.diagnostics.filter(
        (d) => d.matchResult === 'BUDGET_EXCLUDED',
      );
      expect(budgetExcludedDiags).toHaveLength(3);
      for (const diag of budgetExcludedDiags) {
        expect(diag.claimId).toBe(claim1Id);
        expect(diag.matchResult).toBe('BUDGET_EXCLUDED');
        expect(diag.divergenceNotesSnippet).toContain('budget limit');
      }

      const evaluatedDiags = stage.diagnostics.filter((d) => d.matchResult !== 'BUDGET_EXCLUDED');
      expect(evaluatedDiags).toHaveLength(2);
      for (const diag of evaluatedDiags) {
        expect(diag.claimId).toBe(claim1Id);
      }
    });

    it('propagates evidence coverage and qualifies uncertainty notes when budget is exhausted', async () => {
      const mockLLM = new MockLLMProvider({
        structuredHandler: (_prompt, schemaDesc) => {
          if (schemaDesc?.includes('claims')) {
            return {
              claims: [
                {
                  claimText: 'The Titanic was equipped with 20 lifeboats.',
                  claimType: 'EMPIRICAL_FACT',
                },
              ],
            };
          }
          if (schemaDesc?.includes('relationships')) {
            return { relationships: [] };
          }
          return {
            proposedQuote: 'Titanic carried 20 lifeboats in total',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            divergenceNotes: 'Verified 20 lifeboats.',
          };
        },
      });

      // 6 search results to force budget exhaustion when maxComparisonsPerClaim is 2
      const searchResults = [1, 2, 3, 4, 5, 6].map((i) => ({
        url: `https://rmg.co.uk/titanic-${i}`,
        title: `RMG Titanic ${i}`,
        snippet: 'Titanic carried 20 lifeboats in total for the voyage.',
      }));

      const mockSearch = new MockSearchProvider({
        defaultResults: searchResults,
      });

      const mockFetch = new MockContentFetchProvider({
        fetchHandler: async (url: string) => ({
          url,
          status: 200,
          contentType: 'text/html',
          body: 'Titanic carried 20 lifeboats in total for the voyage. Historical records confirm.',
          sha256: 'a'.repeat(64),
          retrievedAt: new Date().toISOString(),
        }),
      });

      const pipeline = new InvestigationPipeline({
        llmProvider: mockLLM,
        searchProvider: mockSearch,
        fetchProvider: mockFetch,
        maxCandidatesPerClaim: 6,
        maxComparisonsPerClaim: 2,
      });

      const result = await pipeline.runInvestigation('The Titanic was equipped with 20 lifeboats.');

      // Assert evidenceCoverage on report
      expect(result.report.evidenceCoverage).toBeDefined();
      expect(result.report.evidenceCoverage?.totalDiscoveredSources).toBe(6);
      expect(result.report.evidenceCoverage?.evaluatedSources).toBe(2);
      expect(result.report.evidenceCoverage?.skippedComparisons).toBe(4);
      expect(result.report.evidenceCoverage?.isBudgetExhausted).toBe(true);

      // Assert that uncertaintyNotes qualify the result due to budget cap
      expect(result.report.uncertaintyNotes).toBeDefined();
      expect(result.report.uncertaintyNotes).toContain('budget constraints');
    });

    it('distinguishes provider technical failures from evaluations (records PROVIDER_ERROR and zero completed)', async () => {
      const claimId = crypto.randomUUID();
      const claim: AtomicClaim = {
        id: claimId,
        documentId: crypto.randomUUID(),
        claimText: 'Provider failure test statement.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };

      const sourceId = 'src-failed-llm';
      const snapshots = new Map([[sourceId, 'Sample document content for failed comparison.']]);
      const sources: EvidenceSource[] = [
        {
          id: sourceId,
          url: 'https://example.com/unreachable',
          title: 'Unreachable Provider Source',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'f'.repeat(64),
          discoveredForClaimIds: [claimId],
        },
      ];

      const failingLLM = new MockLLMProvider({
        structuredHandler: () => {
          throw new Error('503 Service Unavailable: upstream LLM overloaded');
        },
      });

      const stage = new ClaimSourceComparisonStage(failingLLM, snapshots, {
        maxComparisonsPerClaim: 2,
      });

      const output = await stage.executeStage({ claims: [claim], sources });

      // No successful comparisons produced
      expect(output.comparisons).toHaveLength(0);

      // Verify metrics: 1 attempted, 0 successful, 1 failed
      expect(stage.metrics.attemptedComparisons).toBe(1);
      expect(stage.metrics.successfulComparisons).toBe(0);
      expect(stage.metrics.failedComparisons).toBe(1);

      // Verify per-claim metrics: 1 scheduled, 0 completed, 1 failed
      const perClaim = stage.metrics.perClaimMetrics?.[claimId];
      expect(perClaim).toBeDefined();
      expect(perClaim?.scheduledComparisons).toBe(1);
      expect(perClaim?.completedComparisons).toBe(0);
      expect(perClaim?.failedComparisons).toBe(1);
      expect(perClaim?.skippedComparisons).toBe(0);

      // Verify diagnostic records PROVIDER_ERROR
      expect(stage.diagnostics).toHaveLength(1);
      const diag = stage.diagnostics[0]!;
      expect(diag.claimId).toBe(claimId);
      expect(diag.sourceId).toBe(sourceId);
      expect(diag.matchResult).toBe('PROVIDER_ERROR');
      expect(diag.divergenceNotesSnippet).toContain('Technical LLM Error');
    });

    it('distinguishes source-level evaluation from per-claim evaluation across mixed outcomes', async () => {
      const claim1Id = crypto.randomUUID();
      const claim2Id = crypto.randomUUID();

      const claim1: AtomicClaim = {
        id: claim1Id,
        documentId: crypto.randomUUID(),
        claimText: 'First extracted proposition.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };

      const claim2: AtomicClaim = {
        id: claim2Id,
        documentId: crypto.randomUUID(),
        claimText: 'Second extracted proposition.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };

      const snapshots = new Map<string, string>();
      // 4 sources:
      // src-1: lineage for C1 and C2
      // src-2: lineage for C1 and C2
      // src-3: lineage for C1 and C2
      // src-4: lineage for C2 only
      for (let i = 1; i <= 4; i++) {
        snapshots.set(`src-${i}`, `Content for source ${i}.`);
      }

      const sources: EvidenceSource[] = [
        {
          id: 'src-1',
          url: 'https://domain-1.com/page',
          title: 'Source 1',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '1'.repeat(64),
          discoveredForClaimIds: [claim1Id, claim2Id],
        },
        {
          id: 'src-2',
          url: 'https://domain-2.com/page',
          title: 'Source 2',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '2'.repeat(64),
          discoveredForClaimIds: [claim1Id, claim2Id],
        },
        {
          id: 'src-3',
          url: 'https://domain-3.com/page',
          title: 'Source 3',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '3'.repeat(64),
          discoveredForClaimIds: [claim1Id, claim2Id],
        },
        {
          id: 'src-4',
          url: 'https://domain-4.com/page',
          title: 'Source 4',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '4'.repeat(64),
          discoveredForClaimIds: [claim2Id],
        },
      ];

      // Budget = 2 comparisons per claim
      // For C1: sources 1 and 2 selected; source 3 and 4 budget-skipped
      // For C2: sources 1 and 4 selected; source 2 and 3 budget-skipped
      const stage = new ClaimSourceComparisonStage(
        new MockLLMProvider({
          structuredHandler: () => ({ stance: 'INSUFFICIENT', divergenceNotes: 'Eval' }),
        }),
        snapshots,
        { maxComparisonsPerClaim: 2 },
      );

      const output = await stage.executeStage({
        claims: [claim1, claim2],
        sources,
      });

      // Total scheduled: 2 claims * 2 = 4 comparisons
      expect(output.metrics?.attemptedComparisons).toBe(4);
      expect(output.metrics?.skippedComparisons).toBe(4);

      // Verify per-claim metrics
      expect(stage.metrics.perClaimMetrics?.[claim1Id]?.scheduledComparisons).toBe(2);
      expect(stage.metrics.perClaimMetrics?.[claim1Id]?.skippedComparisons).toBe(2);
      expect(stage.metrics.perClaimMetrics?.[claim2Id]?.scheduledComparisons).toBe(2);
      expect(stage.metrics.perClaimMetrics?.[claim2Id]?.skippedComparisons).toBe(2);

      // Verify diagnostics captured both evaluated and budget-excluded results per claim
      const c1Diags = stage.diagnostics.filter((d) => d.claimId === claim1Id);
      const c2Diags = stage.diagnostics.filter((d) => d.claimId === claim2Id);
      expect(c1Diags).toHaveLength(4);
      expect(c2Diags).toHaveLength(4);

      const c1EvaluatedSourceIds = c1Diags
        .filter((d) => d.matchResult !== 'BUDGET_EXCLUDED')
        .map((d) => d.sourceId);
      const c1SkippedSourceIds = c1Diags
        .filter((d) => d.matchResult === 'BUDGET_EXCLUDED')
        .map((d) => d.sourceId);

      expect(c1EvaluatedSourceIds).toHaveLength(2);
      expect(c1SkippedSourceIds).toHaveLength(2);
    });
  });
});
