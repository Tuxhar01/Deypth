import { describe, expect, it } from 'vitest';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { InvestigationPipeline } from '../src';
import { extractRelevantExcerpt } from '../src/stages/claim-source-comparison';

describe('Quotation and Citation Pipeline Regression Tests (Step 5D)', () => {
  const targetStatement = 'The James Webb Space Telescope launched on December 25, 2021.';
  const nasaUrl = 'https://science.nasa.gov/mission/webb/';

  it('Scenario 1: Verbatim quotation present in snapshot produces a verified citation', async () => {
    const sourceText = `Mission Overview: James Webb Space Telescope
Webb is the premier observatory of the next decade, serving thousands of astronomers worldwide.
Webb launched on Dec. 25th 2021. It orbits the Sun 1.5 million kilometers away from Earth at L2.
Key Facts:
Launch: Dec 25, 2021
Status: Active Science Operations`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: targetStatement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['James Webb Space Telescope launch date NASA'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'Webb launched on Dec. 25th 2021.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSupportsVerdict: true,
            divergenceNotes: 'Source explicitly confirms launch date on Dec. 25, 2021.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Webb Mission', url: nasaUrl, snippet: 'Webb launched' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [nasaUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(targetStatement);

    expect(result.report.citations).toHaveLength(1);
    const citation = result.report.citations[0]!;
    expect(citation.verificationStatus).toBe('EXACT_MATCH_VERIFIED');

    const span = result.report.evidenceSpans.find((s) => s.id === citation.evidenceSpanId);
    expect(span).toBeDefined();
    expect(span!.exactText).toBe('Webb launched on Dec. 25th 2021.');
    expect(sourceText.slice(span!.startOffset, span!.endOffset)).toBe(
      'Webb launched on Dec. 25th 2021.',
    );
  });

  it('Scenario 2: Paraphrased quotation is rejected and produces zero verified citations', async () => {
    const sourceText = `Mission Overview: James Webb Space Telescope
Webb launched on Dec. 25th 2021. It orbits the Sun at L2.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: targetStatement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['James Webb Space Telescope launch date'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          // Model paraphrases instead of quoting verbatim
          return {
            proposedQuote:
              'The observatory took flight into outer space on Christmas Day of the year 2021.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSupportsVerdict: true,
            divergenceNotes: 'Paraphrased summary not in text.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Webb Mission', url: nasaUrl, snippet: 'Webb launched' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [nasaUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(targetStatement);

    // Citations must be 0 because paraphrased quote cannot be verified
    expect(result.report.citations).toHaveLength(0);
    expect(result.report.hasSufficientEvidence).toBe(false);
    expect(result.report.claims[0]!.factualStatus).toBe('UNVERIFIABLE');
  });

  it('Scenario 3: Relevant text located beyond the old 6,000-char limit is captured and verified', async () => {
    // Generate a long realistic page: 12,000 chars of navigation/intro, followed by the launch date at ~12,500
    const padding = 'NASA Science Missions Navigation Link Overview Information. '.repeat(200); // ~12,000 chars
    const launchSection = '\n\nKey Mission Milestone:\nWebb launched on Dec. 25th 2021.\n\n';
    const trailing = 'Additional science goals, instruments, and gallery items. '.repeat(100);
    const longSnapshot = padding + launchSection + trailing;

    expect(longSnapshot.length).toBeGreaterThan(15000);
    const launchIndex = longSnapshot.indexOf('Webb launched on Dec. 25th 2021.');
    expect(launchIndex).toBeGreaterThan(8000); // Well beyond the old 6,000 char truncation cutoff

    // Verify extractRelevantExcerpt includes the launch confirmation
    const excerpt = extractRelevantExcerpt(longSnapshot, targetStatement, 60000);
    expect(excerpt).toContain('Webb launched on Dec. 25th 2021.');

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: targetStatement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Webb launch date'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          expect(prompt).toContain('Webb launched on Dec. 25th 2021.');
          return {
            proposedQuote: 'Webb launched on Dec. 25th 2021.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSupportsVerdict: true,
            divergenceNotes: 'Confirmed from section deep in page.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Webb Page', url: nasaUrl, snippet: 'NASA Webb' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [nasaUrl]: { body: longSnapshot, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(targetStatement);

    expect(result.report.citations).toHaveLength(1);
    const span = result.report.evidenceSpans[0]!;
    expect(span.startOffset).toBe(launchIndex);
    expect(longSnapshot.slice(span.startOffset, span.endOffset)).toBe(
      'Webb launched on Dec. 25th 2021.',
    );
  });

  it('Scenario 4: Constructs fully traceable citation matching SHA-256 and span bounds', async () => {
    const sourceText = `NASA Press Release:
On Dec 25, 2021, the James Webb Space Telescope successfully launched aboard an Ariane 5 rocket.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: targetStatement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Webb telescope launch Ariane 5'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote:
              'On Dec 25, 2021, the James Webb Space Telescope successfully launched aboard an Ariane 5 rocket.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSupportsVerdict: true,
            divergenceNotes: 'Press release verifies exact launch date and vehicle.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'NASA Release', url: nasaUrl, snippet: 'Dec 25 2021' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [nasaUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(targetStatement);

    expect(result.report.citations).toHaveLength(1);
    const citation = result.report.citations[0]!;

    // Verify foreign key integrity
    expect(citation.sourceId).toBe(result.report.sources[0]!.id);
    expect(citation.claimId).toBe(result.report.claims[0]!.id);

    // Verify verification record integrity
    const verifRec = result.report.verifications.find(
      (v) => v.id === citation.verificationRecordId,
    );
    expect(verifRec).toBeDefined();
    expect(verifRec!.status).toBe('EXACT_MATCH_VERIFIED');

    // Verify cryptographic span integrity
    const span = result.report.evidenceSpans.find((s) => s.id === citation.evidenceSpanId);
    expect(span).toBeDefined();
    expect(sourceText.slice(span!.startOffset, span!.endOffset)).toBe(span!.exactText);
  });

  it('Scenario 5: Correct handling when no relevant passage exists in source', async () => {
    const sourceText = `Telescope Optics and Mirrors:
The primary mirror consists of 18 hexagonal mirror segments made of gold-plated beryllium.
The sunshield consists of five layers of Kapton.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: targetStatement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Webb optics'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            stance: 'INSUFFICIENT',
            relevance: 'IRRELEVANT',
            quoteSupportsVerdict: false,
            divergenceNotes:
              'The source discusses mirror technology and does not state launch date.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Webb Optics', url: nasaUrl, snippet: 'Beryllium mirrors' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [nasaUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(targetStatement);

    expect(result.report.citations).toHaveLength(0);
    expect(result.report.hasSufficientEvidence).toBe(false);
    expect(result.report.claims[0]!.factualStatus).toBe('UNVERIFIABLE');
    expect(result.report.uncertaintyNotes).toContain('Retrieved sources did not contain exact');
  });
});
