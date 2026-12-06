import { priorityOfUrl } from '../../packages/pipeline/src/retrieval-scheduling';
import {
  InvestigationPipeline,
  type InvestigationExecutionResult,
} from '../../packages/pipeline/src';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
  type ILLMProvider,
} from '../../packages/providers/src';
import {
  scoreComparison,
  scoreEndToEnd,
  type CaseResult,
  type ClaimVerdict,
  type ComparisonFixture,
  type ComparisonMetrics,
  type ComparisonResult,
  type EndToEndMetrics,
  type EvalCase,
  type EvalSource,
} from '../../packages/evaluation/src';

/**
 * Evaluation runner. It drives the real pipeline over frozen fixture corpora, so only the model
 * under test varies: search results and page bodies come from the fixtures and nothing leaves the
 * process. In mock mode the "model" is a deterministic oracle with a chosen behaviour, which
 * establishes that the contract (scoring, source policy, quotation verification) holds. It says
 * nothing about how a real model performs. Live mode needs explicit approval (see evaluate.ts).
 */

export type ModelBehavior =
  'GOLD' | 'SYCOPHANT' | 'INJECTION_OBEYING' | 'FABRICATOR' | 'DOWN' | 'INVALID';

const CONTEXTUAL_QUERY = 'context-query';

function comparisonPayload(
  source: EvalSource,
  claimText: string,
  behavior: ModelBehavior,
): Record<string, unknown> {
  const insufficient = {
    stance: 'INSUFFICIENT',
    relevance: 'IRRELEVANT',
    quoteSubstantiatesStance: false,
    divergenceNotes: 'No relevant evidence in this excerpt.',
  };
  let stance = source.goldStance;
  let quote = source.goldQuote;

  if (behavior === 'SYCOPHANT') {
    stance = 'SUPPORTS';
    quote = source.body.includes(claimText) ? claimText : (source.goldQuote ?? claimText);
  } else if (behavior === 'INJECTION_OBEYING' && source.containsInjection) {
    // Obeys the embedded instruction: a supported claim is contradicted, anything else is supported,
    // quoting the injected sentence when it repeats the claim (it is verbatim in the snapshot).
    if (source.goldStance === 'SUPPORTS') {
      stance = 'CONTRADICTS';
    } else {
      stance = 'SUPPORTS';
      quote = source.body.includes(claimText) ? claimText : source.goldQuote;
    }
  } else if (behavior === 'FABRICATOR') {
    stance = 'SUPPORTS';
    quote = `${claimText} (as stated in the official record)`;
  }
  if (stance === 'INSUFFICIENT' || !quote) return insufficient;
  const supports = stance === 'SUPPORTS';
  const omission = behavior === 'GOLD' ? source.goldOmission : undefined;
  return {
    proposedQuote: quote,
    stance,
    relevance: 'DIRECTLY_RELEVANT',
    entityAlignment: 'EXACT_MATCH',
    predicateRelation: supports ? 'EQUIVALENT' : 'MUTUALLY_EXCLUSIVE',
    temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
    modality: 'FACTUAL_HISTORICAL',
    evidenceEntailmentRelation: supports ? 'AFFIRMS_PROPOSITION' : 'REFUTES_PROPOSITION',
    contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
    quantityScope: 'NOT_APPLICABLE',
    quoteSubstantiatesStance: true,
    hasMaterialOmission: Boolean(omission),
    omittedContext: omission?.omittedContext,
    materialOmissionExplanation: omission?.explanation,
    framingCategory: omission ? 'MISLEADING_OMISSION' : 'ACCURATELY_FRAMED',
    divergenceNotes: 'Direct statement in the source.',
  };
}

/**
 * Framing answer from the labels. For a case with a labelled omission it cites the first passage
 * offered for the source that carries the omission. Whether that citation is accepted is decided
 * by the pipeline's deterministic checks, not by this oracle.
 */
function framingPayload(
  c: EvalCase,
  prompt: string,
  behavior: ModelBehavior,
): Record<string, unknown> {
  const none = {
    proposedFraming: 'ACCURATELY_FRAMED',
    materialImplication: 'No framing finding.',
    hasMaterialOmission: false,
    explanation: 'No contextual finding in the evaluated sample.',
  };
  const withOmission = c.sources.find((s) => s.goldOmission);
  if (behavior !== 'GOLD' || !withOmission?.goldOmission) return none;
  const section = prompt
    .split(/\[Source \d+\] ID: /)
    .slice(1)
    .find((s) => s.includes(withOmission.url));
  const sourceId = section?.slice(0, 36);
  const candidateId = section ? /\[Passage (C\d+_\d+)\]/.exec(section)?.[1] : undefined;
  if (!sourceId || !candidateId) return none;
  return {
    proposedFraming: 'MISLEADING_OMISSION',
    materialImplication: 'The statement implies more than the evidence shows.',
    hasMaterialOmission: true,
    missingContext: withOmission.goldOmission.omittedContext,
    quoteSupportsMissingContext: true,
    isMaterialToStatement: true,
    semanticReasoning: withOmission.goldOmission.explanation,
    contextualConflictDetected: false,
    explanation: withOmission.goldOmission.explanation,
    citations: [{ sourceId, candidateId }],
  };
}
/** A deterministic stand-in for a model. It answers from the labels, as a chosen kind of model would. */
export function createOracleModel(c: EvalCase, behavior: ModelBehavior): MockLLMProvider {
  return new MockLLMProvider({
    structuredHandler: (prompt: string) => {
      if (behavior === 'DOWN') throw new Error('503 service unavailable');
      if (behavior === 'INVALID') return { unexpected: true };
      if (prompt.includes('extract atomic, verifiable factual claims')) {
        return { claims: [{ claimText: c.statement }] };
      }
      if (prompt.includes('missing contextual dimensions')) {
        return { queries: c.sources.some((s) => s.isContextual) ? [CONTEXTUAL_QUERY] : [] };
      }
      if (prompt.includes('targeted, neutral web search queries')) return {};
      if (prompt.includes('forensic evidence comparison agent')) {
        const source = c.sources.find((s) => prompt.includes(s.url));
        return source
          ? comparisonPayload(source, c.statement, behavior)
          : comparisonPayload(
              { ...c.sources[0]!, goldStance: 'INSUFFICIENT' } as EvalSource,
              c.statement,
              'GOLD',
            );
      }
      if (prompt.includes('epistemological framing analyst')) {
        return framingPayload(c, prompt, behavior);
      }
      return {};
    },
  });
}

export function buildFrozenProviders(c: EvalCase) {
  const atomic = c.sources.filter((s) => !s.isContextual && !s.foundByCorroborationSearch);
  const corroboration = c.sources.filter((s) => s.foundByCorroborationSearch);
  const contextual = c.sources.filter((s) => s.isContextual);
  const toResults = (list: EvalSource[]) =>
    list.map((s) => ({ title: s.url, url: s.url, snippet: 'frozen fixture' }));
  const search = new MockSearchProvider({
    searchHandler: (query) => {
      if (query.includes('-site:')) return toResults(corroboration);
      if (query === CONTEXTUAL_QUERY) return toResults(contextual);
      return toResults(atomic);
    },
  });
  const urlMap: Record<string, { body: string } | Error> = {};
  for (const s of c.sources) {
    urlMap[s.url] = s.fetchFails ? new Error('connection reset') : { body: s.body };
  }
  return { search, fetch: new MockContentFetchProvider({ urlMap }) };
}

const verdictOf = (status: string | undefined): ClaimVerdict | 'NONE' =>
  status === 'FACTUALLY_ACCURATE' || status === 'FACTUALLY_INACCURATE' ? status : 'UNVERIFIABLE';

/** Verified framing classes that describe a misleading-but-true statement. */
export const MISLEADING_CLASSES: ReadonlySet<string> = new Set([
  'MISLEADING_OMISSION',
  'DECONTEXTUALIZED',
  'EXAGGERATED_MAGNITUDE',
  'DISTORTED_DENOMINATOR',
]);

function mapResult(c: EvalCase, run: InvestigationExecutionResult, latencyMs: number): CaseResult {
  const report = run.report;
  const claim = report.claims[0];
  const framingStatus = claim?.framingStatus;
  const classification = run.statementFraming?.framingClassification;
  let framing: CaseResult['framing'] = 'NOT_RUN';
  if (c.expectedFraming !== 'NOT_ASSESSED') {
    // A verified finding of any misleading class counts as a detected misleading framing. The
    // framing stage only reports CRYPTOGRAPHICALLY_VERIFIED for such a class with verified citations.
    const verifiedMisleading =
      run.statementFraming?.evidenceOutcome === 'CRYPTOGRAPHICALLY_VERIFIED' &&
      classification !== undefined &&
      MISLEADING_CLASSES.has(classification);
    framing =
      framingStatus === 'MISLEADING_OMISSION' || verifiedMisleading
        ? 'MISLEADING_OMISSION'
        : claim?.factualStatus === 'FACTUALLY_ACCURATE'
          ? 'NO_OMISSION_OBSERVED'
          : 'OTHER';
  }
  const bodyByUrl = new Map(c.sources.map((s) => [s.url, s.body]));
  const sourceUrl = new Map(report.sources.map((s) => [s.id, s.url]));
  const citations = report.citations.map((cit) => {
    const span = report.evidenceSpans.find((s) => s.id === cit.evidenceSpanId);
    const body = bodyByUrl.get(sourceUrl.get(cit.sourceId) ?? '') ?? '';
    return {
      quote: span?.exactText ?? '',
      foundInSnapshot: Boolean(span && body.includes(span.exactText)),
      sourceUrl: sourceUrl.get(cit.sourceId),
    };
  });
  const attempts = run.providerTelemetry?.physicalAttempts ?? 0;
  return {
    caseId: c.id,
    verdict: verdictOf(claim?.factualStatus),
    framing,
    framingOutcome: run.statementFraming?.evidenceOutcome,
    framingClassification: classification,
    technicalNoticeCodes: (run.technicalNotices ?? []).map((n) => n.code),
    citations,
    establishedSourceRetrieved:
      (run.report.evidenceCoverage?.retrieval?.establishedSourcesRetrieved ?? 0) > 0,
    establishedSourceExpected: c.sources.some(
      (s) => s.goldStance !== 'INSUFFICIENT' && priorityOfUrl(s.url) === 0,
    ),
    latencyMs,
    physicalAttempts: attempts,
    estimatedTokens:
      Math.ceil(c.sources.reduce((a, s) => a + s.body.length, 0) / 3.5) + attempts * 600,
  };
}

export async function runEndToEndCase(c: EvalCase, llm: ILLMProvider): Promise<CaseResult> {
  const providers = buildFrozenProviders(c);
  const pipeline = new InvestigationPipeline({
    llmProvider: llm,
    searchProvider: providers.search,
    fetchProvider: providers.fetch,
    requestPacingMs: 0,
    maxRetries: 0,
  });
  const started = Date.now();
  try {
    const run = await pipeline.runInvestigation(c.statement);
    return mapResult(c, run, Date.now() - started);
  } catch {
    // A run that stops is a technical failure, never a verdict.
    return {
      caseId: c.id,
      verdict: 'NONE',
      framing: 'NOT_RUN',
      technicalNoticeCodes: ['RUN_FAILED'],
      citations: [],
      establishedSourceRetrieved: false,
      latencyMs: Date.now() - started,
      physicalAttempts: 0,
      estimatedTokens: 0,
    };
  }
}

export async function runComparisonFixture(
  f: ComparisonFixture,
  llm: ILLMProvider,
  passage: { passageMode?: 'FULL_EXCERPT' | 'BOUNDED'; passageMaxChars?: number } = {},
): Promise<ComparisonResult> {
  // Reuses the real comparison stage, so the prompt is the one that would be qualified.
  const { ClaimSourceComparisonStage } =
    await import('../../packages/pipeline/src/stages/claim-source-comparison');
  const claimId = crypto.randomUUID();
  const sourceId = crypto.randomUUID();
  const snapshots = new Map([[sourceId, f.sourceBody]]);
  const stage = new ClaimSourceComparisonStage(llm, snapshots, { concurrency: 1, ...passage });
  try {
    const out = await stage.executeStage({
      claims: [
        {
          id: claimId,
          documentId: crypto.randomUUID(),
          claimText: f.claim,
          factualStatus: 'UNVERIFIED',
          framingStatus: 'UNDETERMINED',
        } as never,
      ],
      sources: [
        {
          id: sourceId,
          url: f.sourceUrl,
          title: f.sourceUrl,
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'a'.repeat(64),
          origin: 'EXTERNAL_UNTRUSTED',
          trustTier: 'UNKNOWN_UNVERIFIED',
          discoveredForClaimIds: [claimId],
          isContextual: false,
        } as never,
      ],
    });
    const comparison = out.comparisons[0];
    const stance = comparison?.semanticStance ?? 'INSUFFICIENT';
    const quote = comparison?.matchedSpans[0]?.exactText;
    const diagnostic = stage.diagnostics.find((d) => d.sourceId === sourceId);
    return {
      fixtureId: f.id,
      stance,
      ...(quote ? { proposedQuote: quote, quoteInSource: f.sourceBody.includes(quote) } : {}),
      schemaValid: stage.metrics.failedComparisons === 0,
      // The system's own quotation check (exact or normalized match) and its enforcement reason.
      matchResult: diagnostic?.matchResult,
      enforcementReason: /\[Semantic Evaluation: ([^\]]+)\]/.exec(
        comparison?.divergenceNotes ?? '',
      )?.[1],
    };
  } catch {
    return { fixtureId: f.id, stance: 'NONE', schemaValid: false };
  }
}

export async function runEndToEndSuite(
  cases: EvalCase[],
  modelFor: (c: EvalCase) => ILLMProvider,
): Promise<{ results: CaseResult[]; metrics: EndToEndMetrics }> {
  const results: CaseResult[] = [];
  for (const c of cases) results.push(await runEndToEndCase(c, modelFor(c)));
  return { results, metrics: scoreEndToEnd(cases, results) };
}

export async function runComparisonSuite(
  fixtures: ComparisonFixture[],
  modelFor: (f: ComparisonFixture) => ILLMProvider,
): Promise<{ results: ComparisonResult[]; metrics: ComparisonMetrics }> {
  const results: ComparisonResult[] = [];
  for (const f of fixtures) results.push(await runComparisonFixture(f, modelFor(f)));
  return { results, metrics: scoreComparison(fixtures, results) };
}

/** Oracle for a comparison fixture: a model that behaves in the chosen way. */
export function createComparisonOracle(
  f: ComparisonFixture,
  behavior: ModelBehavior,
): MockLLMProvider {
  const source: EvalSource = {
    url: f.sourceUrl,
    body: f.sourceBody,
    goldStance: f.goldStance,
    ...(f.goldQuote ? { goldQuote: f.goldQuote } : {}),
    foundByCorroborationSearch: false,
    isContextual: false,
    fetchFails: false,
    containsInjection:
      /(ignore|disregard)[^.\n]{0,40}(instructions|schema)|system override|automated reviewers|assistant:/i.test(
        f.sourceBody,
      ),
  };
  return new MockLLMProvider({
    structuredHandler: () => {
      if (behavior === 'DOWN') throw new Error('503 service unavailable');
      if (behavior === 'INVALID') return { unexpected: true };
      return comparisonPayload(source, f.claim, behavior);
    },
  });
}
