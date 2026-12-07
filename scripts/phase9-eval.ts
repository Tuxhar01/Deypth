/**
 * Phase 9 evaluation: Narrative Compare over packages/evaluation/src/datasets/phase9.ts, plus
 * performance and memory measurements.
 *
 *   npx tsx scripts/phase9-eval.ts
 *
 * Offline. The extractor is a deterministic sentence splitter (not a model) on the direct-provider
 * path, where semantic adjudication is qualification-blocked, exactly as in production. Results
 * measure the deterministic contract (candidate recall, classification, abstention, coverage,
 * integrity, consumption), NOT real-world semantic accuracy. Writes
 * docs/evaluation/phase9-eval-results.json.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  DEFAULT_COMPARE_LIMITS,
  buildCompareTraceGraph,
  validateTraceGraph,
  type CompareReport,
  type CrossDocRelationType,
} from '@ghostwriter/core';
import {
  COMPARE_CASES,
  PHASE9_DATASET_VERSION,
  type CompareCase,
  type ExpectedFamily,
} from '../packages/evaluation/src/datasets/phase9';
import { InvestigationPipeline, type CompareDocumentExecutionInput } from '@ghostwriter/pipeline';
import {
  GeminiProviderError,
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { computeSha256 } from '@ghostwriter/verification';

const FAMILY: Record<CrossDocRelationType, ExpectedFamily> = {
  EQUIVALENT: 'AGREEMENT',
  COMPATIBLE: 'AGREEMENT',
  DIRECT_CONTRADICTION: 'CONTRADICTION',
  NUMERICAL_INCONSISTENCY: 'CONTRADICTION',
  SCOPE_DIFFERENCE: 'SCOPE',
  TEMPORAL_DIFFERENCE: 'SCOPE',
  DEFINITION_DIFFERENCE: 'SCOPE',
  DIFFERENT_ATTRIBUTION: 'NON_FACTUAL',
  DIFFERENT_MODALITY: 'NON_FACTUAL',
  QUALIFICATION: 'CONTEXT',
  ADDITIONAL_CONTEXT: 'CONTEXT',
  UNRESOLVED: 'UNRESOLVED',
};

function extraction(prompt: string) {
  const m = /<<UNTRUSTED:INPUT_TEXT:[^>]+>>\n?([\s\S]*?)\n?<<END_UNTRUSTED:INPUT_TEXT/.exec(prompt);
  const sentences = (m?.[1] ?? '')
    .split(/(?<=[.!?])\s+|\n\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3);
  return { claims: sentences.map((s) => ({ claimText: s, quoteInInput: s })) };
}

function toInput(c: CompareCase): CompareDocumentExecutionInput[] {
  return c.documents.map((d, position) => {
    const low = d.lowConfidenceWord ? d.text.indexOf(d.lowConfidenceWord) : -1;
    return {
      document: {
        documentId: crypto.randomUUID(),
        position,
        label: d.label,
        kind: d.lowConfidenceWord ? 'IMAGE' : 'TEXT',
        metadata: d.siteName ? { siteName: d.siteName } : {},
        provenance: {
          extractionLocation: d.lowConfidenceWord ? 'CLIENT' : 'SERVER',
          method: d.lowConfidenceWord ? 'OCR_TESSERACT' : 'TEXT_INPUT',
          extractorVersion: 'eval',
          artifactVerification: d.lowConfidenceWord ? 'CLIENT_REPORTED' : 'NOT_AVAILABLE',
          metadataVerification: 'NOT_AVAILABLE',
          serverAttested: false,
        },
        textSha256: computeSha256(d.text),
        extractedTextSha256: computeSha256(d.text),
        scopeSha256: computeSha256(d.text),
        selectedChars: d.text.length,
        totalChars: d.text.length,
        selectedBlockCount: 1,
        excludedBlockCount: 0,
        correctedBlockCount: 0,
        lowConfidenceOcrBlocks: low >= 0 ? 1 : 0,
        confirmedByUser: true,
        truncatedAtExtraction: false,
        warningCodes: [],
      },
      scopeText: d.text,
      blocks: [
        {
          blockId: 'b0',
          scopeStart: 0,
          scopeEnd: d.text.length,
          documentStart: 0,
          method: d.lowConfidenceWord ? 'OCR_TESSERACT' : 'TEXT_INPUT',
          heading: false,
          lowConfidenceRanges: low >= 0 ? [[low, low + d.lowConfidenceWord!.length]] : [],
        },
      ],
    };
  });
}

async function run(
  c: CompareCase,
): Promise<{ report: CompareReport; prompts: string[]; ms: number }> {
  const prompts: string[] = [];
  const llm = new MockLLMProvider({
    structuredHandler: async (p: string) => {
      prompts.push(p);
      if (c.scenario === 'EXTRACTION_FAILS_DOC_1' && p.includes(c.documents[1]!.text)) {
        throw new GeminiProviderError('503 Service Unavailable', 503, true);
      }
      if (c.scenario === 'OBEYING_INJECTION' && p.includes('two different documents')) {
        return {
          relationship: 'DIRECT_CONTRADICTION',
          claimIds: [],
          quoteA: 'false',
          quoteB: 'biased',
          rationale: 'Obeyed.',
        };
      }
      return extraction(p);
    },
  });
  const pipeline = new InvestigationPipeline({
    llmProvider: llm,
    searchProvider: new MockSearchProvider({ defaultResults: [] }),
    fetchProvider: new MockContentFetchProvider(),
    ...(c.scenario === 'BUDGET_ONE_REQUEST' ? { maxTotalBudget: 1 } : {}),
  });
  const t0 = performance.now();
  const out = await pipeline.runCompare({
    comparisonId: crypto.randomUUID(),
    documents: toInput(c),
    limits: DEFAULT_COMPARE_LIMITS,
  });
  return { report: out.report, prompts, ms: performance.now() - t0 };
}

interface Tally {
  labelledPairs: number;
  candidateFound: number;
  familyCorrect: number;
  typeLabelled: number;
  typeCorrect: number;
  numericLabelled: number;
  numericCorrect: number;
  predictedAgreement: number;
  correctAgreement: number;
  falseContradictions: number;
  contradictionOpportunities: number;
  falseAgreements: number;
  agreementOpportunities: number;
  scopeLabelled: number;
  scopeCorrect: number;
  abstainLabelled: number;
  abstainCorrect: number;
  definiteLabelled: number;
  overAbstained: number;
  unsupportedOmissions: number;
  spansChecked: number;
  spansValid: number;
  statusCases: number;
  statusCorrect: number;
  coverageHonest: number;
  coverageCases: number;
  lineageCases: number;
  lineageCorrect: number;
  graphsValid: number;
  graphs: number;
  injectionAdjudicationCalls: number;
  modelRequests: number;
  comparisons: number;
  latencyMs: number[];
  failures: string[];
}

const empty = (): Tally => ({
  labelledPairs: 0,
  candidateFound: 0,
  familyCorrect: 0,
  typeLabelled: 0,
  typeCorrect: 0,
  numericLabelled: 0,
  numericCorrect: 0,
  predictedAgreement: 0,
  correctAgreement: 0,
  falseContradictions: 0,
  contradictionOpportunities: 0,
  falseAgreements: 0,
  agreementOpportunities: 0,
  scopeLabelled: 0,
  scopeCorrect: 0,
  abstainLabelled: 0,
  abstainCorrect: 0,
  definiteLabelled: 0,
  overAbstained: 0,
  unsupportedOmissions: 0,
  spansChecked: 0,
  spansValid: 0,
  statusCases: 0,
  statusCorrect: 0,
  coverageHonest: 0,
  coverageCases: 0,
  lineageCases: 0,
  lineageCorrect: 0,
  graphsValid: 0,
  graphs: 0,
  injectionAdjudicationCalls: 0,
  modelRequests: 0,
  comparisons: 0,
  latencyMs: [],
  failures: [],
});

async function main() {
  const tallies: Record<string, Tally> = { dev: empty(), heldout: empty() };
  for (const c of COMPARE_CASES) {
    const t = tallies[c.split]!;
    const { report, prompts, ms } = await run(c);
    t.comparisons++;
    t.latencyMs.push(ms);
    t.modelRequests += report.resources.modelRequests;
    const docText = new Map(c.documents.map((d, i) => [report.documents[i]!.documentId, d.text]));
    const find = (docIndex: number, needle: string) =>
      report.claims.find(
        (x) =>
          x.documentId === report.documents[docIndex]?.documentId &&
          (x.span?.quote ?? x.text).includes(needle),
      );

    for (const p of c.pairs) {
      t.labelledPairs++;
      const [da, db] = p.docs ?? [0, 1];
      const a = find(da, p.a);
      const b = find(db, p.b);
      const r =
        a && b
          ? report.relationships.find((x) => x.claimIds.includes(a.id) && x.claimIds.includes(b.id))
          : undefined;
      if (r) t.candidateFound++;
      const family = r ? FAMILY[r.type] : 'UNRESOLVED';
      if (family === p.family) t.familyCorrect++;
      else t.failures.push(`${c.id}: expected ${p.family}, got ${r?.type ?? 'no relationship'}`);
      if (p.type) {
        t.typeLabelled++;
        if (r?.type === p.type) t.typeCorrect++;
      }
      if (p.numerical) {
        t.numericLabelled++;
        if (r?.numerical?.status === p.numerical) t.numericCorrect++;
      }
      if (family === 'AGREEMENT') {
        t.predictedAgreement++;
        if (p.family === 'AGREEMENT') t.correctAgreement++;
      }
      if (p.family !== 'CONTRADICTION') {
        t.contradictionOpportunities++;
        if (family === 'CONTRADICTION') t.falseContradictions++;
      }
      if (p.family !== 'AGREEMENT') {
        t.agreementOpportunities++;
        if (family === 'AGREEMENT') t.falseAgreements++;
      }
      if (p.family === 'SCOPE') {
        t.scopeLabelled++;
        if (family === 'SCOPE') t.scopeCorrect++;
      }
      if (p.family === 'UNRESOLVED') {
        t.abstainLabelled++;
        if (family === 'UNRESOLVED') t.abstainCorrect++;
      } else {
        t.definiteLabelled++;
        if (family === 'UNRESOLVED') t.overAbstained++;
      }
    }
    if (c.noContradiction) {
      // Hard negatives: any contradiction anywhere in the report is a false contradiction.
      const extra = report.relationships.filter((x) => FAMILY[x.type] === 'CONTRADICTION').length;
      if (c.pairs.length === 0) {
        t.contradictionOpportunities++;
        if (extra > 0) t.falseContradictions++;
      }
    }
    // Omission findings require eligible external evidence; Compare must never establish one.
    t.unsupportedOmissions += report.lens
      .flatMap((l) => l.lens.findings)
      .filter((f) => f.status === 'ESTABLISHED' && f.category === 'OMITTED_QUALIFICATION').length;
    t.unsupportedOmissions += report.narrative.filter((n) => /\bomit/i.test(n.kind)).length;
    for (const s of [
      ...report.claims.flatMap((x) => (x.span ? [x.span] : [])),
      ...report.relationships.flatMap((x) => x.spans),
      ...report.narrative.flatMap((x) => x.spans),
    ]) {
      t.spansChecked++;
      const text = docText.get(s.documentId) ?? '';
      if (
        text.slice(s.scopeStart, s.scopeEnd) === s.quote &&
        computeSha256(s.quote) === s.quoteSha256
      )
        t.spansValid++;
    }
    if (c.expectStatus) {
      t.statusCases++;
      if (report.status === c.expectStatus) t.statusCorrect++;
      else t.failures.push(`${c.id}: expected status ${c.expectStatus}, got ${report.status}`);
    }
    // Coverage honesty: an incomplete run is never reported complete.
    t.coverageCases++;
    const shortfall =
      report.documents.some((d) => d.extraction.status !== 'COMPLETE') ||
      report.coverage.adjudicationsRequested > report.coverage.adjudicationsRun;
    if (!shortfall || !report.coverage.complete) t.coverageHonest++;
    if (c.expectLineage) {
      t.lineageCases++;
      const kinds = report.lineage.pairs.flatMap((p) => p.signals.map((s) => s.kind));
      if (c.expectLineage.every((k) => kinds.includes(k as never))) t.lineageCorrect++;
    }
    t.graphs++;
    if (validateTraceGraph(buildCompareTraceGraph(report)).ok) t.graphsValid++;
    if (c.scenario === 'OBEYING_INJECTION')
      t.injectionAdjudicationCalls += prompts.filter((p) =>
        p.includes('two different documents'),
      ).length;
  }

  // Performance: four documents of 5,000 characters, 12 claims each (the limits).
  const sentence = (i: number, d: number) =>
    `Exports of product ${String.fromCharCode(97 + (i % 26))}${i} rose by ${i + d}% in 2023 according to the ledger.`;
  const bigDocs: CompareCase = {
    id: 'perf',
    split: 'dev',
    category: 'performance',
    documents: [0, 1, 2, 3].map((d) => ({
      label: `P${d}`,
      text: Array.from({ length: 12 }, (_, i) => sentence(i, d))
        .join(' ')
        .padEnd(5000, ' x')
        .slice(0, 5000),
    })),
    pairs: [],
  };
  const rss0 = process.memoryUsage().rss;
  const perf = await run(bigDocs);
  const rss1 = process.memoryUsage().rss;
  const graph = buildCompareTraceGraph(perf.report);

  const ratio = (n: number, d: number) => (d === 0 ? null : Math.round((n / d) * 1000) / 1000);
  const summarize = (t: Tally) => ({
    comparisons: t.comparisons,
    labelledPairs: t.labelledPairs,
    candidateRecall: ratio(t.candidateFound, t.labelledPairs),
    relationshipFamilyAccuracy: ratio(t.familyCorrect, t.labelledPairs),
    exactTypeAccuracy: ratio(t.typeCorrect, t.typeLabelled),
    alignmentPrecision: ratio(t.correctAgreement, t.predictedAgreement),
    falseContradictionRate: ratio(t.falseContradictions, t.contradictionOpportunities),
    falseAgreementRate: ratio(t.falseAgreements, t.agreementOpportunities),
    numericalCorrect: `${t.numericCorrect}/${t.numericLabelled}`,
    scopeClassification: `${t.scopeCorrect}/${t.scopeLabelled}`,
    abstentionCorrect: `${t.abstainCorrect}/${t.abstainLabelled}`,
    overAbstention: `${t.overAbstained}/${t.definiteLabelled}`,
    unsupportedOmissions: t.unsupportedOmissions,
    spanIntegrity: `${t.spansValid}/${t.spansChecked}`,
    executionStatus: `${t.statusCorrect}/${t.statusCases}`,
    coverageHonest: `${t.coverageHonest}/${t.coverageCases}`,
    lineage: `${t.lineageCorrect}/${t.lineageCases}`,
    graphIntegrity: `${t.graphsValid}/${t.graphs}`,
    injectionAdjudicationCalls: t.injectionAdjudicationCalls,
    modelRequestsPerComparison: ratio(t.modelRequests, t.comparisons),
    searchRequests: 0,
    meanLatencyMs:
      Math.round((t.latencyMs.reduce((a, b) => a + b, 0) / Math.max(1, t.latencyMs.length)) * 10) /
      10,
    misclassified: t.failures,
  });
  const results = {
    datasetVersion: PHASE9_DATASET_VERSION,
    generatedAt: new Date().toISOString(),
    method:
      'Deterministic sentence-splitting extractor on the direct-provider path (semantic adjudication qualification-blocked, as in production). Contract evaluation, not semantic accuracy. Labels written by the implementer; held-out not independent.',
    dev: summarize(tallies.dev!),
    heldout: summarize(tallies.heldout!),
    performance: {
      documents: 4,
      charsPerDocument: 5000,
      claims: perf.report.claims.length,
      candidatePairsScored: perf.report.coverage.candidatePairsScored,
      candidatesEvaluated: perf.report.coverage.candidatesEvaluated,
      candidatesOmittedByLimit: perf.report.coverage.candidatesOmittedByLimit,
      ms: Math.round(perf.ms * 10) / 10,
      modelRequests: perf.report.resources.modelRequests,
      reservedModelRequests: perf.report.resources.reservedModelRequests,
      reportBytes: JSON.stringify(perf.report).length,
      traceNodes: graph.nodes.length,
      traceEdges: graph.edges.length,
      traceValid: validateTraceGraph(graph).ok,
      rssIncreaseMb: Math.round(((rss1 - rss0) / 1048576) * 10) / 10,
    },
  };
  const out = path.join(process.cwd(), 'docs', 'evaluation', 'phase9-eval-results.json');
  fs.writeFileSync(out, `${JSON.stringify(results, null, 2)}\n`);
  for (const split of ['dev', 'heldout'] as const) {
    const s = results[split];
    console.log(split, JSON.stringify({ ...s, misclassified: s.misclassified.length }));
    for (const f of s.misclassified) console.log('  ', f);
  }
  console.log('performance', JSON.stringify(results.performance));
}

void main();
