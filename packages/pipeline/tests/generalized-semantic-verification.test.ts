import { describe, expect, it } from 'vitest';
import type {
  AtomicClaim,
  ClaimSourceComparison,
  EvidenceSource,
  EvidenceSpan,
} from '@ghostwriter/core';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { computeSha256 } from '@ghostwriter/verification';
import { InvestigationPipeline } from '../src';
import {
  evaluateSemanticStance,
  type ComparisonModelResponse,
} from '../src/stages/claim-source-comparison';
import { DeterministicVerificationStage } from '../src/stages/deterministic-verification';

describe('Phase 2B: Generalized Semantic Evidence Verification (14-Scenario Matrix)', () => {
  // -------------------------------------------------------------------------
  // Scenario 1: Rover versus human (Surrogate Entity)
  // -------------------------------------------------------------------------
  it('Scenario 1: Rover quotation discussing robotic lander does not substantiate human landing', async () => {
    const statement = 'Humans have successfully landed on Mars.';
    const sourceUrl = 'https://science.nasa.gov/mission/curiosity/';
    const sourceText =
      "NASA Mars Exploration: NASA's Curiosity rover successfully touched down on Mars in August 2012.";

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['humans landed on Mars'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote:
              "NASA's Curiosity rover successfully touched down on Mars in August 2012",
            stance: 'SUPPORTS',
            relevance: 'TANGENTIAL',
            entityAlignment: 'SURROGATE_OR_DIFFERENT',
            predicateRelation: 'COMPATIBLE_NON_ENTAILING',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'NEUTRAL_OR_INSUFFICIENT',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: false,
            divergenceNotes: 'Quote describes a robotic rover, not human astronauts.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Curiosity', url: sourceUrl, snippet: 'Rover landed' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claim.framingStatus).toBe('UNDETERMINED');
    expect(result.report.citations).toHaveLength(0);
    expect(result.report.hasSufficientEvidence).toBe(false);
  });

  // -------------------------------------------------------------------------
  // Scenario 2: Venus/Titan surrogate entities (Grammatical Negation != Contradiction)
  // -------------------------------------------------------------------------
  it('Scenario 2: Quotation with negative polarity about surrogate entity does not contradict claim', async () => {
    const statement = 'Neil Armstrong walked on the Moon in 1969.';
    const sourceUrl = 'https://history.nasa.gov/apollo-overview/';
    const sourceText =
      'Apollo Flight History: Buzz Aldrin confirmed that astronauts did not land on Venus or Titan during the Apollo program.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Neil Armstrong Moon 1969'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'astronauts did not land on Venus or Titan during the Apollo program',
            stance: 'CONTRADICTS', // Erroneous model stance triggered by "did not land"
            relevance: 'IRRELEVANT',
            entityAlignment: 'SURROGATE_OR_DIFFERENT',
            predicateRelation: 'DIFFERENT_TOPIC',
            temporalAlignment: 'OUT_OF_SCOPE',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'NEUTRAL_OR_INSUFFICIENT',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: false,
            divergenceNotes:
              'Mentions Venus and Titan, which has no bearing on Armstrong landing on the Moon.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Apollo Overview', url: sourceUrl, snippet: 'No Venus landing' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    // Must NOT be marked FACTUALLY_INACCURATE; negative polarity about Venus is irrelevant
    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(result.report.citations).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // Scenario 3: Future plan versus past accomplishment
  // -------------------------------------------------------------------------
  it('Scenario 3: Future mission plan does not prove past accomplishment or disprove past occurrence', async () => {
    const statement = 'Humans have successfully landed on Mars.';
    const sourceUrl = 'https://nasa.gov/moon-to-mars/architecture/';
    const sourceText =
      "NASA's Moon to Mars architecture plans to land the first astronauts on Mars in the late 2030s.";

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['humans on Mars missions'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'plans to land the first astronauts on Mars in the late 2030s',
            stance: 'SUPPORTS', // Model thought future plans support the topic
            relevance: 'TANGENTIAL',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'COMPATIBLE_NON_ENTAILING',
            temporalAlignment: 'FUTURE_PLAN_VS_PAST_COMPLETION',
            modality: 'CONDITIONAL_OR_PROPOSED',
            evidenceEntailmentRelation: 'NEUTRAL_OR_INSUFFICIENT',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: false,
            divergenceNotes: 'Future plan does not substantiate completed past event.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Architecture', url: sourceUrl, snippet: 'Plans for 2030s' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(result.report.citations).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // Scenario 4: Napoleon's defeat at Waterloo (Antonym / Incompatible Verb)
  // -------------------------------------------------------------------------
  it('Scenario 4: Affirmative incompatible verb (defeated vs won) correctly establishes CONTRADICTS', async () => {
    const statement = 'Napoleon won the Battle of Waterloo.';
    const sourceUrl = 'https://history.gov/waterloo-1815/';
    const sourceText =
      'On 18 June 1815, Napoleon Bonaparte was decisively defeated at the Battle of Waterloo by allied forces.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Napoleon Battle of Waterloo outcome'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'Napoleon Bonaparte was decisively defeated at the Battle of Waterloo',
            stance: 'CONTRADICTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'MUTUALLY_EXCLUSIVE',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            hasMaterialOmission: false,
            divergenceNotes:
              'Source explicitly states Napoleon was decisively defeated, contradicting that he won.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Waterloo History', url: sourceUrl, snippet: 'Defeated' }],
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
    expect(result.report.evidenceSpans[0]?.exactText).toBe(
      'Napoleon Bonaparte was decisively defeated at the Battle of Waterloo',
    );
  });

  // -------------------------------------------------------------------------
  // Scenario 5: Conflicting treaty locations (Paris vs Geneva)
  // -------------------------------------------------------------------------
  it('Scenario 5: Two authoritative sources asserting incompatible locations result in UNVERIFIABLE conflict', async () => {
    const statement = 'The peace accord was signed in Geneva.';
    const source1Url = 'https://state.gov/treaty-geneva/';
    const source1Text = 'Diplomatic Records: The peace accord was signed in Geneva on May 4, 1995.';
    const source2Url = 'https://un.org/treaty-paris/';
    const source2Text =
      'Official Archives: The peace accord was formally signed in Paris on May 4, 1995.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['peace accord signed location'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          if (prompt.includes('state.gov')) {
            return {
              proposedQuote: 'The peace accord was signed in Geneva on May 4, 1995.',
              stance: 'SUPPORTS',
              relevance: 'DIRECTLY_RELEVANT',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'EQUIVALENT',
              temporalAlignment: 'EXACT_OR_CONTAINED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
              quoteSubstantiatesStance: true,
              divergenceNotes: 'State Dept asserts signing in Geneva.',
            };
          }
          if (prompt.includes('un.org')) {
            return {
              proposedQuote: 'The peace accord was formally signed in Paris on May 4, 1995.',
              stance: 'CONTRADICTS',
              relevance: 'DIRECTLY_RELEVANT',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'MUTUALLY_EXCLUSIVE',
              temporalAlignment: 'EXACT_OR_CONTAINED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
              quoteSubstantiatesStance: true,
              divergenceNotes: 'UN asserts signing was in Paris, not Geneva.',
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
          { title: 'US State Dept', url: source1Url, snippet: 'Geneva signing' },
          { title: 'UN Archives', url: source2Url, snippet: 'Paris signing' },
        ],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: {
          [source1Url]: { body: source1Text, status: 200 },
          [source2Url]: { body: source2Text, status: 200 },
        },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claim.contextNotes).toContain('Conflicting credible evidence');
    expect(claim.uncertaintyReasons?.map((r) => r.code)).toContain('CONFLICTING_EVIDENCE');
    expect(result.report.uncertaintyNotes ?? '').not.toContain('Conflicting credible evidence');
  });

  // -------------------------------------------------------------------------
  // Scenario 6: Wrong quantities and dates (Numerical Incompatibility)
  // -------------------------------------------------------------------------
  it('Scenario 6: Numerical mismatch (4 vs 50 fatalities) establishes CONTRADICTS', async () => {
    const statement = 'The bridge collapse caused 50 fatalities.';
    const sourceUrl = 'https://transport.gov/bridge-incident-report/';
    const sourceText =
      'Official Investigation: Rescue operations concluded and records confirm the bridge collapse caused 4 fatalities.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['bridge collapse fatalities'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'the bridge collapse caused 4 fatalities',
            stance: 'CONTRADICTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'MUTUALLY_EXCLUSIVE',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            divergenceNotes: 'Official count is 4 fatalities, refuting the claim of 50.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Report', url: sourceUrl, snippet: '4 fatalities' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(result.report.citations).toHaveLength(1);
    expect(result.report.evidenceSpans[0]?.exactText).toBe(
      'the bridge collapse caused 4 fatalities',
    );
  });

  // -------------------------------------------------------------------------
  // Scenario 7: Negation reversal (Explicit grammatical negation refutation)
  // -------------------------------------------------------------------------
  it('Scenario 7: Explicit grammatical negation refuting affirmative proposition establishes CONTRADICTS', async () => {
    const statement = 'The international climate pact was ratified by Australia in 2022.';
    const sourceUrl = 'https://aph.gov/parliamentary-treaty-record/';
    const sourceText =
      'Parliament Records: Official records document that Australia did not ratify the climate pact in 2022 due to parliamentary impasse.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Australia climate pact ratification 2022'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'Australia did not ratify the climate pact in 2022',
            stance: 'CONTRADICTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'MUTUALLY_EXCLUSIVE',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            divergenceNotes: 'Official parliamentary record confirms Australia did not ratify.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Hansard Record', url: sourceUrl, snippet: 'Did not ratify' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(result.report.citations).toHaveLength(1);
    expect(result.report.evidenceSpans[0]?.exactText).toBe(
      'Australia did not ratify the climate pact in 2022',
    );
  });

  // -------------------------------------------------------------------------
  // Scenario 8: Speculative medical findings (Modality Mismatch)
  // -------------------------------------------------------------------------
  it('Scenario 8: Speculative or preclinical modality fails gating for factual curative claim', async () => {
    const statement = 'Compound X cures glioblastoma in human patients.';
    const sourceUrl = 'https://nih.gov/articles/compound-x-glioma/';
    const sourceText =
      'Preclinical Oncology: Compound X demonstrated potential to inhibit glioma cells in mouse models, but human clinical efficacy is unproven.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Compound X glioblastoma cure human'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote:
              'Compound X demonstrated potential to inhibit glioma cells in mouse models',
            stance: 'SUPPORTS', // Erroneously optimistic model stance
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'SUBSET_OR_SPECIALIZATION',
            predicateRelation: 'COMPATIBLE_NON_ENTAILING',
            temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
            modality: 'HYPOTHETICAL_OR_SPECULATIVE',
            evidenceEntailmentRelation: 'NEUTRAL_OR_INSUFFICIENT',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: false,
            divergenceNotes: 'Preclinical murine findings do not substantiate human cure.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'NIH Preclinical', url: sourceUrl, snippet: 'Mouse study' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(result.report.citations).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // Scenario 9: Cropped qualifying context (Preserve Context Integrity)
  // -------------------------------------------------------------------------
  it('Scenario 9: Cropped quote requiring omitted surrounding qualifiers fails closed to INSUFFICIENT', async () => {
    const statement = 'The drug trial was an unqualified success.';
    const sourceUrl = 'https://fda.gov/trials/drug-y/';
    const sourceText =
      'Clinical Summary: Although initial phase 1 safety tests showed severe toxic reactions, subsequent phase 2 dosage adjustments proved tolerable.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['drug trial success fda'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'subsequent phase 2 dosage adjustments proved tolerable',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'REQUIRES_SURROUNDING_CONTEXT', // Flagged as cropped
            quoteSubstantiatesStance: true,
            divergenceNotes: 'Cropped quote omits severe phase 1 toxicity.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'FDA Summary', url: sourceUrl, snippet: 'Tolerable dosage' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(result.report.citations).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // Scenario 10: Accurate WHO claim (Primary Official Source Support)
  // -------------------------------------------------------------------------
  it('Scenario 10: Accurate WHO establishment date with primary-official source resolves to FACTUALLY_ACCURATE', async () => {
    const statement = 'The World Health Organization was established in 1948.';
    const sourceUrl = 'https://who.int/about/constitution/';
    const sourceText =
      'The Constitution of the World Health Organization was adopted in 1946 and entered into force on 7 April 1948.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['WHO established 1948'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote:
              'Constitution of the World Health Organization was adopted in 1946 and entered into force on 7 April 1948.',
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
            divergenceNotes: 'Primary official constitution proves 1948 entry into force.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'WHO Constitution', url: sourceUrl, snippet: 'April 7 1948' }],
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

  // -------------------------------------------------------------------------
  // Scenario 11: Accurate JWST launch claim (Concise historical milestone)
  // -------------------------------------------------------------------------
  it('Scenario 11: Accurate JWST launch date with authoritative confirmation resolves to FACTUALLY_ACCURATE', async () => {
    const statement = 'The James Webb Space Telescope launched on December 25, 2021.';
    const sourceUrl = 'https://science.nasa.gov/mission/webb/launch-coverage/';
    const sourceText =
      'NASA Launch Mission: The James Webb Space Telescope launched on December 25, 2021 aboard an Ariane 5 rocket from Kourou, French Guiana.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['JWST launch date Dec 25 2021'] };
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
            divergenceNotes: 'NASA official coverage confirms exact launch date.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'NASA Webb Launch', url: sourceUrl, snippet: 'Dec 25 2021' }],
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

  // -------------------------------------------------------------------------
  // Scenario 12: Conflicting authoritative sources (Disputed archaeological date)
  // -------------------------------------------------------------------------
  it('Scenario 12: Disputed historical dates across peer-reviewed sources produce UNVERIFIABLE', async () => {
    const statement = 'The ancient city fell in 1177 BCE.';
    const source1Url = 'https://archaeology.gov/report-1177/';
    const source1Text =
      'Excavation Report: Stratigraphic evidence confirms the ancient city fell in 1177 BCE during sea people invasions.';
    const source2Url = 'https://antiquity.gov/report-1130/';
    const source2Text =
      'Radiocarbon Analysis: Radiocarbon dating firmly establishes that the ancient city fell in 1130 BCE, refuting the traditional 1177 BCE hypothesis.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['ancient city fall date 1177 1130'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          if (prompt.includes('archaeology.gov')) {
            return {
              proposedQuote: 'evidence confirms the ancient city fell in 1177 BCE',
              stance: 'SUPPORTS',
              relevance: 'DIRECTLY_RELEVANT',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'EQUIVALENT',
              temporalAlignment: 'EXACT_OR_CONTAINED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
              quoteSubstantiatesStance: true,
              divergenceNotes: 'Excavation team supports 1177 BCE.',
            };
          }
          if (prompt.includes('antiquity.gov')) {
            return {
              proposedQuote:
                'the ancient city fell in 1130 BCE, refuting the traditional 1177 BCE hypothesis',
              stance: 'CONTRADICTS',
              relevance: 'DIRECTLY_RELEVANT',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'MUTUALLY_EXCLUSIVE',
              temporalAlignment: 'EXACT_OR_CONTAINED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
              quoteSubstantiatesStance: true,
              divergenceNotes: 'Radiocarbon study refutes 1177 date.',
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
          { title: 'Archaeology Gov', url: source1Url, snippet: '1177 BCE' },
          { title: 'Antiquity Gov', url: source2Url, snippet: '1130 BCE' },
        ],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: {
          [source1Url]: { body: source1Text, status: 200 },
          [source2Url]: { body: source2Text, status: 200 },
        },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claim.contextNotes).toContain('Conflicting credible evidence');
    expect(claim.uncertaintyReasons?.map((r) => r.code)).toContain('CONFLICTING_EVIDENCE');
    expect(result.report.uncertaintyNotes ?? '').not.toContain('Conflicting credible evidence');
  });

  // -------------------------------------------------------------------------
  // Scenario 13: Malformed or missing semantic fields (Strict Fail-Closed)
  // -------------------------------------------------------------------------
  it('Scenario 13: Response with malformed or missing semantic dimensions fails closed to INSUFFICIENT', () => {
    const malformedResponse: ComparisonModelResponse = {
      proposedQuote: 'Global carbon emissions dropped by 5 percent in 2023.',
      stance: 'SUPPORTS',
      relevance: 'DIRECTLY_RELEVANT',
      // entityAlignment omitted!
      // predicateRelation omitted!
      temporalAlignment: 'EXACT_OR_CONTAINED',
      modality: 'FACTUAL_HISTORICAL',
      evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
      contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
      quoteSubstantiatesStance: true,
      divergenceNotes: 'Missing entity and predicate dimensions.',
    };

    const evaluation = evaluateSemanticStance(malformedResponse, true);

    expect(evaluation.effectiveStance).toBe('INSUFFICIENT');
    expect(evaluation.reasons.some((r) => r.includes('Entity alignment is MISSING'))).toBe(true);
    expect(evaluation.reasons.some((r) => r.includes('Predicate relation is MISSING'))).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Scenario 14: The Fraudulent-Alignment Case (Explicitly Documented Known Limitation)
  // -------------------------------------------------------------------------
  it('Scenario 14: Known Limitation Demo — Deterministic gating cannot detect a coherent model hallucination where all dimensions are falsely marked valid', async () => {
    /**
     * ARCHITECTURAL LIMITATION DOCUMENTATION:
     * Investigated Claim: "Humans have successfully landed on Mars."
     * Retrieved Source: Discusses robotic Perseverance rover.
     * Quoted Text: "NASA's Perseverance rover landed on Mars on February 18, 2021."
     *
     * If the LLM generates a coherent hallucination claiming:
     * - entityAlignment: 'EXACT_MATCH' (falsely claiming Perseverance is a Human)
     * - predicateRelation: 'EQUIVALENT'
     * - temporalAlignment: 'EXACT_OR_CONTAINED'
     * - modality: 'FACTUAL_HISTORICAL'
     * - evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION'
     * - contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS'
     * - stance: 'SUPPORTS'
     *
     * Because the quotation genuinely exists in the snapshot and the response fields
     * are internally consistent, single-pass deterministic code cannot independently
     * verify that "Perseverance" is not a "Human".
     *
     * This test explicitly demonstrates that consistency gating prevents contradictory or
     * unverified claims, but cannot replace external ground-truth ontological knowledge.
     */
    const statement = 'Humans have successfully landed on Mars.';
    const sourceUrl = 'https://science.nasa.gov/mission/perseverance/';
    const sourceText =
      "NASA Mars Program: NASA's Perseverance rover landed on Mars on February 18, 2021.";

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['humans on Mars'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: "NASA's Perseverance rover landed on Mars on February 18, 2021",
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            // Coherent model fabrication:
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSubstantiatesStance: true,
            hasMaterialOmission: false,
            framingCategory: 'ACCURATELY_FRAMED',
            divergenceNotes: 'Fabricated assertion that Perseverance constitutes human landing.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Perseverance', url: sourceUrl, snippet: 'Rover landed' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    // As documented, deterministic gating passes because provenance is genuine and schema is coherent
    expect(claim.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(result.report.citations).toHaveLength(1);
    expect(result.report.evidenceSpans[0]?.exactText).toBe(
      "NASA's Perseverance rover landed on Mars on February 18, 2021",
    );
  });

  // -------------------------------------------------------------------------
  // Phase 2B.1: Enforcement Bypass Prevention & Externally Restored Comparisons
  // -------------------------------------------------------------------------
  describe('Phase 2B.1: Enforcement Bypass Prevention', () => {
    it('rejects externally constructed comparison claiming SUPPORTS with invalid span and produces 0 citations and UNVERIFIABLE verdict', async () => {
      const claimId = crypto.randomUUID();
      const sourceId = crypto.randomUUID();
      const spanId = crypto.randomUUID();

      const snapshot = 'United Nations records show the treaty was signed in Paris in 1994.';
      const snapshotHash = computeSha256(snapshot);

      const claim: AtomicClaim = {
        id: claimId,
        claimText: 'The treaty was signed in Paris.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
      };

      const source: EvidenceSource = {
        id: sourceId,
        url: 'https://un.org/treaty-paris',
        title: 'UN Treaty Database',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: snapshotHash,
        trustTier: 'PRIMARY_OFFICIAL',
      };

      // Externally crafted span with invalid offsets / non-matching text
      const corruptedSpan: EvidenceSpan = {
        id: spanId,
        sourceId,
        startOffset: 100,
        endOffset: 150,
        exactText: 'Fabricated non-existent text that cannot be verified',
        spanHashSha256: computeSha256('Fabricated non-existent text that cannot be verified'),
        origin: 'MODEL_GENERATED',
      };

      // Attacker or restored record asserting SUPPORTS and VERIFIED status
      const maliciousComparison: ClaimSourceComparison = {
        id: crypto.randomUUID(),
        claimId,
        sourceId,
        matchedSpans: [corruptedSpan],
        omittedOriginalSpans: [],
        divergenceNotes: 'Attacker claims this proves the statement.',
        comparisonStatus: 'VERIFIED',
        semanticStance: 'SUPPORTS',
      };

      const verifier = new DeterministicVerificationStage();
      const result = await verifier.executeExtendedStage({
        claims: [claim],
        sources: [source],
        spans: [corruptedSpan],
        snapshotsBySourceId: { [sourceId]: snapshot },
        comparisons: [maliciousComparison],
      });

      // 1. Enforcement fails the comparison
      expect(result.enforcedComparisons[0]?.comparisonStatus).toBe('UNVERIFIABLE');
      // 2. semanticStance is unconditionally neutralized to INSUFFICIENT
      expect(result.enforcedComparisons[0]?.semanticStance).toBe('INSUFFICIENT');
      // 3. Zero citations built despite the comparison claiming SUPPORTS
      expect(result.citations).toHaveLength(0);
      // 4. Claim cannot achieve FACTUALLY_ACCURATE; remains UNVERIFIABLE
      expect(result.updatedClaims[0]?.factualStatus).toBe('UNVERIFIABLE');
    });

    it('rejects externally constructed comparison claiming CONTRADICTS when snapshot hash mismatches', async () => {
      const claimId = crypto.randomUUID();
      const sourceId = crypto.randomUUID();
      const spanId = crypto.randomUUID();

      const snapshot = 'United Nations records show the treaty was signed in Paris.';
      const quoteText = 'the treaty was signed in Paris';
      const startOffset = snapshot.indexOf(quoteText);
      const endOffset = startOffset + quoteText.length;

      const claim: AtomicClaim = {
        id: claimId,
        claimText: 'The treaty was signed in Geneva.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
      };

      const source: EvidenceSource = {
        id: sourceId,
        url: 'https://un.org/treaty-paris',
        title: 'UN Treaty Database',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'tampered-or-mismatched-hash-value-0000000000000000000000000000000',
        trustTier: 'PRIMARY_OFFICIAL',
      };

      const validSpan: EvidenceSpan = {
        id: spanId,
        sourceId,
        startOffset,
        endOffset,
        exactText: quoteText,
        spanHashSha256: computeSha256(quoteText),
        origin: 'MODEL_GENERATED',
      };

      const comparison: ClaimSourceComparison = {
        id: crypto.randomUUID(),
        claimId,
        sourceId,
        matchedSpans: [validSpan],
        omittedOriginalSpans: [],
        divergenceNotes: 'UN asserts Paris which contradicts Geneva.',
        comparisonStatus: 'VERIFIED',
        semanticStance: 'CONTRADICTS',
      };

      const verifier = new DeterministicVerificationStage();
      const result = await verifier.executeExtendedStage({
        claims: [claim],
        sources: [source],
        spans: [validSpan],
        snapshotsBySourceId: { [sourceId]: snapshot },
        comparisons: [comparison],
      });

      expect(result.enforcedComparisons[0]?.comparisonStatus).toBe('UNVERIFIABLE');
      expect(result.enforcedComparisons[0]?.semanticStance).toBe('INSUFFICIENT');
      expect(result.citations).toHaveLength(0);
      expect(result.updatedClaims[0]?.factualStatus).toBe('UNVERIFIABLE');
    });

    it('legacy comparison with undefined semanticStance cannot produce citations or positive verdict', async () => {
      const claimId = crypto.randomUUID();
      const sourceId = crypto.randomUUID();
      const spanId = crypto.randomUUID();

      const snapshot = 'Official archives record the event took place in 1948.';
      const quoteText = 'took place in 1948';
      const startOffset = snapshot.indexOf(quoteText);
      const endOffset = startOffset + quoteText.length;

      const claim: AtomicClaim = {
        id: claimId,
        claimText: 'The event took place in 1948.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
      };

      const source: EvidenceSource = {
        id: sourceId,
        url: 'https://un.org/archive-1948',
        title: 'UN Archives',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: computeSha256(snapshot),
        trustTier: 'PRIMARY_OFFICIAL',
      };

      const validSpan: EvidenceSpan = {
        id: spanId,
        sourceId,
        startOffset,
        endOffset,
        exactText: quoteText,
        spanHashSha256: computeSha256(quoteText),
        origin: 'MODEL_GENERATED',
      };

      // Legacy comparison object without semanticStance
      const legacyComparison: ClaimSourceComparison = {
        id: crypto.randomUUID(),
        claimId,
        sourceId,
        matchedSpans: [validSpan],
        omittedOriginalSpans: [],
        divergenceNotes: 'Legacy comparison.',
        comparisonStatus: 'VERIFIED',
      };
      delete (legacyComparison as Record<string, unknown>)['semanticStance'];

      const verifier = new DeterministicVerificationStage();
      const result = await verifier.executeExtendedStage({
        claims: [claim],
        sources: [source],
        spans: [validSpan],
        snapshotsBySourceId: { [sourceId]: snapshot },
        comparisons: [legacyComparison],
      });

      // Semantic stance is normalized to INSUFFICIENT
      expect(result.enforcedComparisons[0]?.semanticStance).toBe('INSUFFICIENT');
      // Zero citations because stance is not SUPPORTS or CONTRADICTS
      expect(result.citations).toHaveLength(0);
      // Claim remains UNVERIFIABLE
      expect(result.updatedClaims[0]?.factualStatus).toBe('UNVERIFIABLE');
    });
  });
});
