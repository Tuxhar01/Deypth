import { describe, expect, it } from 'vitest';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { InvestigationPipeline } from '../src';

describe('Verdict Integrity Engine', () => {
  it('Scenario 1: Correct quote with irrelevant meaning leaves claim UNVERIFIABLE', async () => {
    const statement = 'The company had record rainfall during Q3.';
    const sourceUrl = 'https://reuters.com/business/company-q3';
    const sourceText = `Quarterly Report
The company reported 10 million in revenue during Q3. The weather was unusually rainy that week.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['company rainfall Q3'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'The weather was unusually rainy that week.',
            stance: 'SUPPORTS',
            relevance: 'TANGENTIAL',
            quoteSupportsVerdict: false,
            divergenceNotes:
              'The source mentions rain but does not evaluate company record rainfall.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Q3 Report', url: sourceUrl, snippet: 'Quarterly report' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claim.framingStatus).toBe('UNDETERMINED');
    expect(claim.contextNotes).toContain('tangential');
    expect(claim.uncertaintyReasons?.map((r) => r.code)).toContain('EVIDENCE_TANGENTIAL');
  });

  it('Scenario 2: Contradictory authoritative sources produce UNVERIFIABLE with explicit conflict notice', async () => {
    const statement = 'Quantum computers have broken AES-256 encryption.';
    const urlAcademic = 'https://nature.com/articles/quantum-crypto';
    const urlNews = 'https://apnews.com/tech/quantum-breakthrough';

    const textAcademic = `Quantum Computing Analysis
AES-256 remains computationally secure against currently existing quantum computers. No attack is feasible.`;
    const textNews = `Tech Breakthrough News
Researchers claimed quantum computers have broken AES-256 encryption in a contested laboratory pre-print.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['quantum computers AES-256 broken'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          if (prompt.includes('nature.com')) {
            return {
              proposedQuote:
                'AES-256 remains computationally secure against currently existing quantum computers.',
              stance: 'CONTRADICTS',
              relevance: 'DIRECTLY_RELEVANT',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'MUTUALLY_EXCLUSIVE',
              temporalAlignment: 'EXACT_OR_CONTAINED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
              quoteSupportsVerdict: true,
              divergenceNotes: 'Nature confirms AES-256 remains secure.',
            };
          }
          if (prompt.includes('apnews.com')) {
            return {
              proposedQuote:
                'Researchers claimed quantum computers have broken AES-256 encryption in a contested laboratory pre-print.',
              stance: 'SUPPORTS',
              relevance: 'DIRECTLY_RELEVANT',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'EQUIVALENT',
              temporalAlignment: 'EXACT_OR_CONTAINED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
              quoteSupportsVerdict: true,
              divergenceNotes: 'AP News reports researchers claim the cipher was broken.',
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
          { title: 'Nature Article', url: urlAcademic, snippet: 'AES-256 remains secure' },
          { title: 'AP News', url: urlNews, snippet: 'Researchers claim broken' },
        ],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: {
          [urlAcademic]: { body: textAcademic, status: 200 },
          [urlNews]: { body: textNews, status: 200 },
        },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claim.framingStatus).toBe('UNDETERMINED');
    expect(claim.contextNotes).toContain('Conflicting credible evidence');
    expect(result.report.uncertaintyNotes ?? '').not.toContain('Conflicting credible evidence');
    expect(claim.uncertaintyReasons?.map((r) => r.code)).toContain('CONFLICTING_EVIDENCE');
  });

  it('Scenario 3: Unreliable/unverified source with exact quote does NOT unilaterally certify truth', async () => {
    const statement = 'Ancient pyramids were built by extraterrestrials.';
    const sourceUrl = 'https://twitter.com/conspiracy/status/999999999';
    const sourceText = `Thread:
Ancient pyramids were built by extraterrestrials without any human involvement. Verified by ancient alien theorists.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['pyramids extraterrestrials aliens'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote:
              'Ancient pyramids were built by extraterrestrials without any human involvement.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSupportsVerdict: true,
            divergenceNotes: 'Tweet asserts pyramids built by extraterrestrials.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Tweet', url: sourceUrl, snippet: 'Pyramids by aliens' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    // Provenance is verified (citations exist), but semantic verdict remains UNVERIFIABLE
    expect(result.report.citations).toHaveLength(1);
    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claim.framingStatus).toBe('UNDETERMINED');
    expect(claim.contextNotes).toContain('unverified, self-published');
    expect(result.report.uncertaintyNotes ?? '').not.toContain('unverified, self-published');
    expect(claim.uncertaintyReasons?.map((r) => r.code)).toContain('INELIGIBLE_SOURCES_ONLY');
  });

  it('Scenario 4: Ambiguous claim remains UNVERIFIABLE regardless of evidence', async () => {
    const statement = 'Widget Alpha is the absolute best gadget in history.';
    const sourceUrl = 'https://reuters.com/tech/widget-alpha';
    const sourceText = `Tech Reviews
Widget Alpha is the absolute best gadget in history according to enthusiasts.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [
              {
                claimText: statement,
                isAmbiguous: true,
                ambiguityReason: 'Subjective marketing hyperbole without falsifiable criteria',
              },
            ],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Widget Alpha best gadget'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'Widget Alpha is the absolute best gadget in history',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSupportsVerdict: true,
            divergenceNotes: 'Source praises Widget Alpha.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Widget Alpha', url: sourceUrl, snippet: 'Best gadget' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claim.framingStatus).toBe('UNDETERMINED');
    expect(claim.contextNotes).toContain('Ambiguous claim');
  });

  it('Scenario 5: Missing publication date attaches explicit temporal uncertainty note', async () => {
    const statement = 'The central bank benchmark interest rate is set at 5 percent.';
    const sourceUrl = 'https://apnews.com/economy/interest-rates';
    const sourceText = `Financial Policy Release
The central bank benchmark interest rate is set at 5 percent effective immediately.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['central bank benchmark interest rate 5 percent'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote:
              'The central bank benchmark interest rate is set at 5 percent effective immediately.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSupportsVerdict: true,
            divergenceNotes: 'AP News reports the 5 percent rate.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Rate Announcement', url: sourceUrl, snippet: 'Rate at 5%' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    // Factual status is accurate, but temporal uncertainty is explicitly noted because source.publishedAt is null/undefined
    expect(claim.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(claim.contextNotes).toContain('Temporal uncertainty');
    expect(result.report.uncertaintyNotes).toContain('Temporal uncertainty');
  });

  it('Scenario 6: Quotation that does not support proposed verdict is downgraded to UNVERIFIABLE', async () => {
    const statement = 'The governor signed the new clean energy bill into law on Friday.';
    const sourceUrl = 'https://reuters.com/state-politics/clean-energy';
    const sourceText = `Legislative Session
The governor held a press conference discussing the new clean energy bill on Friday. No bill has been signed.`;

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['governor signed clean energy bill Friday'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote:
              'The governor held a press conference discussing the new clean energy bill on Friday.',
            stance: 'SUPPORTS',
            relevance: 'TANGENTIAL',
            quoteSupportsVerdict: false,
            divergenceNotes: 'The quote discusses a press conference, not signing into law.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [
          { title: 'Press Conference', url: sourceUrl, snippet: 'Governor press conference' },
        ],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(claim.factualStatus).toBe('UNVERIFIABLE');
    expect(claim.framingStatus).toBe('UNDETERMINED');
  });

  it('Scenario 7: Confidence is always UNCALIBRATED (never invents empirical calibration)', async () => {
    const statement = 'Paris is the capital of France.';
    const sourceUrl = 'https://en.wikipedia.org/wiki/Paris';
    const sourceText = 'Paris is the capital and most populous city of France.';

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: statement }] };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          return { queries: ['Paris capital France'] };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: 'Paris is the capital and most populous city of France.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quoteSupportsVerdict: true,
            divergenceNotes: 'Wikipedia confirms Paris is capital of France.',
          };
        }
        return {};
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider: new MockSearchProvider({
        defaultResults: [{ title: 'Paris', url: sourceUrl, snippet: 'Capital of France' }],
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: { [sourceUrl]: { body: sourceText, status: 200 } },
      }),
    });

    const result = await pipeline.runInvestigation(statement);
    const claim = result.report.claims[0]!;

    expect(result.report.confidence?.calibrationStatus).toBe('UNCALIBRATED');
    expect(result.report.confidence?.calibratedBand).toBeUndefined();
    expect(claim.confidence?.calibrationStatus).toBe('UNCALIBRATED');
    expect(claim.confidence?.calibratedBand).toBeUndefined();
  });
});
