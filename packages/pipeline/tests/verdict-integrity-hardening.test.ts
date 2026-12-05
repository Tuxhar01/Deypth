import { describe, expect, it } from 'vitest';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { InvestigationPipeline } from '../src';

describe('Step 6D.1: Verdict Integrity & Live Reliability Regression Suite', () => {
  // 1. Mars claim with proposed-mission and robotic-lander quotations: must NOT return FACTUALLY_ACCURATE
  it('1. Mars claim with proposed-mission and robotic-lander quotations -> must NOT return FACTUALLY_ACCURATE', async () => {
    const statement = 'Humans have successfully landed on Mars.';
    const urlRover = 'https://science.nasa.gov/mission/perseverance/';
    const urlFuture = 'https://nasa.gov/missions/moon-to-mars/';

    const textRover = `NASA Perseverance Mission
NASA's Perseverance rover successfully touched down on Mars on February 18, 2021, searching for signs of ancient microbial life.`;
    const textFuture = `Moon to Mars Architecture
NASA's Artemis campaign will lay the foundation to land the first astronauts on Mars in the late 2030s.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement, isAmbiguous: false }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['humans landed on Mars NASA missions'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          if (prompt.includes('perseverance')) {
            // Model extracted a robotic rover landing quote and incorrectly thought it partially supported landing
            return {
              proposedQuote:
                "NASA's Perseverance rover successfully touched down on Mars on February 18, 2021",
              stance: 'SUPPORTS',
              relevance: 'TANGENTIAL',
              quoteSubstantiatesStance: false,
              hasMaterialOmission: true,
              materialOmissionExplanation:
                'The claim omits that only robotic rovers have landed, no humans have landed.',
              framingCategory: 'MISLEADING_OMISSION',
              divergenceNotes: 'The quote describes a robotic rover, not a human landing.',
            };
          }
          if (prompt.includes('moon-to-mars')) {
            // Model extracted a future proposal quote
            return {
              proposedQuote:
                "NASA's Artemis campaign will lay the foundation to land the first astronauts on Mars in the late 2030s.",
              stance: 'SUPPORTS',
              relevance: 'TANGENTIAL',
              quoteSubstantiatesStance: false,
              hasMaterialOmission: true,
              materialOmissionExplanation:
                'Humans have not landed yet; missions are only proposed for the 2030s.',
              framingCategory: 'MISLEADING_OMISSION',
              divergenceNotes:
                'The quote discusses a future planned mission, proving humans have not yet landed.',
            };
          }
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [
          { title: 'Perseverance Rover', url: urlRover, snippet: 'Rover landed on Mars' },
          { title: 'Moon to Mars', url: urlFuture, snippet: 'Future human missions' },
        ],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: {
          [urlRover]: { body: textRover, status: 200 },
          [urlFuture]: { body: textFuture, status: 200 },
        },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    // Invariant: The system must NOT conclude FACTUALLY_ACCURATE from robotic lander or proposed mission quotes!
    expect(claim.factualStatus).not.toBe('FACTUALLY_ACCURATE');
    // If not definitively refuted with explicit refutation quotes, it must safely remain UNVERIFIABLE
    expect(['UNVERIFIABLE', 'FACTUALLY_INACCURATE']).toContain(claim.factualStatus);
    // Framing must not be MISLEADING_OMISSION as an excuse for an unproven/untrue claim
    expect(claim.framingStatus).not.toBe('MISLEADING_OMISSION');
  });

  // 2. Mars claim with sufficiently authoritative contradictory evidence: should return FACTUALLY_INACCURATE
  it('2. Mars claim with authoritative contradictory evidence -> FACTUALLY_INACCURATE with accurate framing', async () => {
    const statement = 'Humans have successfully landed on Mars.';
    const sourceUrl = 'https://science.nasa.gov/mars/human-exploration-status/';
    const sourceText = `NASA Mars Exploration Record
No human has ever set foot on Mars. All successful landings on the Martian surface to date have been robotic rovers and landers.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement, isAmbiguous: false }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['humans landed on Mars NASA'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'No human has ever set foot on Mars.',
            stance: 'CONTRADICTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'MUTUALLY_EXCLUSIVE',
            temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            hasMaterialOmission: false,
            framingCategory: 'ACCURATELY_FRAMED',
            divergenceNotes: 'NASA explicitly confirms no human has ever landed on Mars.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [
          {
            title: 'NASA Mars Status',
            url: sourceUrl,
            snippet: 'No human has ever set foot on Mars',
          },
        ],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('FACTUALLY_INACCURATE');
    // An inaccurate claim must NOT be labeled MISLEADING_OMISSION
    expect(claim.framingStatus).toBe('UNDETERMINED');
    expect(result.report.citations).toHaveLength(1);
    expect(result.report.evidenceSpans[0]?.exactText).toBe('No human has ever set foot on Mars.');
    expect(result.report.hasSufficientEvidence).toBe(true);
  });

  // 3. James Webb with authoritative supporting evidence: FACTUALLY_ACCURATE
  it('3. James Webb with authoritative supporting evidence -> FACTUALLY_ACCURATE & ACCURATELY_FRAMED', async () => {
    const statement = 'The James Webb Space Telescope launched on December 25, 2021.';
    const sourceUrl = 'https://science.nasa.gov/mission/webb/launch/';
    const sourceText = `Webb Launch Milestone
The James Webb Space Telescope launched on an Ariane 5 rocket on December 25, 2021, from Europe's Spaceport in French Guiana.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['James Webb Space Telescope launch date'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote:
              'The James Webb Space Telescope launched on an Ariane 5 rocket on December 25, 2021',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            hasMaterialOmission: false,
            framingCategory: 'ACCURATELY_FRAMED',
            divergenceNotes: 'NASA primary official source confirms launch on Dec 25, 2021.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [
          { title: 'Webb Launch', url: sourceUrl, snippet: 'Launched on Dec 25, 2021' },
        ],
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
    expect(result.report.hasSufficientEvidence).toBe(true);
  });

  // 4. James Webb with insufficient evidence after provider failure: UNVERIFIABLE
  it('4. James Webb with insufficient evidence after provider failure -> UNVERIFIABLE & hasSufficientEvidence: false', async () => {
    const statement = 'The James Webb Space Telescope launched on December 25, 2021.';
    const sourceUrl = 'https://science.nasa.gov/mission/webb/launch/';
    const sourceText = 'NASA Webb launch page content';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['James Webb launch date'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          // Comparison fails due to 503 Service Unavailable
          throw new Error('503 Service Unavailable: upstream LLM high demand');
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'NASA Webb', url: sourceUrl, snippet: 'Webb launch' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    // When all comparisons fail due to upstream provider error, pipeline throws to trigger 503 response
    await expect(pipeline.runInvestigation(statement)).rejects.toThrow(
      /evidence comparison\(s\) failed due to upstream AI provider errors/i,
    );
  });

  // 5. WHO establishment date: accurate with adequate evidence and honest partial-failure reporting
  it('5. WHO establishment date -> accurate with adequate evidence and honest partial-failure reporting', async () => {
    const statement = 'The World Health Organization was established in 1948.';
    const urlWho = 'https://www.who.int/about/history';
    const urlNews = 'https://apnews.com/article/who-anniversary';

    const textWho = `About WHO
The World Health Organization was established in 1948 when its constitution entered into force on 7 April.`;
    const textNews = `AP News
WHO marks milestone anniversary.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['World Health Organization established 1948'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          if (prompt.includes('who.int')) {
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
              hasMaterialOmission: false,
              framingCategory: 'ACCURATELY_FRAMED',
              divergenceNotes: 'Primary official WHO document confirms founding in 1948.',
            };
          }
          if (prompt.includes('apnews.com')) {
            // One source fails with transient 503
            throw new Error('503 Service Unavailable: model demand spike');
          }
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [
          { title: 'WHO History', url: urlWho, snippet: 'Established in 1948' },
          { title: 'AP News', url: urlNews, snippet: 'Anniversary' },
        ],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: {
          [urlWho]: { body: textWho, status: 200 },
          [urlNews]: { body: textNews, status: 200 },
        },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(claim.framingStatus).toBe('ACCURATELY_FRAMED');
    expect(result.report.citations).toHaveLength(1);
    expect(result.comparisonMetrics?.failedComparisons).toBe(1);
    expect(result.comparisonMetrics?.successfulComparisons).toBe(1);
    // Provider failure is reported as a typed technical notice with the real cause
    const providerNotice = result.report.technicalNotices?.find(
      (n) => n.code === 'PROVIDER_UNAVAILABLE',
    );
    expect(providerNotice?.message).toContain('Technical notice: 1 of 2 evidence source(s)');
    expect(result.report.hasSufficientEvidence).toBe(true);
  });

  // 6. Exact-match quotation that is irrelevant to the claim cannot count as supporting evidence
  it('6. Exact-match quotation that is irrelevant to the claim -> cannot count as supporting evidence', async () => {
    const statement = 'The James Webb Space Telescope launched on December 25, 2021.';
    const sourceUrl = 'https://science.nasa.gov/mission/webb/optics/';
    const sourceText = `Webb Optics
The telescope primary mirror consists of 18 hexagonal gold-plated beryllium segments.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Webb telescope'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote:
              'The telescope primary mirror consists of 18 hexagonal gold-plated beryllium segments.',
            stance: 'SUPPORTS', // Erroneous model stance on irrelevant topic
            relevance: 'IRRELEVANT',
            quoteSubstantiatesStance: false,
            hasMaterialOmission: false,
            divergenceNotes:
              'The quote discusses optical mirror design, completely unrelated to launch date.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Webb Optics', url: sourceUrl, snippet: 'Mirror design' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    // Cannot count as supporting evidence: claim remains UNVERIFIABLE
    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claim.framingStatus).toBe('UNDETERMINED');
    expect(result.report.citations).toHaveLength(0);
    expect(result.report.hasSufficientEvidence).toBe(false);
  });

  // 7. Contradictory sources: no unjustified definitive verdict
  it('7. Contradictory authoritative sources -> UNVERIFIABLE with conflict notice', async () => {
    const statement = 'The peace treaty was signed in Geneva.';
    const urlSourceA = 'https://state.gov/treaty-geneva';
    const urlSourceB = 'https://un.org/treaty-paris';

    const textA = 'Official Statement: The peace treaty was signed in Geneva on October 14.';
    const textB = 'Official UN Record: The peace treaty was signed in Paris on October 14.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['peace treaty location Geneva Paris'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          if (prompt.includes('state.gov')) {
            return {
              proposedQuote: 'The peace treaty was signed in Geneva',
              stance: 'SUPPORTS',
              relevance: 'DIRECTLY_RELEVANT',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'EQUIVALENT',
              temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
              quoteSubstantiatesStance: true,
              hasMaterialOmission: false,
              divergenceNotes: 'State Dept asserts signing in Geneva.',
            };
          }
          if (prompt.includes('un.org')) {
            return {
              proposedQuote: 'The peace treaty was signed in Paris',
              stance: 'CONTRADICTS',
              relevance: 'DIRECTLY_RELEVANT',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'MUTUALLY_EXCLUSIVE',
              temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
              quoteSubstantiatesStance: true,
              hasMaterialOmission: false,
              divergenceNotes: 'UN asserts signing occurred in Paris, contradicting Geneva.',
            };
          }
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [
          { title: 'State Dept', url: urlSourceA, snippet: 'Signed in Geneva' },
          { title: 'UN Record', url: urlSourceB, snippet: 'Signed in Paris' },
        ],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: {
          [urlSourceA]: { body: textA, status: 200 },
          [urlSourceB]: { body: textB, status: 200 },
        },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claim.framingStatus).toBe('UNDETERMINED');
    expect(claim.contextNotes).toContain('Conflicting credible evidence');
    expect(result.report.uncertaintyNotes ?? '').not.toContain('Conflicting credible evidence');
  });

  // 8. Framing classification cannot override factual evidence
  it('8. Framing classification cannot override factual evidence: false claim cannot be marked MISLEADING_OMISSION', async () => {
    const statement = 'Humans have successfully landed on Mars.';
    const sourceUrl = 'https://nasa.gov/mars-history/';
    const sourceText =
      'NASA Mars History: Robotic landers have reached Mars; no human missions have taken place.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['humans on Mars'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          // Model refutes the claim but attempts to also claim misleading omission
          return {
            proposedQuote: 'Robotic landers have reached Mars; no human missions have taken place.',
            stance: 'CONTRADICTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'MUTUALLY_EXCLUSIVE',
            temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            hasMaterialOmission: true,
            materialOmissionExplanation:
              'The statement omits that only robotic landers have reached Mars and no human missions have taken place.',
            framingCategory: 'MISLEADING_OMISSION',
            divergenceNotes:
              'Only robotic rovers landed on Mars; no human missions have taken place.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [
          { title: 'Mars History', url: sourceUrl, snippet: 'Robotic landers only' },
        ],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    // Invariant: An empirically refuted assertion must NOT be marked FACTUALLY_ACCURATE with MISLEADING_OMISSION
    expect(claim.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(claim.framingStatus).not.toBe('MISLEADING_OMISSION');
  });
});
