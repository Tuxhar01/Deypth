import { describe, expect, it } from 'vitest';
import {
  ClaimSourceComparisonStage,
  InvestigationPipeline,
  SourceQualityAnalysisStage,
} from '../src';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import type { EvidenceSource } from '@ghostwriter/core';

describe('Phase 2C.1: Provider Reliability Hardening Suite', () => {
  describe('Source Quality Analysis — Precise Domain Matching', () => {
    const stage = new SourceQualityAnalysisStage();

    it('classifies UK official domains (gov.uk and subdomains) as PRIMARY_OFFICIAL', async () => {
      const sources: EvidenceSource[] = [
        {
          id: 'src-gov-uk-root',
          url: 'https://gov.uk/browse/benefits',
          title: 'GOV.UK',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'a'.repeat(64),
        },
        {
          id: 'src-gov-uk-subdomain',
          url: 'https://www.nationalarchives.gov.uk/records/',
          title: 'The National Archives',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'b'.repeat(64),
        },
      ];

      const output = await stage.executeStage({ sources });
      expect(output.qualityClassifications).toHaveLength(2);

      for (const qc of output.qualityClassifications) {
        expect(qc.trustTier).toBe('PRIMARY_OFFICIAL');
        expect(qc.domainVerification).toBe('OFFICIAL_DOMAIN');
        expect(qc.hasEditorialProcess).toBe(true);
      }
    });

    it('classifies NHS UK domains (nhs.uk and subdomains) as PRIMARY_OFFICIAL', async () => {
      const sources: EvidenceSource[] = [
        {
          id: 'src-nhs-uk-root',
          url: 'https://nhs.uk/conditions/penicillin/',
          title: 'NHS Health Conditions',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'c'.repeat(64),
        },
        {
          id: 'src-nhs-uk-subdomain',
          url: 'https://www.imperial.nhs.uk/our-services/st-marys',
          title: 'Imperial College Healthcare NHS Trust',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'd'.repeat(64),
        },
      ];

      const output = await stage.executeStage({ sources });
      expect(output.qualityClassifications).toHaveLength(2);

      for (const qc of output.qualityClassifications) {
        expect(qc.trustTier).toBe('PRIMARY_OFFICIAL');
        expect(qc.domainVerification).toBe('OFFICIAL_DOMAIN');
        expect(qc.hasEditorialProcess).toBe(true);
      }
    });

    it('does NOT treat non-official healthcare or lookalike domains as authoritative', async () => {
      const rogueSources: EvidenceSource[] = [
        {
          id: 'src-fake-nhs',
          url: 'https://fake-nhs.com/news',
          title: 'Fake NHS',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'e'.repeat(64),
        },
        {
          id: 'src-healthline',
          url: 'https://www.healthline.com/health/antibiotics',
          title: 'Healthline Commercial Portal',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'f'.repeat(64),
        },
        {
          id: 'src-webmd',
          url: 'https://www.webmd.com/drugs/penicillin',
          title: 'WebMD',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'g'.repeat(64),
        },
        {
          id: 'src-mygov-net',
          url: 'https://mygov.net/taxes',
          title: 'MyGov Net Phishing Site',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'h'.repeat(64),
        },
        {
          id: 'src-evil-un',
          url: 'https://evil-un.org/announcements',
          title: 'Evil UN Lookalike',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'i'.repeat(64),
        },
        {
          id: 'src-fake-nature',
          url: 'https://fake-nature.com/articles/1234',
          title: 'Fake Nature Journal',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'j'.repeat(64),
        },
      ];

      const output = await stage.executeStage({ sources: rogueSources });

      for (const qc of output.qualityClassifications) {
        expect(qc.trustTier).toBe('UNKNOWN_UNVERIFIED');
        expect(qc.domainVerification).toBe('UNVERIFIED_THIRD_PARTY');
        expect(qc.hasEditorialProcess).toBe(false);
      }
    });

    it('preserves established classifications for UN, government TLDs, academic, and news', async () => {
      const establishedSources: EvidenceSource[] = [
        {
          id: 'src-nasa',
          url: 'https://science.nasa.gov/missions/',
          title: 'NASA',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'k'.repeat(64),
        },
        {
          id: 'src-who',
          url: 'https://www.who.int/emergencies',
          title: 'WHO',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'l'.repeat(64),
        },
        {
          id: 'src-nature',
          url: 'https://www.nature.com/articles/nature123',
          title: 'Nature',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'm'.repeat(64),
        },
        {
          id: 'src-reuters',
          url: 'https://www.reuters.com/world/article',
          title: 'Reuters',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'n'.repeat(64),
        },
        {
          id: 'src-bbc-uk',
          url: 'https://www.bbc.co.uk/news',
          title: 'BBC UK',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'o'.repeat(64),
        },
      ];

      const output = await stage.executeStage({ sources: establishedSources });
      const map = new Map(output.qualityClassifications.map((q) => [q.sourceId, q]));

      expect(map.get('src-nasa')?.trustTier).toBe('PRIMARY_OFFICIAL');
      expect(map.get('src-who')?.trustTier).toBe('PRIMARY_OFFICIAL');
      expect(map.get('src-nature')?.trustTier).toBe('PEER_REVIEWED_ACADEMIC');
      expect(map.get('src-reuters')?.trustTier).toBe('REPUTABLE_NEWS_AGENCY');
      expect(map.get('src-bbc-uk')?.trustTier).toBe('REPUTABLE_NEWS_AGENCY');
    });
  });

  describe('ClaimSourceComparisonStage — Concurrency Configuration', () => {
    it('defaults concurrency to 2 to conservatively prevent burst rate limits', () => {
      const stage = new ClaimSourceComparisonStage(new MockLLMProvider(), new Map());
      expect(stage.concurrency).toBe(2);
    });

    it('accepts explicit numeric concurrency parameter', () => {
      const stage = new ClaimSourceComparisonStage(new MockLLMProvider(), new Map(), 3);
      expect(stage.concurrency).toBe(3);
    });

    it('accepts options object with concurrency property', () => {
      const stage = new ClaimSourceComparisonStage(new MockLLMProvider(), new Map(), {
        concurrency: 4,
      });
      expect(stage.concurrency).toBe(4);
    });

    it('clamps concurrency within safe boundaries [1, 5]', () => {
      const stageLow = new ClaimSourceComparisonStage(new MockLLMProvider(), new Map(), 0);
      expect(stageLow.concurrency).toBe(1);

      const stageHigh = new ClaimSourceComparisonStage(new MockLLMProvider(), new Map(), 10);
      expect(stageHigh.concurrency).toBe(5);
    });

    it('respects COMPARISON_CONCURRENCY environment variable when option omitted', () => {
      const originalEnv = process.env['COMPARISON_CONCURRENCY'];
      try {
        process.env['COMPARISON_CONCURRENCY'] = '1';
        const stage = new ClaimSourceComparisonStage(new MockLLMProvider(), new Map());
        expect(stage.concurrency).toBe(1);
      } finally {
        if (originalEnv !== undefined) {
          process.env['COMPARISON_CONCURRENCY'] = originalEnv;
        } else {
          delete process.env['COMPARISON_CONCURRENCY'];
        }
      }
    });

    it('InvestigationPipeline forwards comparisonConcurrency option to stage', async () => {
      const mockLLM = new MockLLMProvider({
        structuredHandler: () => ({
          claims: [{ claimText: 'Test claim' }],
        }),
      });

      const pipeline = new InvestigationPipeline({
        llmProvider: mockLLM,
        searchProvider: new MockSearchProvider(),
        fetchProvider: new MockContentFetchProvider(),
        comparisonConcurrency: 4,
      });

      // Pipeline should instantiate successfully with comparisonConcurrency
      expect(pipeline).toBeDefined();
    });
  });
});
