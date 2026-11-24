import { describe, expect, it } from 'vitest';
import {
  ClaimSourceComparisonStage,
  EvidenceCollectionStage,
  INSTITUTIONAL_AUTHORITY_REGISTRY,
  InvestigationPipeline,
  isLineageSource,
  normalizeUrl,
  SourceQualityAnalysisStage,
} from '../src';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import type { AtomicClaim, DiscoveredSourceCandidate, EvidenceSource } from '@ghostwriter/core';

describe('Phase 2D.1: Evidence Scheduling and Institutional Authority', () => {
  describe('Institutional Authority Registry & Domain Classification', () => {
    const stage = new SourceQualityAnalysisStage();

    it('contains verified institutional authorities with statutory mandates', () => {
      expect(INSTITUTIONAL_AUTHORITY_REGISTRY['rmg.co.uk']).toBeDefined();
      expect(INSTITUTIONAL_AUTHORITY_REGISTRY['rmg.co.uk']?.trustTier).toBe('PRIMARY_OFFICIAL');
      expect(INSTITUTIONAL_AUTHORITY_REGISTRY['rmg.co.uk']?.domainVerification).toBe(
        'OFFICIAL_DOMAIN',
      );

      expect(INSTITUTIONAL_AUTHORITY_REGISTRY['bl.uk']).toBeDefined();
      expect(INSTITUTIONAL_AUTHORITY_REGISTRY['bl.uk']?.trustTier).toBe('PRIMARY_OFFICIAL');

      expect(INSTITUTIONAL_AUTHORITY_REGISTRY['si.edu']).toBeDefined();
      expect(INSTITUTIONAL_AUTHORITY_REGISTRY['si.edu']?.trustTier).toBe('PRIMARY_OFFICIAL');
    });

    it('classifies institutional domains and their subdomains as PRIMARY_OFFICIAL', async () => {
      const sources: EvidenceSource[] = [
        {
          id: 'src-rmg-root',
          url: 'https://rmg.co.uk/stories/topics/titanic-lifeboats',
          title: 'Royal Museums Greenwich',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'a'.repeat(64),
        },
        {
          id: 'src-rmg-subdomain',
          url: 'https://collections.rmg.co.uk/archive/objects/12345',
          title: 'RMG Collections Archive',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'b'.repeat(64),
        },
        {
          id: 'src-bl-root',
          url: 'https://bl.uk/collection-items/titanic-inquiry',
          title: 'British Library',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'c'.repeat(64),
        },
        {
          id: 'src-si-subdomain',
          url: 'https://ocean.si.edu/ocean-life/titanic-wreck',
          title: 'Smithsonian Ocean Portal',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'd'.repeat(64),
        },
      ];

      const output = await stage.executeStage({ sources });
      expect(output.qualityClassifications).toHaveLength(4);

      for (const qc of output.qualityClassifications) {
        expect(qc.trustTier).toBe('PRIMARY_OFFICIAL');
        expect(qc.domainVerification).toBe('OFFICIAL_DOMAIN');
        expect(qc.hasEditorialProcess).toBe(true);
      }
    });

    it('strictly rejects lookalike, typosquatting, and suffix domains as UNKNOWN_UNVERIFIED', async () => {
      const rogueSources: EvidenceSource[] = [
        {
          id: 'src-fake-rmg',
          url: 'https://fake-rmg.co.uk/stories/titanic',
          title: 'Fake RMG',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'e'.repeat(64),
        },
        {
          id: 'src-rmg-attacker',
          url: 'https://rmg.co.uk.attacker.com/page',
          title: 'Attacker RMG Domain',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'f'.repeat(64),
        },
        {
          id: 'src-bl-evil',
          url: 'https://bl.uk.evil.com/fake-doc',
          title: 'Evil British Library',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'g'.repeat(64),
        },
        {
          id: 'src-evil-si',
          url: 'https://evil-si.org/smithsonian',
          title: 'Evil Smithsonian Lookalike',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'h'.repeat(64),
        },
        {
          id: 'src-phishing-si',
          url: 'https://si.edu.phishing.org/smithsonian',
          title: 'Phishing Smithsonian Suffix',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'h1'.repeat(32),
        },
        {
          id: 'src-commercial-museum',
          url: 'https://random-titanic-museum.org/lifeboats',
          title: 'Random Commercial Museum',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'i'.repeat(64),
        },
      ];

      const output = await stage.executeStage({ sources: rogueSources });

      for (const qc of output.qualityClassifications) {
        expect(qc.trustTier).toBe('UNKNOWN_UNVERIFIED');
        expect(qc.domainVerification).toBe('UNVERIFIED_THIRD_PARTY');
        expect(qc.hasEditorialProcess).toBe(false);
      }
    });

    it('institutional provenance does not bypass verbatim span verification', async () => {
      const sourceId = 'src-rmg-titanic';
      const snapshotText =
        'The Board of Trade required British vessels over 10,000 tons to carry sixteen lifeboats.';
      const snapshots = new Map([[sourceId, snapshotText]]);

      const mockLLM = new MockLLMProvider({
        structuredHandler: () => ({
          proposedQuote: 'Titanic had 32 lifeboats which was double the required amount.', // Hallucinated quote
          stance: 'SUPPORTS',
          relevance: 'DIRECTLY_RELEVANT',
          entityAlignment: 'EXACT_MATCH',
          predicateRelation: 'EQUIVALENT',
          temporalAlignment: 'EXACT_OR_CONTAINED',
          modality: 'FACTUAL_HISTORICAL',
          evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
          contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
          quoteSubstantiatesStance: true,
          divergenceNotes: 'Model claims source confirmed 32 lifeboats.',
        }),
      });

      const stage = new ClaimSourceComparisonStage(mockLLM, snapshots);
      const claim: AtomicClaim = {
        id: crypto.randomUUID(),
        documentId: crypto.randomUUID(),
        claimText: 'Titanic had 32 lifeboats.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };

      const source: EvidenceSource = {
        id: sourceId,
        url: 'https://www.rmg.co.uk/stories/titanic-lifeboats',
        title: 'Royal Museums Greenwich Titanic Lifeboats',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'a'.repeat(64),
        trustTier: 'PRIMARY_OFFICIAL',
      };

      const { comparisons } = await stage.executeStage({
        claims: [claim],
        sources: [source],
      });

      expect(comparisons).toHaveLength(1);
      const comp = comparisons[0]!;
      expect(comp.semanticStance).toBe('INSUFFICIENT');
      expect(comp.comparisonStatus).toBe('INSUFFICIENT_EVIDENCE');
      expect(comp.matchedSpans).toHaveLength(0);
      expect(stage.diagnostics[0]?.matchResult).toBe('REJECTED_NOT_IN_SNAPSHOT');
    });
  });

  describe('Lineage Preservation & URL Normalization', () => {
    it('normalizeUrl normalizes trailing slashes, uppercase schemes and hostnames', () => {
      expect(normalizeUrl('https://example.com/path/')).toBe('https://example.com/path');
      expect(normalizeUrl('https://example.com/')).toBe('https://example.com/');
      expect(normalizeUrl('HTTPS://EXAMPLE.COM/Path/To/Page/')).toBe(
        'https://example.com/Path/To/Page',
      );
      expect(normalizeUrl('http://example.com:8080/api/')).toBe('http://example.com:8080/api');
      expect(normalizeUrl('not-a-valid-url')).toBe('not-a-valid-url');
    });

    it('populates discoveredForClaimIds on EvidenceSource matching candidate claim IDs', async () => {
      const claim1Id = crypto.randomUUID();
      const claim2Id = crypto.randomUUID();

      const candidates: DiscoveredSourceCandidate[] = [
        {
          id: crypto.randomUUID(),
          claimId: claim1Id,
          candidateUrl: 'https://example.com/article1/',
          queryUsed: 'titanic 20 lifeboats',
          searchEngineRank: 1,
          snippet: 'Article 1 snippet',
          discoveredAt: new Date().toISOString(),
          origin: 'EXTERNAL_UNTRUSTED',
        },
        {
          id: crypto.randomUUID(),
          claimId: claim2Id,
          candidateUrl: 'https://example.com/article1', // same normalized URL for claim 2
          queryUsed: 'titanic board of trade regulations',
          searchEngineRank: 2,
          snippet: 'Article 1 Duplicate snippet',
          discoveredAt: new Date().toISOString(),
          origin: 'EXTERNAL_UNTRUSTED',
        },
        {
          id: crypto.randomUUID(),
          claimId: claim2Id,
          candidateUrl: 'https://example.com/article2',
          queryUsed: 'titanic regulations',
          searchEngineRank: 1,
          snippet: 'Article 2 snippet',
          discoveredAt: new Date().toISOString(),
          origin: 'EXTERNAL_UNTRUSTED',
        },
      ];

      const fetchProvider = new MockContentFetchProvider();
      const stage = new EvidenceCollectionStage(fetchProvider);

      const output = await stage.executeStage({
        candidateUrls: candidates.map((c) => c.candidateUrl),
        timeoutMs: 10000,
        candidates,
      });

      expect(output.sources).toHaveLength(2); // Deduplicated 3 candidates to 2 unique normalized URLs

      const src1 = output.sources.find((s) => s.url.includes('article1'));
      expect(src1).toBeDefined();
      expect(src1?.discoveredForClaimIds).toContain(claim1Id);
      expect(src1?.discoveredForClaimIds).toContain(claim2Id);

      const src2 = output.sources.find((s) => s.url.includes('article2'));
      expect(src2).toBeDefined();
      expect(src2?.discoveredForClaimIds).toEqual([claim2Id]);
    });

    it('isLineageSource detects lineage from source.discoveredForClaimIds or candidate array', () => {
      const claimId = crypto.randomUUID();
      const sourceWithLineage: EvidenceSource = {
        id: 'src-1',
        url: 'https://example.com/page/',
        title: 'Source 1',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'a'.repeat(64),
        discoveredForClaimIds: [claimId],
      };
      expect(isLineageSource(sourceWithLineage, claimId)).toBe(true);
      expect(isLineageSource(sourceWithLineage, crypto.randomUUID())).toBe(false);

      const sourceWithoutLineageField: EvidenceSource = {
        id: 'src-2',
        url: 'https://example.com/page/',
        title: 'Source 2',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'b'.repeat(64),
      };
      const candidates: DiscoveredSourceCandidate[] = [
        {
          id: crypto.randomUUID(),
          claimId,
          candidateUrl: 'https://example.com/page', // normalized match
          queryUsed: 'query',
          searchEngineRank: 1,
          snippet: 'Cand',
          discoveredAt: new Date().toISOString(),
          origin: 'EXTERNAL_UNTRUSTED',
        },
      ];
      expect(isLineageSource(sourceWithoutLineageField, claimId, candidates)).toBe(true);
      expect(isLineageSource(sourceWithoutLineageField, crypto.randomUUID(), candidates)).toBe(
        false,
      );
    });
  });

  describe('Comparison Scheduling & Per-Claim Budgeting', () => {
    it('initializes maxComparisonsPerClaim with default 4 and safe bounding', () => {
      const stageDefault = new ClaimSourceComparisonStage(new MockLLMProvider(), new Map());
      expect(stageDefault.maxComparisons).toBe(4);

      const stageCustom = new ClaimSourceComparisonStage(new MockLLMProvider(), new Map(), {
        maxComparisonsPerClaim: 6,
      });
      expect(stageCustom.maxComparisons).toBe(6);

      const stageClampedLow = new ClaimSourceComparisonStage(new MockLLMProvider(), new Map(), {
        maxComparisonsPerClaim: 0,
      });
      expect(stageClampedLow.maxComparisons).toBe(1);

      const stageClampedHigh = new ClaimSourceComparisonStage(new MockLLMProvider(), new Map(), {
        maxComparisonsPerClaim: 25,
      });
      expect(stageClampedHigh.maxComparisons).toBe(10);
    });

    it('respects MAX_COMPARISONS_PER_CLAIM environment variable when option omitted', () => {
      const originalEnv = process.env['MAX_COMPARISONS_PER_CLAIM'];
      try {
        process.env['MAX_COMPARISONS_PER_CLAIM'] = '3';
        const stage = new ClaimSourceComparisonStage(new MockLLMProvider(), new Map());
        expect(stage.maxComparisons).toBe(3);
      } finally {
        if (originalEnv !== undefined) {
          process.env['MAX_COMPARISONS_PER_CLAIM'] = originalEnv;
        } else {
          delete process.env['MAX_COMPARISONS_PER_CLAIM'];
        }
      }
    });

    it('reduces 3 claims x 12 sources from 36 comparisons down to budget cap (<= 12)', async () => {
      const c1Id = crypto.randomUUID();
      const c2Id = crypto.randomUUID();
      const c3Id = crypto.randomUUID();
      const claims: AtomicClaim[] = [
        {
          id: c1Id,
          documentId: crypto.randomUUID(),
          claimText: 'Titanic was equipped with 20 lifeboats.',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
          origin: 'USER_INPUT',
        },
        {
          id: c2Id,
          documentId: crypto.randomUUID(),
          claimText: 'Titanic exceeded British Board of Trade safety regulations.',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
          origin: 'USER_INPUT',
        },
        {
          id: c3Id,
          documentId: crypto.randomUUID(),
          claimText: 'Lifeboat capacity was insufficient for all passengers aboard.',
          factualStatus: 'UNVERIFIABLE',
          framingStatus: 'UNDETERMINED',
          origin: 'USER_INPUT',
        },
      ];

      const snapshots = new Map<string, string>();
      const sources: EvidenceSource[] = [];

      for (let i = 1; i <= 12; i++) {
        const id = `src-${i}`;
        const domain = i <= 6 ? 'rmg.co.uk' : i <= 9 ? 'bbc.co.uk' : 'si.edu';
        const url = `https://${domain}/story-${i}`;
        snapshots.set(
          id,
          `Document text for source ${i} discussing Titanic safety, lifeboats, and regulations.`,
        );
        sources.push({
          id,
          url,
          title: `Source Title ${i}`,
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: `${i}`.repeat(64).slice(0, 64),
          trustTier: i <= 6 ? 'PRIMARY_OFFICIAL' : 'REPUTABLE_NEWS_AGENCY',
          discoveredForClaimIds: i <= 4 ? [c1Id] : i <= 8 ? [c2Id] : [c3Id],
        });
      }

      let llmCallCount = 0;
      const mockLLM = new MockLLMProvider({
        structuredHandler: () => {
          llmCallCount++;
          return {
            proposedQuote: 'Titanic safety',
            stance: 'INSUFFICIENT',
            divergenceNotes: 'Evaluated snapshot',
          };
        },
      });

      const stage = new ClaimSourceComparisonStage(mockLLM, snapshots, {
        concurrency: 2,
        maxComparisonsPerClaim: 4,
      });

      const output = await stage.executeStage({ claims, sources });

      // With 3 claims and maxComparisonsPerClaim = 4:
      // Exactly 3 * 4 = 12 comparisons scheduled (down from 3 * 12 = 36 Cartesian product)
      expect(output.metrics).toBeDefined();
      expect(output.metrics?.attemptedComparisons).toBe(12);
      expect(llmCallCount).toBe(12);
      expect(output.metrics?.skippedComparisons).toBe(24);
      expect(output.metrics?.unevaluatedCandidateCount).toBe(24);
      expect(output.metrics?.isBudgetExhausted).toBe(true);

      // Verify diagnostics captured skipped comparisons
      const skippedDiags = stage.diagnostics.filter((d) =>
        d.divergenceNotesSnippet.includes('budget limit'),
      );
      expect(skippedDiags.length).toBe(24);
    });

    it('prioritizes primary lineage sources over non-lineage sources', async () => {
      const claimId = crypto.randomUUID();
      const claim: AtomicClaim = {
        id: claimId,
        documentId: crypto.randomUUID(),
        claimText: 'Fleming discovered penicillin in 1928.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };

      const snapshots = new Map<string, string>();
      const sources: EvidenceSource[] = [
        {
          id: 'src-non-lineage-academic',
          url: 'https://nature.com/articles/penicillin',
          title: 'Nature Penicillin Paper',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'a'.repeat(64),
          trustTier: 'PEER_REVIEWED_ACADEMIC', // High trust tier, but not lineage
          discoveredForClaimIds: ['other-claim'],
        },
        {
          id: 'src-lineage-unverified',
          url: 'https://example.com/fleming',
          title: 'Fleming Discovery Notes',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'b'.repeat(64),
          trustTier: 'UNKNOWN_UNVERIFIED', // Low trust tier, but discovered for this claim!
          discoveredForClaimIds: [claimId],
        },
      ];

      snapshots.set('src-non-lineage-academic', 'Scientific discussion of penicillin.');
      snapshots.set('src-lineage-unverified', 'Fleming discovered penicillin in September 1928.');

      const scheduledOrder: string[] = [];
      const mockLLM = new MockLLMProvider({
        structuredHandler: (_prompt) => {
          // Record which source was called
          for (const s of sources) {
            if (_prompt.includes(s.url)) {
              scheduledOrder.push(s.id);
            }
          }
          return { stance: 'INSUFFICIENT', divergenceNotes: 'Evaluated' };
        },
      });

      // Budget capped at 1 comparison: only the highest priority source should be evaluated!
      const stage = new ClaimSourceComparisonStage(mockLLM, snapshots, {
        concurrency: 1,
        maxComparisonsPerClaim: 1,
      });

      await stage.executeStage({ claims: [claim], sources });

      expect(scheduledOrder).toEqual(['src-lineage-unverified']);
    });

    it('evaluates sources even with zero lexical keyword overlap if budget permits', async () => {
      const claim: AtomicClaim = {
        id: crypto.randomUUID(),
        documentId: crypto.randomUUID(),
        claimText: 'A mysterious event happened in 1908.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };

      const snapshots = new Map<string, string>([
        ['src-unrelated-words', 'Tunguska explosion devastated Siberian forest.'],
      ]);

      const sources: EvidenceSource[] = [
        {
          id: 'src-unrelated-words',
          url: 'https://science.org/tunguska',
          title: 'Siberian Explosion Report',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'c'.repeat(64),
          trustTier: 'PEER_REVIEWED_ACADEMIC',
        },
      ];

      let evaluated = false;
      const mockLLM = new MockLLMProvider({
        structuredHandler: () => {
          evaluated = true;
          return { stance: 'INSUFFICIENT', divergenceNotes: 'Evaluated non-keyword source' };
        },
      });

      const stage = new ClaimSourceComparisonStage(mockLLM, snapshots, {
        maxComparisonsPerClaim: 4,
      });

      const output = await stage.executeStage({ claims: [claim], sources });

      expect(evaluated).toBe(true);
      expect(output.metrics).toBeDefined();
      expect(output.metrics?.attemptedComparisons).toBe(1);
      expect(output.metrics?.skippedComparisons).toBe(0);
    });

    it('enforces domain diversity: caps same hostname at 2 per claim when alternatives exist', async () => {
      const claim: AtomicClaim = {
        id: crypto.randomUUID(),
        documentId: crypto.randomUUID(),
        claimText: 'Historical events of maritime navigation.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };

      const snapshots = new Map<string, string>();
      const sources: EvidenceSource[] = [
        // 4 Wikipedia sources with matching keywords
        {
          id: 'wiki-1',
          url: 'https://en.wikipedia.org/wiki/Maritime_1',
          title: 'Maritime Navigation 1',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '1'.repeat(64),
          trustTier: 'UNKNOWN_UNVERIFIED',
        },
        {
          id: 'wiki-2',
          url: 'https://en.wikipedia.org/wiki/Maritime_2',
          title: 'Maritime Navigation 2',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '2'.repeat(64),
        },
        {
          id: 'wiki-3',
          url: 'https://en.wikipedia.org/wiki/Maritime_3',
          title: 'Maritime Navigation 3',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '3'.repeat(64),
        },
        {
          id: 'wiki-4',
          url: 'https://en.wikipedia.org/wiki/Maritime_4',
          title: 'Maritime Navigation 4',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '4'.repeat(64),
        },
        // 1 BBC source
        {
          id: 'bbc-1',
          url: 'https://www.bbc.com/news/maritime',
          title: 'Maritime Navigation BBC',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '5'.repeat(64),
          trustTier: 'REPUTABLE_NEWS_AGENCY',
        },
        // 1 RMG official source
        {
          id: 'rmg-1',
          url: 'https://rmg.co.uk/maritime-history',
          title: 'Maritime Navigation RMG',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: '6'.repeat(64),
          trustTier: 'PRIMARY_OFFICIAL',
        },
      ];

      for (const s of sources) {
        snapshots.set(s.id, 'Detailed content on maritime navigation historical events.');
      }

      const evaluatedSourceIds: string[] = [];
      const mockLLM = new MockLLMProvider({
        structuredHandler: (_prompt) => {
          for (const s of sources) {
            if (_prompt.includes(s.url)) {
              evaluatedSourceIds.push(s.id);
            }
          }
          return { stance: 'INSUFFICIENT', divergenceNotes: 'Evaluated' };
        },
      });

      const stage = new ClaimSourceComparisonStage(mockLLM, snapshots, {
        concurrency: 1,
        maxComparisonsPerClaim: 4,
      });

      await stage.executeStage({ claims: [claim], sources });

      expect(evaluatedSourceIds).toHaveLength(4);
      // rmg-1 (PRIMARY_OFFICIAL) and bbc-1 (REPUTABLE_NEWS_AGENCY) must be included!
      expect(evaluatedSourceIds).toContain('rmg-1');
      expect(evaluatedSourceIds).toContain('bbc-1');
      // Wikipedia sources must be capped at 2
      const wikiEvaluated = evaluatedSourceIds.filter((id) => id.startsWith('wiki-'));
      expect(wikiEvaluated).toHaveLength(2);
    });

    it('does NOT stop on first supporting evidence; evaluates all scheduled comparisons to retain contradictory evidence', async () => {
      const claim: AtomicClaim = {
        id: crypto.randomUUID(),
        documentId: crypto.randomUUID(),
        claimText: 'All passengers aboard the Titanic survived.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'USER_INPUT',
      };

      const source1Text = 'A sensational rumor claimed that all passengers aboard survived.';
      const source2Text =
        'More than 1,500 passengers and crew perished when the Titanic sank in 1912.';

      const snapshots = new Map<string, string>([
        ['src-erroneous-support', source1Text],
        ['src-authoritative-contradiction', source2Text],
      ]);

      const sources: EvidenceSource[] = [
        {
          id: 'src-erroneous-support',
          url: 'https://example.com/early-telegram',
          title: 'Early Erroneous Telegram',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'a'.repeat(64),
          trustTier: 'UNKNOWN_UNVERIFIED',
          discoveredForClaimIds: [claim.id],
        },
        {
          id: 'src-authoritative-contradiction',
          url: 'https://www.rmg.co.uk/titanic-casualties',
          title: 'RMG Titanic Casualties Record',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'b'.repeat(64),
          trustTier: 'PRIMARY_OFFICIAL',
          discoveredForClaimIds: [claim.id],
        },
      ];

      const mockLLM = new MockLLMProvider({
        structuredHandler: (_prompt) => {
          if (_prompt.includes('early-telegram')) {
            return {
              proposedQuote: 'all passengers aboard survived',
              stance: 'SUPPORTS',
              relevance: 'DIRECTLY_RELEVANT',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'EQUIVALENT',
              temporalAlignment: 'EXACT_OR_CONTAINED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
              quoteSubstantiatesStance: true,
              divergenceNotes: 'Early erroneous report claimed full survival.',
            };
          } else {
            return {
              proposedQuote:
                'More than 1,500 passengers and crew perished when the Titanic sank in 1912.',
              stance: 'CONTRADICTS',
              relevance: 'DIRECTLY_RELEVANT',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'MUTUALLY_EXCLUSIVE',
              temporalAlignment: 'EXACT_OR_CONTAINED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
              quoteSubstantiatesStance: true,
              divergenceNotes: 'Official records confirm over 1,500 perished.',
            };
          }
        },
      });

      const stage = new ClaimSourceComparisonStage(mockLLM, snapshots, {
        concurrency: 1,
        maxComparisonsPerClaim: 4,
      });

      const output = await stage.executeStage({ claims: [claim], sources });

      expect(output.comparisons).toHaveLength(2);
      const stances = output.comparisons.map((c) => c.semanticStance);
      // Crucial: Both SUPPORTS and CONTRADICTS were captured!
      expect(stances).toContain('SUPPORTS');
      expect(stances).toContain('CONTRADICTS');
    });
  });

  describe('Pipeline Integration & Coverage Reporting', () => {
    it('appends budget coverage notice to uncertaintyNotes when comparisons are omitted', async () => {
      const mockLLM = new MockLLMProvider({
        structuredHandler: (_prompt) => {
          if (
            _prompt.includes('verifiable factual claims') ||
            _prompt.includes('claims extraction analyst')
          ) {
            return {
              claims: [
                {
                  claimText: 'The Titanic was equipped with 20 lifeboats.',
                },
              ],
            };
          }
          if (_prompt.includes('forensic evidence comparison')) {
            return {
              proposedQuote: 'Titanic was equipped with 20 lifeboats',
              stance: 'SUPPORTS',
              relevance: 'DIRECTLY_RELEVANT',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'EQUIVALENT',
              temporalAlignment: 'EXACT_OR_CONTAINED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
              quoteSubstantiatesStance: true,
              divergenceNotes: 'Confirmed 20 lifeboats',
            };
          }
          return {};
        },
      });

      // Search provider returns 6 URLs
      const mockSearch = new MockSearchProvider({
        defaultResults: [
          { url: 'https://rmg.co.uk/t1', title: 'RMG 1', snippet: 'Titanic 1' },
          { url: 'https://rmg.co.uk/t2', title: 'RMG 2', snippet: 'Titanic 2' },
          { url: 'https://rmg.co.uk/t3', title: 'RMG 3', snippet: 'Titanic 3' },
          { url: 'https://bbc.co.uk/t4', title: 'BBC 4', snippet: 'Titanic 4' },
          { url: 'https://bbc.co.uk/t5', title: 'BBC 5', snippet: 'Titanic 5' },
          { url: 'https://si.edu/t6', title: 'SI 6', snippet: 'Titanic 6' },
        ],
      });

      const mockFetch = new MockContentFetchProvider({
        fetchHandler: async (url: string) => ({
          url,
          status: 200,
          contentType: 'text/html',
          body: 'Titanic was equipped with 20 lifeboats on its voyage.',
          sha256: 'a'.repeat(64),
          retrievedAt: new Date().toISOString(),
        }),
      });

      // Budget per claim set to 2
      const pipeline = new InvestigationPipeline({
        llmProvider: mockLLM,
        searchProvider: mockSearch,
        fetchProvider: mockFetch,
        maxCandidatesPerClaim: 6,
        maxComparisonsPerClaim: 2,
      });

      const result = await pipeline.runInvestigation('The Titanic was equipped with 20 lifeboats.');

      expect(result.comparisonMetrics?.attemptedComparisons).toBe(2);
      expect(result.comparisonMetrics?.skippedComparisons).toBe(4);
      expect(result.comparisonMetrics?.isBudgetExhausted).toBe(true);

      expect(result.report.uncertaintyNotes).toBeDefined();
      expect(result.report.uncertaintyNotes).toContain(
        'Coverage notice: 4 candidate comparison(s) were omitted due to budget constraints',
      );
    });

    it('throws error when all comparisons fail due to upstream provider errors', async () => {
      const mockLLM = new MockLLMProvider({
        structuredHandler: (_prompt) => {
          if (_prompt.includes('forensic evidence comparison')) {
            throw new Error('503 Service Unavailable: High demand spike');
          }
          if (
            _prompt.includes('verifiable factual claims') ||
            _prompt.includes('claims extraction analyst')
          ) {
            return {
              claims: [{ claimText: 'Test claim' }],
            };
          }
          return {};
        },
      });

      const pipeline = new InvestigationPipeline({
        llmProvider: mockLLM,
        searchProvider: new MockSearchProvider({
          defaultResults: [{ url: 'https://example.com/test', title: 'Test', snippet: 'Test' }],
        }),
        fetchProvider: new MockContentFetchProvider({
          fetchHandler: async (url: string) => ({
            url,
            status: 200,
            contentType: 'text/html',
            body: 'Some text from test source.',
            sha256: 'b'.repeat(64),
            retrievedAt: new Date().toISOString(),
          }),
        }),
      });

      await expect(pipeline.runInvestigation('Test statement')).rejects.toThrow(
        /All 1 evidence comparison\(s\) failed due to upstream AI provider errors/,
      );
    });
  });
});
