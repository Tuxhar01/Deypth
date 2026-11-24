import { describe, expect, it } from 'vitest';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { InvestigationPipeline } from '../src';

describe('Step 6D: Accuracy & Reliability Hardening Regression Suite', () => {
  // -------------------------------------------------------------------------
  // Part 1: Factual Reasoning & Inaccuracy Resolution (Defect A)
  // -------------------------------------------------------------------------

  it('1. Clearly false historical assertion with contradictory authoritative evidence -> FACTUALLY_INACCURATE', async () => {
    const statement = 'Humans have successfully landed on Mars.';
    const sourceUrl = 'https://science.nasa.gov/mission/mars-exploration/';
    const sourceText = `NASA Mars Exploration Overview
NASA's Mars Exploration Program has successfully landed robotic rovers on Mars.
However, humans have never landed on Mars. Crewed missions to Mars remain prospective goals for future decades.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement, quoteInInput: statement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['humans landed on Mars history NASA'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'humans have never landed on Mars',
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
            divergenceNotes:
              'NASA official records directly refute that humans have landed on Mars.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [
          { title: 'NASA Mars Exploration', url: sourceUrl, snippet: 'No humans on Mars' },
        ],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(claim.framingStatus).toBe('UNDETERMINED');
    expect(result.report.citations).toHaveLength(1);
    expect(result.report.citations[0]?.verificationStatus).toBe('EXACT_MATCH_VERIFIED');
    expect(result.report.hasSufficientEvidence).toBe(true);
    expect(result.report.executiveSummary).toContain('1 confirmed inaccurate');
    expect(claim.contextNotes ?? '').not.toContain(
      'ambiguous or subjective and cannot be evaluated',
    );
  });

  it('2. Clearly true historical claim with authoritative support -> FACTUALLY_ACCURATE & ACCURATELY_FRAMED', async () => {
    const statement = 'The World Health Organization was established in 1948.';
    const sourceUrl = 'https://www.who.int/about';
    const sourceText = `About WHO
The World Health Organization was established in 1948 as the United Nations specialized agency for international public health.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement, quoteInInput: statement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['WHO founding date 1948'] };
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
            hasMaterialOmission: false,
            framingCategory: 'ACCURATELY_FRAMED',
            divergenceNotes:
              'Official WHO record directly confirms the establishment year as 1948.',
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
    expect(result.report.hasSufficientEvidence).toBe(true);
  });

  it('3. Genuinely ambiguous or non-falsifiable claim -> UNVERIFIABLE with hasSufficientEvidence = false', async () => {
    const statement = 'Mars is the most magnificent celestial body.';
    const sourceUrl = 'https://nature.com/articles/mars-scenery';
    const sourceText = `Planetary Astronomy
Mars is widely admired by astronomers as a magnificent celestial body with unique geologic features.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [
              {
                claimText: statement,
                isAmbiguous: true,
                ambiguityReason:
                  'Subjective aesthetic appraisal lacking falsifiable empirical criteria',
              },
            ],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Mars magnificent astronomy'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'magnificent celestial body with unique geologic features',
            stance: 'SUPPORTS',
            relevance: 'TANGENTIAL',
            quoteSubstantiatesStance: false,
            divergenceNotes: 'Subjective praise cannot be empirically resolved.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Mars Scenery', url: sourceUrl, snippet: 'Scenic Mars' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claim.framingStatus).toBe('UNDETERMINED');
    expect(result.report.hasSufficientEvidence).toBe(false);
  });

  // -------------------------------------------------------------------------
  // Part 2: Framing & Material Omissions (Defect B)
  // -------------------------------------------------------------------------

  it('4. Concise accurate factual statement with background in source -> ACCURATELY_FRAMED (Brevity != Deception)', async () => {
    const statement = 'The James Webb Space Telescope launched on December 25, 2021.';
    const sourceUrl = 'https://science.nasa.gov/mission/webb/launch/';
    const sourceText = `Mission History
The James Webb Space Telescope launched on December 25, 2021 from Europe's Spaceport in French Guiana aboard an Ariane 5 rocket.
The project cost 10 billion dollars over three decades of development.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement, quoteInInput: statement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['JWST launch date December 25 2021'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'The James Webb Space Telescope launched on December 25, 2021',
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
            divergenceNotes:
              'Source directly confirms launch date. Additional details on rocket and cost are background context, not material omissions.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [
          { title: 'NASA Webb Launch', url: sourceUrl, snippet: 'Launched Dec 25 2021' },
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
    expect(result.report.contextGaps).toHaveLength(0);
    expect(result.report.hasSufficientEvidence).toBe(true);
  });

  it('5. Genuine misleading omission with documented material impact -> MISLEADING_OMISSION and ContextGap', async () => {
    const statement = 'The experimental treatment demonstrated a 95% efficacy rate.';
    const sourceUrl = 'https://nature.com/articles/treatment-trial-preclinical';
    const sourceText = `Clinical Preclinical Report
The experimental treatment demonstrated a 95% efficacy rate in murine animal trials, but failed to show efficacy in human clinical trials.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement, quoteInInput: statement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['treatment 95 percent efficacy trial'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'The experimental treatment demonstrated a 95% efficacy rate',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            hasMaterialOmission: true,
            omittedContext:
              'in murine animal trials, but failed to show efficacy in human clinical trials.',
            materialOmissionExplanation:
              'Omits that efficacy was restricted to murine animal models and failed in humans, fundamentally altering medical significance.',
            framingCategory: 'MISLEADING_OMISSION',
            divergenceNotes:
              'Claim selectively quotes animal results without reporting human failure.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [
          { title: 'Trial Preclinical Report', url: sourceUrl, snippet: '95% efficacy' },
        ],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(claim.framingStatus).toBe('MISLEADING_OMISSION');
    expect(result.report.contextGaps).toHaveLength(1);
    expect(result.report.contextGaps[0]?.category).toBe('MISSING_QUALIFIERS');
    expect(result.report.contextGaps[0]?.gapDescription).toContain('animal');
  });

  it('6. Omitted denominator context -> CHANGED_DENOMINATORS ContextGap', async () => {
    const statement = 'City robberies skyrocketed by 300 percent this year.';
    const sourceUrl = 'https://reuters.com/news/city-crime-stats';
    const sourceText = `Annual Crime Statistics
City robberies increased from 1 incident to 4 incidents, representing a 300 percent jump in a metropolitan area of 500,000 residents.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement, quoteInInput: statement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['city robberies 300 percent crime stats'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'representing a 300 percent jump',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            hasMaterialOmission: true,
            omittedContext: 'increased from 1 incident to 4 incidents',
            materialOmissionExplanation:
              'Omits tiny absolute baseline (1 to 4 incidents), creating a distorted perception of mass crime waves.',
            framingCategory: 'DISTORTED_DENOMINATOR',
            divergenceNotes: 'Percentage spike masks negligible absolute change.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Crime Stats', url: sourceUrl, snippet: '300% jump' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    expect(result.report.contextGaps).toHaveLength(1);
    expect(result.report.contextGaps[0]?.category).toBe('CHANGED_DENOMINATORS');
  });

  // -------------------------------------------------------------------------
  // Part 3: Deadline Enforcement & Reliability (Defect D)
  // -------------------------------------------------------------------------

  it('7. Deadline budget exceeded during pipeline execution throws InvestigationDeadlineExceededError', async () => {
    const statement = 'The ancient city of Troy was excavated by Heinrich Schliemann.';
    const sourceUrl = 'https://www.example-history.org/troy';
    const sourceText = 'Troy excavation historical record.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: async (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          // Simulate latency that exceeds a tight 100ms deadline budget
          await new Promise((r) => setTimeout(r, 150));
          return { queries: ['troy excavation'] };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Troy', url: sourceUrl, snippet: 'Troy' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    await expect(pipeline.runInvestigation(statement, { deadlineMs: 100 })).rejects.toThrowError(
      /deadline/i,
    );
  });

  it('8. AbortSignal aborts pipeline cleanly before executing remaining stages', async () => {
    const statement = 'General statement to be aborted immediately.';
    const abortController = new AbortController();
    abortController.abort(); // Pre-aborted

    const pipeline = new InvestigationPipeline({
      llmProvider: new MockLLMProvider(),
      searchProvider: new MockSearchProvider(),
      fetchProvider: new MockContentFetchProvider(),
    });

    await expect(
      pipeline.runInvestigation(statement, { signal: abortController.signal }),
    ).rejects.toThrowError(/aborted|deadline/i);
  });

  // -------------------------------------------------------------------------
  // Part 4: Evidence Sufficiency Consistency (Defect C)
  // -------------------------------------------------------------------------

  it('9. When all claims are UNVERIFIABLE, hasSufficientEvidence is false even if citations exist', async () => {
    const statement = 'A local rumor claimed the town library is haunted.';
    const sourceUrl = 'https://twitter.com/local_gossip/status/12345';
    const sourceText = `Local Gossip:
A local rumor claimed the town library is haunted by friendly ghosts.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['town library haunted rumor'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'A local rumor claimed the town library is haunted',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            divergenceNotes: 'Tweet repeats local rumor.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Tweet', url: sourceUrl, snippet: 'Ghost rumor' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    // Citation was verified from Twitter snapshot
    expect(result.report.citations).toHaveLength(1);
    // But source is unverified social media without editorial oversight, so verdict is UNVERIFIABLE
    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    // Evidence sufficiency MUST BE false because evidence is insufficient to verify the claim
    expect(result.report.hasSufficientEvidence).toBe(false);
    expect(result.report.executiveSummary).toContain(
      'Insufficient corroborating evidence was found',
    );
    expect(result.report.executiveSummary).toContain('1 claim(s) remain unverifiable');
  });

  it('10. Multi-claim investigation with 1 resolved claim produces hasSufficientEvidence = true', async () => {
    const rawContent = 'The Earth orbits the Sun. Unicorns exist in the forest.';
    const sourceUrl = 'https://science.nasa.gov/solar-system/';
    const sourceText = 'Scientific Consensus: The Earth orbits the Sun in an elliptical path.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [
              { claimText: 'The Earth orbits the Sun.', quoteInInput: 'The Earth orbits the Sun.' },
              {
                claimText: 'Unicorns exist in the forest.',
                quoteInInput: 'Unicorns exist in the forest.',
              },
            ],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Earth orbits Sun'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          if (prompt.includes('Claim: "The Earth orbits the Sun."')) {
            return {
              proposedQuote: 'The Earth orbits the Sun',
              stance: 'SUPPORTS',
              relevance: 'DIRECTLY_RELEVANT',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'EQUIVALENT',
              temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
              quoteSubstantiatesStance: true,
              divergenceNotes: 'Confirms orbital motion.',
            };
          }
          return {
            stance: 'INSUFFICIENT',
            relevance: 'IRRELEVANT',
            divergenceNotes: 'No data on unicorns.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'NASA Solar System', url: sourceUrl, snippet: 'Orbits Sun' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(rawContent);

    expect(result.report.claims).toHaveLength(2);
    expect(result.report.claims[0]?.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(result.report.claims[1]?.factualStatus).toBe('UNVERIFIABLE');
    expect(result.report.hasSufficientEvidence).toBe(true);
    expect(result.report.executiveSummary).toContain('1 confirmed accurate');
    expect(result.report.executiveSummary).toContain('1 unverifiable');
  });
});
