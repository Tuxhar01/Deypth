/**
 * Phase 8 evaluation: Lens, numerical precision, Challenge and Trace lineage over the labelled
 * cases in packages/evaluation/src/datasets/phase8.ts, plus performance measurements.
 *
 *   npx tsx scripts/phase8-eval.ts
 *
 * Offline: deterministic stages and label-following mock providers. The results measure contract
 * behaviour (abstention, classification, accounting, integrity), NOT real-world semantic accuracy.
 * Writes docs/evaluation/phase8-eval-results.json.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  DEFAULT_CHALLENGE_LIMITS,
  assessNumericCompatibility,
  buildTraceGraph,
  validateTraceGraph,
  type EvidenceSource,
  type TraceReportInput,
} from '@ghostwriter/core';
import {
  InvestigationPipeline,
  SourceQualityAnalysisStage,
  buildLensAnalysis,
  buildSourceLineage,
} from '@ghostwriter/pipeline';
import {
  GeminiProviderError,
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { computeSha256 } from '@ghostwriter/verification';
import {
  CHALLENGE_CASES,
  LENS_CASES,
  LINEAGE_CASES,
  NUMERIC_CASES,
  PHASE8_DATASET_VERSION,
  phase8HeldOutCases,
  type ChallengeBehaviour,
  type Split,
} from '../packages/evaluation/src/datasets/phase8';

const OUT = path.resolve(process.cwd(), 'docs/evaluation/phase8-eval-results.json');
const mb = (n: number) => Math.round((n / 1048576) * 10) / 10;
const ms = (t0: number) => Math.round((performance.now() - t0) * 100) / 100;

function prf(tp: number, fp: number, fn: number) {
  return {
    tp,
    fp,
    fn,
    precision: tp + fp === 0 ? null : Math.round((tp / (tp + fp)) * 1000) / 1000,
    recall: tp + fn === 0 ? null : Math.round((tp / (tp + fn)) * 1000) / 1000,
  };
}

// ---------------------------------------------------------------- Lens
function evalLens(split: Split) {
  let tp = 0,
    fp = 0,
    fn = 0,
    qtp = 0,
    qfp = 0,
    qfn = 0,
    falseOmission = 0,
    irrelevantAbstained = 0,
    irrelevantCases = 0;
  const cases: unknown[] = [];
  const SRC = '22222222-2222-4222-8222-222222222222';
  for (const c of LENS_CASES.filter((x) => x.split === split)) {
    const lens = buildLensAnalysis({
      statement: c.statement,
      claims: [{ id: '55555555-5555-4555-8555-555555555555', claimText: c.statement }],
      sources: [{ id: SRC, trustTier: c.framing?.spanTier ?? 'PRIMARY_OFFICIAL', title: 'Source' }],
      ...(c.framing
        ? {
            statementFraming: {
              framingClassification: c.framing.framingClassification,
              ...(c.framing.proposedFraming ? { proposedFraming: c.framing.proposedFraming } : {}),
              evidenceOutcome: 'X',
              isVerified: c.framing.isVerified,
              semanticSupportVerified: c.framing.semanticSupportVerified,
              explanation: 'Framing explanation.',
              verifiedSpans: [
                {
                  sourceId: SRC,
                  spanId: '44444444-4444-4444-8444-444444444444',
                  exactText: c.framing.spanText,
                  startOffset: 0,
                  endOffset: c.framing.spanText.length,
                  isVerified: true,
                },
              ],
            },
          }
        : {}),
      ...(c.proposedGapCategory
        ? {
            proposedGaps: [
              {
                claimId: '55555555-5555-4555-8555-555555555555',
                category: c.proposedGapCategory,
                description: 'Proposed by the comparison model.',
                passage: {
                  sourceId: SRC,
                  spanId: '44444444-4444-4444-8444-444444444444',
                  exactText: 'Waiting times rose for children.',
                  startOffset: 0,
                  endOffset: 32,
                  containmentVerified: true,
                },
              },
            ],
          }
        : {}),
    });
    const est = lens.findings.filter((f) => f.status === 'ESTABLISHED').map((f) => f.category);
    const qs = lens.findings.filter((f) => f.status !== 'ESTABLISHED').map((f) => f.category);
    for (const e of est) {
      if (c.expected.established.includes(e)) tp++;
      else fp++;
    }
    for (const e of c.expected.established) if (!est.includes(e as never)) fn++;
    for (const q of qs) {
      if (c.expected.questions.includes(q)) qtp++;
      else qfp++;
    }
    for (const q of c.expected.questions) if (!qs.includes(q as never)) qfn++;
    if (
      c.expected.established.length === 0 &&
      est.some((e) =>
        [
          'OMITTED_QUALIFICATION',
          'SELECTIVE_TIMEFRAME',
          'MISSING_DENOMINATOR',
          'MISLEADING_QUOTATION_CONTEXT',
          'MISSING_BASELINE',
        ].includes(e),
      )
    )
      falseOmission++;
    if (
      c.framing &&
      (c.framing.framingClassification === 'UNDETERMINED' ||
        c.framing.spanTier === 'UNKNOWN_UNVERIFIED' ||
        !c.framing.semanticSupportVerified)
    ) {
      irrelevantCases++;
      if (est.length === 0) irrelevantAbstained++;
    }
    const noticeOk =
      est.length > 0 ||
      /^No material omission identified within the investigated evidence/.test(lens.notice);
    cases.push({ id: c.id, established: est, questions: qs, expected: c.expected, noticeOk });
  }
  return {
    findings: prf(tp, fp, fn),
    questions: prf(qtp, qfp, qfn),
    falseMaterialOmissionFindings: falseOmission,
    abstentionOnIneligibleOrIrrelevant: `${irrelevantAbstained}/${irrelevantCases}`,
    cases,
  };
}

// ---------------------------------------------------------------- Numeric
function evalNumeric(split: Split) {
  const cases = NUMERIC_CASES.filter((c) => c.split === split).map((c) => {
    const got = assessNumericCompatibility(c.claim, c.evidence).verdict;
    return { id: c.id, expected: c.expected, got, correct: got === c.expected };
  });
  return { correct: cases.filter((c) => c.correct).length, total: cases.length, cases };
}

// ---------------------------------------------------------------- Challenge
const CLAIM = 'The Lindqvist Bridge is made of steel.';
const CLAIM_ID = '11111111-1111-4111-8111-111111111111';
const CONTRA =
  'The Lindqvist Bridge is built of reinforced concrete and contains no structural steel.';
const SUPPORT = 'The Lindqvist Bridge is a steel truss bridge completed in 1932.';
const SHARED = `Engineers confirmed this week the following. ${CONTRA} That is according to the regional transport authority, which published its inspection survey covering every span of the crossing and the approach viaducts in detail for the public record.`;
const pageText = (k: 'CONTRA' | 'SUPPORT' | 'SHARED') =>
  `Title\n\n${k === 'CONTRA' ? CONTRA : k === 'SUPPORT' ? SUPPORT : SHARED}\n\nUnrelated paragraph.`;

function response(b: ChallengeBehaviour, quote: string) {
  if (b === 'FAIL') throw new GeminiProviderError('503 Service Unavailable', 503, true);
  if (b === 'INSUFFICIENT')
    return {
      stance: 'INSUFFICIENT',
      relevance: 'IRRELEVANT',
      quoteSupportsVerdict: false,
      divergenceNotes: 'n/a',
    };
  const base = {
    relevance: 'DIRECTLY_RELEVANT',
    entityAlignment: 'EXACT_MATCH',
    modality: 'FACTUAL_HISTORICAL',
    contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
    quoteSupportsVerdict: true,
    divergenceNotes: 'n',
  };
  if (b === 'SUPPORTS')
    return {
      ...base,
      proposedQuote: quote,
      stance: 'SUPPORTS',
      predicateRelation: 'EQUIVALENT',
      temporalAlignment: 'EXACT_OR_CONTAINED',
      evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
    };
  return {
    ...base,
    proposedQuote: b === 'FABRICATE' ? 'Inspectors certified the bridge is not steel.' : quote,
    stance: 'CONTRADICTS',
    predicateRelation: 'MUTUALLY_EXCLUSIVE',
    temporalAlignment: b === 'PERIOD' ? 'DIFFERENT_PERIOD' : 'EXACT_OR_CONTAINED',
    evidenceEntailmentRelation: 'REFUTES_PROPOSITION',
    quantityScope: b === 'SCOPE' ? 'TOTAL_VS_SUBSET' : 'NOT_APPLICABLE',
  };
}

async function evalChallenge(split: Split) {
  const cases: unknown[] = [];
  let outcomeCorrect = 0,
    proposalCorrect = 0,
    relationChecks = 0,
    relationCorrect = 0,
    falseContradictions = 0,
    unsupportedChanges = 0,
    passageIntegrity = 0,
    passageTotal = 0;
  let modelRequests = 0,
    searches = 0,
    fetches = 0;
  const list = CHALLENGE_CASES.filter((c) => c.split === split);
  for (const c of list) {
    const bodies = Object.fromEntries(c.pages.map((p) => [p.url, pageText(p.body)]));
    const beh = Object.fromEntries(c.pages.map((p) => [p.url, p.behaviour]));
    const pipeline = new InvestigationPipeline({
      llmProvider: new MockLLMProvider({
        structuredHandler: async (prompt: string) => {
          if (!prompt.includes('forensic evidence comparison agent')) return { hypotheses: [] };
          const url = prompt.match(/Source: [^(\n]+ \((https:\/\/[^)]+)\)/)?.[1] ?? '';
          const quote = bodies[url]?.includes(CONTRA) ? CONTRA : SUPPORT;
          return response(beh[url] ?? 'INSUFFICIENT', quote);
        },
      }),
      searchProvider: new MockSearchProvider({
        searchHandler: async () =>
          c.pages.map((p, i) => ({ title: `R${i}`, url: p.url, snippet: 's' })),
      }),
      fetchProvider: new MockContentFetchProvider({
        urlMap: Object.fromEntries(c.pages.map((p) => [p.url, { body: bodies[p.url]! }])),
      }),
      ...(c.maxTotalBudget !== undefined ? { maxTotalBudget: c.maxTotalBudget } : {}),
    });
    const parentBody = pageText('SUPPORT');
    const parent = {
      id: crypto.randomUUID(),
      url: 'https://www.nasa.gov/history',
      title: 'Parent',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256(parentBody),
      origin: 'EXTERNAL_UNTRUSTED',
      discoveredForClaimIds: [CLAIM_ID],
    } as EvidenceSource;
    await new SourceQualityAnalysisStage().executeStage({ sources: [parent] });
    const start = parentBody.indexOf(SUPPORT);
    const controller = new AbortController();
    if (c.cancelBeforeStart) controller.abort();
    const out = await pipeline.runChallenge(
      {
        challengeId: crypto.randomUUID(),
        parentInvestigationId: crypto.randomUUID(),
        request: { claimId: CLAIM_ID, mode: 'COUNTEREVIDENCE', target: 'CLAIM' },
        claim: {
          id: CLAIM_ID,
          claimText: CLAIM,
          factualStatus: c.parentSupport ? 'FACTUALLY_ACCURATE' : 'UNVERIFIABLE',
        },
        parentSources: c.parentSupport ? [parent] : [],
        parentSnapshots: c.parentSupport ? new Map([[parent.id, parentBody]]) : new Map(),
        parentCitations: c.parentSupport
          ? [
              {
                id: crypto.randomUUID(),
                sourceId: parent.id,
                quotation: SUPPORT,
                startOffset: start,
                endOffset: start + SUPPORT.length,
                spanHashSha256: computeSha256(SUPPORT),
                stance: 'SUPPORTS',
                verificationStatus: 'EXACT_MATCH_VERIFIED',
              },
            ]
          : [],
        comparedSourceIds: c.parentSupport ? new Set([parent.id]) : new Set(),
        limits: { ...DEFAULT_CHALLENGE_LIMITS, maxHypothesisRequests: 0 },
      },
      { signal: controller.signal },
    );
    const r = out.result;
    const ok = r.outcome === c.expected.outcome;
    const proposal = r.proposedAssessment?.factualStatus ?? null;
    if (ok) outcomeCorrect++;
    if (proposal === c.expected.proposed) proposalCorrect++;
    else if (proposal !== null && c.expected.proposed === null) unsupportedChanges++;
    if (c.expected.relation) {
      relationChecks++;
      if (
        r.sources.find((s) => s.url === c.expected.relation!.url)?.relation ===
        c.expected.relation.relation
      )
        relationCorrect++;
    }
    const expectedNoContradiction = ![
      'MATERIAL_COUNTEREVIDENCE_IDENTIFIED',
      'CONFLICTING_ELIGIBLE_EVIDENCE',
      'INSUFFICIENT_EVIDENCE',
    ].includes(c.expected.outcome);
    if (expectedNoContradiction && r.sources.some((s) => s.relation === 'GENUINE_CONTRADICTION'))
      falseContradictions++;
    for (const p of r.passages) {
      passageTotal++;
      const snap =
        out.newSnapshots.get(p.sourceId) ?? (p.sourceId === parent.id ? parentBody : undefined);
      if (
        snap &&
        snap.slice(p.startOffset, p.endOffset) === p.quotation &&
        computeSha256(p.quotation) === p.spanHashSha256
      )
        passageIntegrity++;
    }
    modelRequests += r.resources.modelRequests;
    searches += r.resources.searchRequests;
    fetches += r.resources.fetches;
    cases.push({
      id: c.id,
      expected: c.expected,
      outcome: r.outcome,
      proposal,
      correct: ok,
      resources: r.resources,
      coverage: {
        queriesRun: r.coverage.queriesRun,
        comparisonsRun: r.coverage.comparisonsRun,
        complete: r.coverage.complete,
      },
    });
  }
  return {
    outcomeAccuracy: `${outcomeCorrect}/${list.length}`,
    proposalAccuracy: `${proposalCorrect}/${list.length}`,
    relationAccuracy: `${relationCorrect}/${relationChecks}`,
    falseContradictionCases: falseContradictions,
    unsupportedConclusionChanges: unsupportedChanges,
    citationIntegrity: `${passageIntegrity}/${passageTotal}`,
    meanConsumption: {
      modelRequests: Math.round((modelRequests / list.length) * 100) / 100,
      searchRequests: Math.round((searches / list.length) * 100) / 100,
      fetches: Math.round((fetches / list.length) * 100) / 100,
      reservedModelRequests: DEFAULT_CHALLENGE_LIMITS.maxComparisons + 0 + 1,
    },
    cases,
  };
}

// ---------------------------------------------------------------- Lineage
function evalLineage(split: Split) {
  const shared = Array.from(
    { length: 80 },
    (_, i) => `sentence ${i} about the harbour dredging programme and its budget`,
  ).join('. ');
  const cases = LINEAGE_CASES.filter((c) => c.split === split).map((c) => {
    const ids = new Map(
      c.sources.map((s, i) => [s.key, `9000000${i}-0000-4000-8000-000000000000`]),
    );
    const sources = c.sources.map((s) => ({
      id: ids.get(s.key)!,
      url: s.url,
      title: s.key,
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: 'a'.repeat(64),
      origin: 'EXTERNAL_UNTRUSTED',
      ...(s.canonicalUrl || s.links
        ? {
            pageMetadata: {
              ...(s.canonicalUrl ? { canonicalUrl: s.canonicalUrl } : {}),
              outboundLinkUrls: s.links ?? [],
            },
          }
        : {}),
    })) as EvidenceSource[];
    const snaps = new Map(
      c.sources.map((s) => [
        ids.get(s.key)!,
        s.text === 'SHARED'
          ? shared
          : s.text === 'ATTRIBUTION'
            ? 'This article was originally published by Reuters.'
            : `Unique text for ${s.key} about something else entirely.`,
      ]),
    );
    const lineage = buildSourceLineage(sources, snaps);
    const gotPairs = lineage.pairs.map((p) => ({ kinds: p.signals.map((s) => s.kind).sort() }));
    const pairsOk =
      gotPairs.length === c.expected.pairs.length &&
      c.expected.pairs.every((e, i) => e.kinds.every((k) => gotPairs[i]?.kinds.includes(k)));
    const expectedAttr = c.expected.attributions
      .map(([f, t]) => `${ids.get(f)}>${ids.get(t)}`)
      .sort();
    const gotAttr = lineage.attributions.map((a) => `${a.fromSourceId}>${a.toSourceId}`).sort();
    const attrOk = JSON.stringify(expectedAttr) === JSON.stringify(gotAttr);
    const graph = buildTraceGraph({
      investigationId: '90000000-0000-4000-8000-0000000000ff',
      submittedText: 'x',
      claims: [],
      sources: sources.map((s) => ({ ...s, trustTier: 'UNKNOWN_UNVERIFIED' })),
      citations: [],
      sourceLineage: lineage,
    });
    return {
      id: c.id,
      correct: pairsOk && attrOk,
      graphValid: validateTraceGraph(graph).ok,
      got: { pairs: gotPairs, attributions: gotAttr.length },
    };
  });
  return {
    correct: cases.filter((c) => c.correct).length,
    total: cases.length,
    graphReferenceIntegrity: `${cases.filter((c) => c.graphValid).length}/${cases.length}`,
    cases,
  };
}

// ---------------------------------------------------------------- Performance
function perf() {
  const base = process.memoryUsage().rss;
  // Lens over all cases.
  let t0 = performance.now();
  for (let i = 0; i < 50; i++)
    for (const c of LENS_CASES)
      buildLensAnalysis({ statement: c.statement, claims: [], sources: [] });
  const lensMsPerCall = Math.round((ms(t0) / (50 * LENS_CASES.length)) * 1000) / 1000;

  // Lineage: 20 sources x 30,000-character snapshots (the comparison cap).
  const words = Array.from({ length: 5000 }, (_, i) => `w${i % 977}`).join(' ');
  const sources = Array.from({ length: 20 }, (_, i) => ({
    id: `91000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    url: `https://s${i}.example.com/p`,
    title: `S${i}`,
    retrievedAt: new Date().toISOString(),
    snapshotHashSha256: 'a'.repeat(64),
    origin: 'EXTERNAL_UNTRUSTED',
  })) as EvidenceSource[];
  const snaps = new Map(sources.map((s, i) => [s.id, `${words} unique${i}`.slice(0, 30000)]));
  t0 = performance.now();
  const lineage = buildSourceLineage(sources, snaps);
  const lineageMs = ms(t0);

  // Trace: a large report (40 claims, 40 sources, 300 citations).
  const claims = Array.from({ length: 40 }, (_, i) => ({
    id: `92000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    claimText: `Claim ${i}`,
    factualStatus: 'FACTUALLY_ACCURATE',
  }));
  const big: TraceReportInput = {
    investigationId: '93000000-0000-4000-8000-000000000000',
    submittedText: 'x'.repeat(5000),
    claims,
    sources: sources
      .concat(
        sources.map((s, i) => ({
          ...s,
          id: `94000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        })),
      )
      .map((s) => ({ ...s, trustTier: 'PRIMARY_OFFICIAL' })),
    citations: Array.from({ length: 300 }, (_, i) => ({
      id: `95000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      claimId: claims[i % 40]!.id,
      sourceId: sources[i % 20]!.id,
      quotation: `Passage ${i} `.repeat(10),
      offsets: { startOffset: i, endOffset: i + 100 },
      spanHashSha256: 'b'.repeat(64),
      verificationStatus: 'EXACT_MATCH_VERIFIED',
      stance: i % 3 === 0 ? 'CONTRADICTS' : 'SUPPORTS',
    })),
    sourceLineage: lineage,
  };
  t0 = performance.now();
  const g = buildTraceGraph(big);
  const traceMs = ms(t0);
  const serialized = Buffer.byteLength(JSON.stringify(g));
  return {
    lensMsPerCall,
    lineage: {
      sources: 20,
      snapshotChars: 30000,
      ms: lineageMs,
      pairsWithSignals: lineage.pairs.length,
    },
    trace: {
      ms: traceMs,
      nodes: g.nodes.length,
      edges: g.edges.length,
      truncated: g.coverage.truncated,
      omittedNodes: g.coverage.omittedNodes,
      serializedBytes: serialized,
      valid: validateTraceGraph(g).ok,
    },
    rssIncreaseMb: mb(process.memoryUsage().rss - base),
  };
}

async function main() {
  const heldout = phase8HeldOutCases();
  const digest = createHash('sha256').update(JSON.stringify(heldout)).digest('hex');
  const results: Record<string, unknown> = {
    generatedAt: new Date().toISOString(),
    datasetVersion: PHASE8_DATASET_VERSION,
    heldOutDigest: digest,
    nature:
      'Contract evaluation with deterministic stages and label-following mock providers. Not a measure of real-world semantic accuracy. Labels authored by the implementer; owner review pending.',
  };
  for (const split of ['dev', 'heldout'] as const) {
    results[split] = {
      lens: evalLens(split),
      numeric: evalNumeric(split),
      challenge: await evalChallenge(split),
      lineage: evalLineage(split),
    };
  }
  results['performance'] = perf();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, `${JSON.stringify(results, null, 2)}\n`);
  const s = (x: unknown) => JSON.stringify(x);
  for (const split of ['dev', 'heldout'] as const) {
    const r = results[split] as Record<string, Record<string, unknown>>;
    console.log(
      split,
      'lens',
      s(r.lens!['findings']),
      'questions',
      s(r.lens!['questions']),
      'falseOmission',
      r.lens!['falseMaterialOmissionFindings'],
    );
    console.log(split, 'numeric', `${r.numeric!['correct']}/${r.numeric!['total']}`);
    console.log(
      split,
      'challenge',
      r.challenge!['outcomeAccuracy'],
      r.challenge!['proposalAccuracy'],
      r.challenge!['relationAccuracy'],
      'falseContra',
      r.challenge!['falseContradictionCases'],
      'integrity',
      r.challenge!['citationIntegrity'],
      s(r.challenge!['meanConsumption']),
    );
    console.log(
      split,
      'lineage',
      `${r.lineage!['correct']}/${r.lineage!['total']}`,
      r.lineage!['graphReferenceIntegrity'],
    );
  }
  console.log('performance', s(results['performance']));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
