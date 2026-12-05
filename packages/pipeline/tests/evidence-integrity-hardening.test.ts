import { describe, expect, it } from 'vitest';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { InvestigationPipeline } from '../src';
import { ClaimSourceComparisonStage } from '../src/stages/claim-source-comparison';
import { SourceQualityAnalysisStage } from '../src/stages/source-quality-analysis';

describe('Phase 2A: Evidence Integrity Hardening Regression Suite', () => {
  // -------------------------------------------------------------------------
  // 1. Missing substantiation flag fallback to false
  // -------------------------------------------------------------------------
  it('1. Missing quoteSubstantiatesStance fallback defaults to false (fail-safe)', async () => {
    const statement = 'The Eiffel Tower is located in Paris, France.';
    const sourceUrl = 'https://en.wikipedia.org/wiki/Eiffel_Tower';
    const sourceText = 'The Eiffel Tower is located in Paris, France, on the Champ de Mars.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement, quoteInInput: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Eiffel Tower Paris location'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          // LLM omits quoteSubstantiatesStance and quoteSupportsVerdict
          return {
            proposedQuote: 'The Eiffel Tower is located in Paris, France',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            // Notice: quoteSubstantiatesStance is undefined!
            divergenceNotes: 'Mentions Paris location.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Eiffel Tower', url: sourceUrl, snippet: 'Paris' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    // Fails closed to UNVERIFIABLE because quoteSubstantiatesStance was omitted and defaults to false
    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claim.framingStatus).toBe('UNDETERMINED');
    expect(result.report.citations).toHaveLength(0);
    expect(result.report.hasSufficientEvidence).toBe(false);
  });

  // -------------------------------------------------------------------------
  // 2. Composite quotation with only one matching fragment rejected
  // -------------------------------------------------------------------------
  it('2. findSpanInSnapshot rejects composite quotations where only a single fragment exists', () => {
    const stage = new ClaimSourceComparisonStage(
      new MockLLMProvider(),
      new Map([['src-1', 'Snapshot text']]),
    );

    const snapshot = `NASA Mars Exploration Program.
NASA's Perseverance rover successfully touched down on Mars on February 18, 2021.
Missions so far have conducted surface science operations.`;

    // Composite quotation: sentence 1 exists in snapshot, sentence 2 was fabricated/hallucinated
    const compositeQuote =
      "NASA's Perseverance rover successfully touched down on Mars on February 18, 2021. Humans have landed on Mars.";

    const span = stage.findSpanInSnapshot('src-1', snapshot, compositeQuote);

    // Invariant: An arbitrary 10-char matching sentence must NOT be certified as matching the candidate quote!
    expect(span).toBeNull();
  });

  // -------------------------------------------------------------------------
  // 3. Unknown .org domain treated conservatively (not authoritative)
  // -------------------------------------------------------------------------
  it('3. Unknown .org domain is classified as UNKNOWN_UNVERIFIED and cannot certify factual accuracy', async () => {
    const qualityStage = new SourceQualityAnalysisStage();
    const source = {
      id: 'src-unknown-org',
      url: 'https://www.conspiracy-history-archive.org/ancient-pyramids',
      title: 'Conspiracy History Archive',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: 'a'.repeat(64),
    };

    const output = await qualityStage.executeStage({ sources: [source] });
    const classified = output.qualityClassifications[0]!;

    // Must NOT be classified as SECONDARY_REPORTING with editorial oversight
    expect(classified.trustTier).toBe('UNKNOWN_UNVERIFIED');
    expect(classified.domainVerification).toBe('UNVERIFIED_THIRD_PARTY');
    expect(classified.hasEditorialProcess).toBe(false);

    // End-to-end: unverified .org cannot certify claim as FACTUALLY_ACCURATE
    const statement = 'Ancient pyramids were built by extraterrestrials.';
    const sourceUrl = 'https://www.conspiracy-history-archive.org/ancient-pyramids';
    const sourceText =
      'Ancient pyramids were built by extraterrestrials without human involvement.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['pyramids aliens'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'Ancient pyramids were built by extraterrestrials',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            divergenceNotes: 'Source confirms extraterrestrial builders.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Archive', url: sourceUrl, snippet: 'Pyramids' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claim.framingStatus).toBe('UNDETERMINED');
    // The explanation belongs to the claim. It must not be promoted to the investigation level.
    expect(claim.contextNotes).toContain('solely from unverified');
    expect(claim.uncertaintyReasons?.map((r) => r.code)).toContain('INELIGIBLE_SOURCES_ONLY');
    expect(result.report.uncertaintyNotes ?? '').not.toContain('solely from unverified');
  });

  // -------------------------------------------------------------------------
  // 4. Rover quotation incorrectly used to refute a human landing claim
  // -------------------------------------------------------------------------
  it('4. Rover quotation without explicit refutation does NOT become contradictory evidence', async () => {
    const statement = 'Humans have successfully landed on Mars.';
    const sourceUrl = 'https://science.nasa.gov/mission/perseverance/';
    const sourceText = `Perseverance Mission Overview
NASA's Perseverance rover successfully touched down on Mars on February 18, 2021.
The mission is searching for signs of past microbial life.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['humans landed on Mars'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          // Model extracted a rover landing quote and thought it was SUPPORTS, but notes explain only rovers landed
          return {
            proposedQuote:
              "NASA's Perseverance rover successfully touched down on Mars on February 18, 2021.",
            stance: 'SUPPORTS',
            relevance: 'TANGENTIAL',
            quoteSubstantiatesStance: false,
            divergenceNotes:
              'The quote describes a robotic rover; humans have not landed on Mars, only robotic missions.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Perseverance', url: sourceUrl, snippet: 'Rover landing' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    // Fails safe to UNVERIFIABLE: The rover quote cannot be fabricated into a contradictory citation!
    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claim.framingStatus).toBe('UNDETERMINED');
    expect(result.report.citations).toHaveLength(0);
    expect(result.report.hasSufficientEvidence).toBe(false);
  });

  // -------------------------------------------------------------------------
  // 5. Legitimate exact quotation with primary-source support
  // -------------------------------------------------------------------------
  it('5. Legitimate exact quotation with primary-source support resolves to FACTUALLY_ACCURATE', async () => {
    const statement = 'The World Health Organization was established in 1948.';
    const sourceUrl = 'https://www.who.int/about';
    const sourceText = `About WHO
The World Health Organization was established in 1948 as the United Nations specialized agency for health.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement, quoteInInput: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['WHO established 1948'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'The World Health Organization was established in 1948',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            framingCategory: 'ACCURATELY_FRAMED',
            divergenceNotes: 'Primary official WHO record directly confirms establishment year.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'WHO About', url: sourceUrl, snippet: 'Established 1948' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(claim.framingStatus).toBe('ACCURATELY_FRAMED');
    expect(result.report.citations).toHaveLength(1);
    expect(result.report.citations[0]?.verificationStatus).toBe('EXACT_MATCH_VERIFIED');
    expect(result.report.hasSufficientEvidence).toBe(true);
  });

  // -------------------------------------------------------------------------
  // 6. arXiv classified as unreviewed preprints (not authoritative peer-reviewed)
  // -------------------------------------------------------------------------
  it('6. arXiv is classified as unreviewed preprint and cannot unilaterally certify factual truth', async () => {
    const qualityStage = new SourceQualityAnalysisStage();
    const source = {
      id: 'src-arxiv',
      url: 'https://arxiv.org/abs/2401.12345',
      title: 'arXiv Preprint',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: 'b'.repeat(64),
    };

    const output = await qualityStage.executeStage({ sources: [source] });
    const classified = output.qualityClassifications[0]!;

    // arXiv must NOT be classified as PEER_REVIEWED_ACADEMIC
    expect(classified.trustTier).toBe('SECONDARY_REPORTING');
    expect(classified.domainVerification).toBe('UNVERIFIED_THIRD_PARTY');
    expect(classified.hasEditorialProcess).toBe(false);

    // An unreviewed preprint alone cannot certify factual truth
    const statement = 'A novel room-temperature superconductor was synthesized in 2024.';
    const sourceUrl = 'https://arxiv.org/abs/2401.12345';
    const sourceText =
      'A novel room-temperature superconductor was synthesized in 2024 in laboratory trials.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['room temperature superconductor 2024'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'A novel room-temperature superconductor was synthesized in 2024',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            divergenceNotes: 'Preprint claims synthesis of superconductor.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'arXiv paper', url: sourceUrl, snippet: 'Superconductor' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    // Remains UNVERIFIABLE because unreviewed preprints lack peer-reviewed editorial authority
    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claim.framingStatus).toBe('UNDETERMINED');
  });
});
