import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
  ProviderQuotaLimiter,
  ProviderRouter,
  QualificationRegistry,
  createEndpoint,
} from '@ghostwriter/providers';
import { InvestigationPipeline } from '../src';
import {
  measurePassageRecall,
  resolvePassageMode,
  selectPassages,
  splitIntoPassages,
} from '../src/passage-selector';

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

function filler(label: string, count: number): string {
  return Array.from(
    { length: count },
    (_, i) =>
      `${label} paragraph ${i}. Unrelated material about gardening, weather and local events continues here with no bearing on anything else at all.`,
  ).join('\n\n');
}

const FIGURE = 'The census counted 1.4 billion residents in 2023.';
const QUALIFIER = 'This figure excludes overseas territories and is an estimate, not a full count.';

describe('Phase 5B: passage selection preserves offsets and hashes', () => {
  it('splits into exact, contiguous UTF-16 spans and never cuts a surrogate pair', () => {
    const text = `${'word '.repeat(150)}\u{1F600}${'x'.repeat(699)}\u{1F600}${'y'.repeat(2000)}`;
    const spans = splitIntoPassages(text, 700);
    expect(spans[0]!.start).toBe(0);
    for (let i = 1; i < spans.length; i++) expect(spans[i]!.start).toBe(spans[i - 1]!.end);
    expect(spans[spans.length - 1]!.end).toBe(text.length);
    for (const s of spans) {
      const last = text.charCodeAt(s.end - 1);
      const splitsPair = s.end < text.length && last >= 0xd800 && last <= 0xdbff;
      expect(splitsPair).toBe(false);
    }
    expect(spans.map((s) => text.slice(s.start, s.end)).join('')).toBe(text);
  });

  it('every selected passage is an exact slice of the unchanged snapshot', () => {
    const snapshot = `${filler('A', 40)}\n\n${FIGURE} ${QUALIFIER}\n\n${filler('B', 40)}`;
    const before = sha(snapshot);
    const selection = selectPassages(snapshot, 'The census counted 1.4 billion residents', {
      maxChars: 2500,
    });
    expect(sha(snapshot)).toBe(before);
    for (const p of selection.passages) {
      expect(selection.excerptText).toContain(snapshot.slice(p.start, p.end));
      expect(p.start).toBeGreaterThanOrEqual(0);
      expect(p.end).toBeLessThanOrEqual(snapshot.length);
    }
    expect(selection.includedChars + selection.omittedChars).toBe(snapshot.length);
  });
});

describe('Phase 5B: passage selection keeps context, qualifiers and contradictions', () => {
  const claim = 'The census counted 1.4 billion residents in 2023.';

  it('keeps the figure with the qualifier next to it, and marks what it omitted', () => {
    const snapshot = `${filler('A', 60)}\n\n${FIGURE} ${QUALIFIER}\n\n${filler('B', 60)}`;
    const selection = selectPassages(snapshot, claim, { maxChars: 2500 });
    expect(selection.truncated).toBe(true);
    expect(selection.excerptText).toContain(FIGURE);
    expect(selection.excerptText).toContain('excludes overseas territories');
    expect(selection.excerptText).toContain('passage(s) omitted');
    expect(selection.omittedChars).toBeGreaterThan(0);
    expect(selection.limitations[0]).toContain('omitted');
    expect(selection.excerptText.length).toBeLessThan(snapshot.length / 2);
  });

  it('does not drop a contradicting passage in favour of plain matches', () => {
    const matches = Array.from(
      { length: 30 },
      (_, i) =>
        `The census counted residents in 2023. Page ${i} repeats that the census counted people.`,
    ).join('\n\n');
    const contradiction =
      'Officials said the census did not count 1.4 billion residents in 2023; that figure is disputed and incorrect.';
    const snapshot = `${filler('A', 20)}\n\n${matches}\n\n${contradiction}\n\n${filler('B', 20)}`;
    const selection = selectPassages(snapshot, claim, { maxChars: 1800 });
    expect(selection.excerptText).toContain('is disputed and incorrect');
  });

  it('returns the whole snapshot, untruncated, when it fits', () => {
    const selection = selectPassages(`${FIGURE} ${QUALIFIER}`, claim, { maxChars: 2000 });
    expect(selection.truncated).toBe(false);
    expect(selection.omittedChars).toBe(0);
  });
});

describe('Phase 5B: passage recall is measurable', () => {
  it('reports the share of required spans the model is shown', () => {
    const snapshot = `${filler('A', 60)}\n\n${FIGURE} ${QUALIFIER}\n\n${filler('B', 60)}`;
    const start = snapshot.indexOf(FIGURE);
    const required = [
      { start, end: start + FIGURE.length },
      { start: 5, end: 40 }, // inside the lead
      { start: snapshot.length - 200, end: snapshot.length - 100 }, // deep in unrelated filler
    ];
    const selection = selectPassages(snapshot, 'The census counted 1.4 billion residents', {
      maxChars: 2500,
    });
    const recall = measurePassageRecall(selection, required);
    expect(recall.total).toBe(3);
    expect(recall.visible).toBe(2);
    expect(recall.recall).toBeCloseTo(2 / 3);
    expect(measurePassageRecall(selection, []).recall).toBe(1);
  });
});

describe('Phase 5B: passage mode configuration and pipeline behaviour', () => {
  const saved = { mode: process.env['PASSAGE_MODE'], max: process.env['PASSAGE_MAX_CHARS'] };
  afterEach(() => {
    if (saved.mode === undefined) delete process.env['PASSAGE_MODE'];
    else process.env['PASSAGE_MODE'] = saved.mode;
    if (saved.max === undefined) delete process.env['PASSAGE_MAX_CHARS'];
    else process.env['PASSAGE_MAX_CHARS'] = saved.max;
  });

  it('keeps the full-excerpt mode as the default', () => {
    expect(resolvePassageMode({}).mode).toBe('FULL_EXCERPT');
    expect(resolvePassageMode({ PASSAGE_MODE: 'bounded' }).mode).toBe('BOUNDED');
    expect(
      resolvePassageMode({ PASSAGE_MODE: 'bounded', PASSAGE_MAX_CHARS: '99999' }).maxChars,
    ).toBe(25000);
    expect(resolvePassageMode({ PASSAGE_MAX_CHARS: '10' }).maxChars).toBe(6000);
  });

  const CLAIM = 'The census counted 1.4 billion residents in 2023.';
  const PAGE = 'https://www.census.gov/report';
  const BODY = `Report\n${filler('A', 80)}\n\n${FIGURE} ${QUALIFIER}\n\n${filler('B', 80)}`;

  function llm(quote: string) {
    return new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return { claims: [{ claimText: CLAIM }] };
        }
        if (prompt.includes('missing contextual dimensions')) return { queries: [] };
        if (prompt.includes('targeted, neutral web search queries')) return { queries: ['q'] };
        if (prompt.includes('forensic evidence comparison agent')) {
          return {
            proposedQuote: quote,
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            quantityScope: 'NOT_APPLICABLE',
            quoteSubstantiatesStance: true,
            hasMaterialOmission: false,
            framingCategory: 'ACCURATELY_FRAMED',
            divergenceNotes: 'Direct.',
          };
        }
        return {};
      },
    });
  }
  const providers = () => ({
    searchProvider: new MockSearchProvider({
      defaultResults: [{ title: 't', url: PAGE, snippet: '' }],
    }),
    fetchProvider: new MockContentFetchProvider({ urlMap: { [PAGE]: { body: BODY } } }),
  });

  it('bounded mode shows the model less text, records the truncation, and still verifies against the full snapshot', async () => {
    process.env['PASSAGE_MODE'] = 'bounded';
    process.env['PASSAGE_MAX_CHARS'] = '2500';
    const model = llm(FIGURE);
    const result = await new InvestigationPipeline({
      llmProvider: model,
      ...providers(),
    }).runInvestigation(CLAIM);
    const compare = model.recordedCalls.find((c) =>
      c.prompt.includes('forensic evidence comparison'),
    );
    expect(compare!.prompt.length).toBeLessThan(BODY.length);
    expect(compare!.prompt).toContain('selected passages only');
    expect(result.comparisonMetrics?.boundedPassageCalls).toBe(1);
    expect(result.comparisonMetrics?.truncatedPassageCalls).toBe(1);
    expect(result.comparisonMetrics?.passageOmittedChars).toBeGreaterThan(0);
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(result.report.citations.length).toBeGreaterThan(0);
  });

  it('a fabricated quotation is rejected in bounded mode exactly as in full mode', async () => {
    process.env['PASSAGE_MODE'] = 'bounded';
    process.env['PASSAGE_MAX_CHARS'] = '2500';
    const result = await new InvestigationPipeline({
      llmProvider: llm('The census counted 9 billion residents in 2023.'),
      ...providers(),
    }).runInvestigation(CLAIM);
    expect(result.report.claims[0]!.factualStatus).not.toBe('FACTUALLY_ACCURATE');
    expect(result.report.citations).toHaveLength(0);
  });

  it('full mode is unchanged: the whole snapshot is shown and nothing is recorded as bounded', async () => {
    delete process.env['PASSAGE_MODE'];
    const model = llm(FIGURE);
    const result = await new InvestigationPipeline({
      llmProvider: model,
      ...providers(),
    }).runInvestigation(CLAIM);
    const compare = model.recordedCalls.find((c) =>
      c.prompt.includes('forensic evidence comparison'),
    );
    expect(compare!.prompt).toContain('B paragraph 79');
    expect(result.comparisonMetrics?.boundedPassageCalls ?? 0).toBe(0);
  });

  it('bounded mode is a different prompt version, so a router refuses it until it is qualified', async () => {
    process.env['PASSAGE_MODE'] = 'bounded';
    process.env['PASSAGE_MAX_CHARS'] = '2500';
    const model = llm(FIGURE);
    const registry = QualificationRegistry.withIncumbentBaseline('m1');
    const result = await new InvestigationPipeline({
      llmProviderFactory: (coordinator) =>
        new ProviderRouter({
          coordinator,
          registry,
          endpoints: [
            createEndpoint({
              providerId: 'gemini',
              modelId: 'm1',
              adapter: model,
              tasks: ['CLAIM_EXTRACTION', 'QUERY_GENERATION', 'COMPARISON', 'FRAMING'],
              limiter: new ProviderQuotaLimiter({ minIntervalMs: 0 }),
              isConfigured: () => true,
            }),
          ],
        }),
      requestPacingMs: 0,
      maxRetries: 0,
      ...providers(),
    }).runInvestigation(CLAIM);
    expect(model.recordedCalls.some((c) => c.prompt.includes('forensic evidence comparison'))).toBe(
      false,
    );
    expect(result.report.claims[0]!.factualStatus).not.toBe('FACTUALLY_ACCURATE');
    expect(result.technicalNotices?.map((n) => n.code)).toContain('NO_QUALIFIED_PROVIDER');
  });
});
