import {
  ANALYSIS_VERSIONS,
  ChallengeResultSchema,
  type AlternativeExplanation,
  type AtomicClaim,
  type ChallengeLimits,
  type ChallengePassage,
  type ChallengeRequest,
  type ChallengeResult,
  type ChallengeSource,
  type ChallengeStrategy,
  type ChallengeStrategyKind,
  type ClaimSourceComparison,
  type CounterevidenceRelation,
  type DiscoveredSourceCandidate,
  type EvidenceSource,
  type EvidenceSpan,
} from '@ghostwriter/core';
import type {
  IContentFetchProvider,
  ILLMProvider,
  ISearchProvider,
  ProviderBudgetCoordinator,
} from '@ghostwriter/providers';
import {
  classifyProviderFailure,
  isPrioritizedProvider,
  providerHasQualifiedRoute,
  validateUrlForSsrf,
} from '@ghostwriter/providers';
import { computeSha256, DeterministicSpanVerifier } from '@ghostwriter/verification';
import { LLM_TASKS } from '../llm-task-config';
import {
  assessFactualEvidence,
  classifyEvidenceSource,
  detectDependenceSignals,
  isEligibleEvidenceSource,
  isFramingEligibleSource,
  type EvidenceItem,
} from '../policy/evidence-policy';
import { getRegisteredDomain } from '../policy/registered-domain';
import { fenceUntrusted, UNTRUSTED_CONTENT_NOTICE } from '../prompt-safety';
import { priorityOfUrl } from '../retrieval-scheduling';
import { ClaimSourceComparisonStage } from '../stages/claim-source-comparison';
import { EvidenceCollectionStage, normalizeUrl } from '../stages/evidence-collection';
import { SourceQualityAnalysisStage } from '../stages/source-quality-analysis';

/**
 * Challenge: a bounded, user-triggered counterevidence investigation of one claim.
 *
 * It reuses the investigation's own machinery and nothing else: the same search, SSRF-safe
 * fetch, source-quality classification, comparison stage (with its deterministic stance gate),
 * span verification and evidence policy, all under one budget coordinator. Search queries are
 * deterministic templates (no model writes them), several of them neutral, so the search does
 * not assume that a contradiction exists. The only optional model call proposes
 * alternative-explanation hypotheses, which are labelled MODEL_INFERRED and used only as search
 * prompts.
 *
 * The parent investigation is never modified. Any change of verdict is a proposal made by the
 * unchanged evidence policy over the parent's and the new evidence together.
 */

export interface ParentCitationInput {
  id: string;
  sourceId: string;
  quotation: string;
  startOffset: number;
  endOffset: number;
  spanHashSha256: string;
  evidenceSpanId?: string;
  stance?: 'SUPPORTS' | 'CONTRADICTS';
  verificationStatus: string;
}

export interface ChallengeExecutionInput {
  challengeId: string;
  parentInvestigationId: string;
  request: ChallengeRequest;
  claim: { id: string; claimText: string; factualStatus: string };
  parentSources: EvidenceSource[];
  parentSnapshots: Map<string, string>;
  /** Verified citations of the parent report for the target claim. */
  parentCitations: ParentCitationInput[];
  /** Parent sources already compared with this claim (they are not compared again). */
  comparedSourceIds: Set<string>;
  limits: ChallengeLimits;
}

export interface ChallengeDeps {
  llmProvider: ILLMProvider;
  searchProvider: ISearchProvider;
  fetchProvider: IContentFetchProvider;
  coordinator?: ProviderBudgetCoordinator;
  signal?: AbortSignal;
  /** Epoch ms after which no new search, fetch or model request starts. */
  deadlineEpochMs?: number;
  fetchTimeoutMs?: number;
  now?: () => Date;
}

export interface ChallengeExecutionOutput {
  result: ChallengeResult;
  /** Newly retrieved sources and snapshots, for persistence under the Challenge record. */
  newSources: EvidenceSource[];
  newSnapshots: Map<string, string>;
  comparisons: ClaimSourceComparison[];
  cancelled: boolean;
}

const SEARCH_RESULTS_PER_QUERY = 10;
const SEARCH_TIMEOUT_MS = 12000;
const MIN_REMAINING_MS = 8000;
const MAX_PER_DOMAIN = 2;
const MAX_REUSED_COMPARISONS = 3;

const STRATEGY_PLAN: Record<ChallengeRequest['mode'], ChallengeStrategyKind[]> = {
  COUNTEREVIDENCE: [
    'NEUTRAL_VERIFICATION',
    'PRIMARY_RECORDS',
    'CORRECTIONS_AND_RETRACTIONS',
    'FACT_CHECKS',
  ],
  SCOPE_QUALIFICATION: [
    'NEUTRAL_VERIFICATION',
    'SCOPE_AND_DEFINITIONS',
    'QUALIFYING_EVIDENCE',
    'PRIMARY_RECORDS',
  ],
  ALTERNATIVE_EXPLANATION: [
    'NEUTRAL_VERIFICATION',
    'ALTERNATIVE_EXPLANATION',
    'ALTERNATIVE_EXPLANATION',
    'PRIMARY_RECORDS',
  ],
};

const TEMPLATE_SUFFIX: Partial<Record<ChallengeStrategyKind, string>> = {
  NEUTRAL_VERIFICATION: '',
  PRIMARY_RECORDS: ' official data report',
  CORRECTIONS_AND_RETRACTIONS: ' correction',
  FACT_CHECKS: ' fact check',
  SCOPE_AND_DEFINITIONS: ' definition methodology',
  QUALIFYING_EVIDENCE: ' context limitations',
  ALTERNATIVE_EXPLANATION: ' other factors',
};

/** A search query base from the claim: plain words, no operators, bounded length. */
export function challengeQueryBase(claimText: string): string {
  return sanitizeQuery(claimText).slice(0, 120).trim();
}

/** Removes search operators and markup so untrusted text cannot steer the search engine. */
export function sanitizeQuery(text: string): string {
  return text
    .replace(/\b(site|inurl|intitle|filetype|link|cache|related):\S*/gi, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/["'`<>{}[\]\\|^~*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildChallengeQuery(
  kind: ChallengeStrategyKind,
  claimText: string,
  hypothesisQuery?: string,
): string {
  if (kind === 'ALTERNATIVE_EXPLANATION' && hypothesisQuery) {
    return sanitizeQuery(hypothesisQuery).slice(0, 160);
  }
  return `${challengeQueryBase(claimText)}${TEMPLATE_SUFFIX[kind] ?? ''}`.trim();
}

/**
 * Deterministic relation of one compared source to the claim, from the comparison's effective
 * stance, the model's proposed stance and the reasons the deterministic gate recorded. Model text
 * is never parsed; only the gate's own reason strings are.
 */
export function classifyRelation(
  comp: ClaimSourceComparison | undefined,
  source: EvidenceSource,
  hasVerifiedPassage: boolean,
): { relation: CounterevidenceRelation; basis: string } {
  if (!comp)
    return { relation: 'NOT_COMPARED', basis: 'Not compared within the comparison limit.' };
  const eligible = isEligibleEvidenceSource(source);
  if (comp.semanticStance === 'CONTRADICTS' && hasVerifiedPassage) {
    return eligible
      ? {
          relation: 'GENUINE_CONTRADICTION',
          basis: 'Contradiction passed the deterministic stance gate with a verified passage.',
        }
      : {
          relation: 'UNSUPPORTED_OBJECTION',
          basis:
            'Contradicting passage from a source the policy does not allow to establish or corroborate a conclusion.',
        };
  }
  if (comp.semanticStance === 'SUPPORTS' && hasVerifiedPassage) {
    if (
      comp.framingMetadata?.verificationOutcome === 'VERIFIED_MATERIAL_OMISSION' &&
      isFramingEligibleSource(source)
    ) {
      return {
        relation: 'MATERIAL_QUALIFICATION',
        basis:
          'Supports the claim but a verified passage from an established source adds a qualification.',
      };
    }
    return {
      relation: 'SUPPORTS_ORIGINAL',
      basis: 'Support passed the deterministic stance gate with a verified passage.',
    };
  }
  if (comp.proposedStance === 'CONTRADICTS') {
    const reasons = (comp.stanceGateReasons ?? []).join(' ');
    if (/DIFFERENT_MEASUREMENT_BASIS|DESIGN_VS_FINAL|measurement basis/i.test(reasons)) {
      return {
        relation: 'METHODOLOGICAL_DISAGREEMENT',
        basis: 'Proposed contradiction withheld: different measurement basis.',
      };
    }
    if (/temporal|future plans/i.test(reasons)) {
      return {
        relation: 'DIFFERENT_PERIOD',
        basis: 'Proposed contradiction withheld: the evidence concerns a different period.',
      };
    }
    if (/scope|subset|capacity|TOTAL_VS_SUBSET|geograph|entity alignment/i.test(reasons)) {
      return {
        relation: 'SCOPE_MISMATCH',
        basis: 'Proposed contradiction withheld: different scope, subset or entity.',
      };
    }
    return {
      relation: 'UNSUPPORTED_OBJECTION',
      basis:
        'A contradiction was proposed but not substantiated by a verified passage that passed the stance gate.',
    };
  }
  return { relation: 'NOT_RELEVANT', basis: 'No stance-bearing evidence about the claim.' };
}

interface Hypothesis {
  id: string;
  text: string;
  searchQuery: string;
}

export class ChallengeStage {
  constructor(private deps: ChallengeDeps) {}

  private remainingMs(): number {
    const caps: number[] = [];
    const cap = this.deps.coordinator?.getDispatchTimeCapMs('COMPARISON');
    if (cap !== undefined) caps.push(cap);
    if (this.deps.deadlineEpochMs !== undefined) caps.push(this.deps.deadlineEpochMs - Date.now());
    return caps.length > 0 ? Math.min(...caps) : Number.POSITIVE_INFINITY;
  }

  private stopReason(): 'SKIPPED_DEADLINE' | 'SKIPPED_BUDGET' | null {
    if (this.deps.signal?.aborted) return 'SKIPPED_DEADLINE';
    if (this.remainingMs() < MIN_REMAINING_MS) return 'SKIPPED_DEADLINE';
    const remaining = this.deps.coordinator?.getRemainingBudget();
    if (remaining !== undefined && remaining <= 0) return 'SKIPPED_BUDGET';
    return null;
  }

  private async proposeHypotheses(
    claimText: string,
    max: number,
  ): Promise<{ hypotheses: Hypothesis[]; note?: string }> {
    if (max <= 0)
      return { hypotheses: [], note: 'Hypothesis generation is disabled by the Challenge limits.' };
    // Qualification gate, independent of configuration: the hypothesis prompt runs only when the
    // serving provider can show a qualified route for this exact task and prompt version. A direct
    // provider has no qualification registry and is always refused (fail closed).
    const { task, promptVersion } = LLM_TASKS.challengeHypotheses;
    if (!providerHasQualifiedRoute(this.deps.llmProvider, task, promptVersion))
      return {
        hypotheses: [],
        note: `Alternative-explanation hypotheses were not generated: the prompt ${promptVersion} is not qualified for any configured model.`,
      };
    if (this.stopReason())
      return { hypotheses: [], note: 'No time or request budget remained for hypotheses.' };
    if (isPrioritizedProvider(this.deps.llmProvider))
      this.deps.llmProvider.setPriority('PRELIMINARY');
    const prompt = `You help an evidence investigator look for alternative explanations.
List up to 2 alternative explanations that, if true, would explain the situation described by the claim differently. For each, give a short neutral web search query that would find evidence about it.
Do not judge whether the claim is true. Do not invent facts, sources or figures.

${UNTRUSTED_CONTENT_NOTICE}

Claim:
${fenceUntrusted('CLAIM', claimText)}`;
    try {
      const res = await this.deps.llmProvider.generateStructured<{
        hypotheses?: Array<{ explanation?: unknown; searchQuery?: unknown }>;
      }>(prompt, '{ "hypotheses": [ { "explanation": "string", "searchQuery": "string" } ] }', {
        temperature: 0,
        ...LLM_TASKS.challengeHypotheses,
      });
      const hypotheses = (res.hypotheses ?? [])
        .filter((h) => typeof h.explanation === 'string' && typeof h.searchQuery === 'string')
        .slice(0, 2)
        .map((h, i) => ({
          id: `alt-${i + 1}`,
          text: String(h.explanation).replace(/\s+/g, ' ').trim().slice(0, 400),
          searchQuery: sanitizeQuery(String(h.searchQuery)).slice(0, 160),
        }))
        .filter((h) => h.text.length > 0 && h.searchQuery.length > 2);
      return { hypotheses };
    } catch (err) {
      if (classifyProviderFailure(err) === 'CANCELLED') throw err;
      return { hypotheses: [], note: 'Alternative-explanation hypotheses could not be generated.' };
    }
  }

  async execute(input: ChallengeExecutionInput): Promise<ChallengeExecutionOutput> {
    const startedAt = Date.now();
    const now = this.deps.now ?? (() => new Date());
    const limits = input.limits;
    const telemetryBefore = this.deps.coordinator?.getTelemetry().physicalAttempts ?? 0;
    const claim: AtomicClaim = {
      id: input.claim.id,
      claimText: input.claim.claimText,
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
      origin: 'MODEL_GENERATED',
      extractedAt: now().toISOString(),
    } as AtomicClaim;

    const strategies: ChallengeStrategy[] = [];
    const limitations: string[] = [];
    const strategyBySource = new Map<string, Set<string>>();
    const snapshots = new Map<string, string>(input.parentSnapshots);
    const collection = new EvidenceCollectionStage(this.deps.fetchProvider);
    const newSources: EvidenceSource[] = [];
    const allComparisons: ClaimSourceComparison[] = [];
    let comparisonsRun = 0;
    let fetches = 0;
    let searches = 0;
    let candidateCount = 0;
    let cancelled = false;
    let incomplete = false;
    const known = new Set(input.parentSources.map((s) => normalizeUrl(s.url)));
    const perDomain = new Map<string, number>();
    for (const s of input.parentSources) {
      const d = getRegisteredDomain(s.url);
      perDomain.set(d, (perDomain.get(d) ?? 0) + 1);
    }

    const compare = async (sources: EvidenceSource[], candidates: DiscoveredSourceCandidate[]) => {
      const remaining = limits.maxComparisons - comparisonsRun;
      if (remaining <= 0 || sources.length === 0) {
        if (sources.length > 0) {
          limitations.push(
            `Comparison limit (${limits.maxComparisons}) reached; ${sources.length} extra source(s) were not compared.`,
          );
        }
        return;
      }
      const batch = sources.slice(0, remaining);
      if (batch.length < sources.length) {
        limitations.push(
          `Comparison limit (${limits.maxComparisons}) capped the batch to ${batch.length} of ${sources.length} source(s).`,
        );
      }
      if (isPrioritizedProvider(this.deps.llmProvider))
        this.deps.llmProvider.setPriority('COMPARISON');
      const stage = new ClaimSourceComparisonStage(this.deps.llmProvider, snapshots, {
        concurrency: 1,
        maxComparisonsPerClaim: batch.length,
        budgetCoordinator: this.deps.coordinator,
      });
      const out = await stage.executeStage({ claims: [claim], sources: batch, candidates });
      comparisonsRun += stage.metrics.attemptedComparisons;
      if (
        stage.metrics.failedComparisons > 0 ||
        (stage.metrics.budgetSkippedCount ?? 0) > 0 ||
        (stage.metrics.deadlineSkippedCount ?? 0) > 0 ||
        (stage.metrics.timeReservedSkippedCount ?? 0) > 0 ||
        (stage.metrics.rateWindowSkippedCount ?? 0) > 0
      ) {
        incomplete = true;
        const reasons: string[] = [];
        if (
          (stage.metrics.deadlineSkippedCount ?? 0) > 0 ||
          (stage.metrics.timeReservedSkippedCount ?? 0) > 0
        )
          reasons.push('time/deadline limit');
        if ((stage.metrics.budgetSkippedCount ?? 0) > 0) reasons.push('model request budget');
        if ((stage.metrics.rateWindowSkippedCount ?? 0) > 0) reasons.push('provider rate limit');
        if (stage.metrics.failedComparisons > 0) reasons.push('provider comparison failure');
        limitations.push(
          `Challenge comparison execution was incomplete due to ${reasons.join(', ')}.`,
        );
      }
      allComparisons.push(...out.comparisons);
    };

    try {
      // Round 0: reuse parent snapshots that were never compared with this claim.
      const reusable = input.parentSources
        .filter((s) => !input.comparedSourceIds.has(s.id) && snapshots.has(s.id))
        .sort((a, b) => priorityOfUrl(a.url) - priorityOfUrl(b.url))
        .slice(0, Math.min(MAX_REUSED_COMPARISONS, limits.maxComparisons));
      strategies.push({
        id: 'reuse',
        kind: 'REUSE_EXISTING_SNAPSHOTS',
        round: 0,
        status: reusable.length > 0 ? 'RUN' : 'NO_RESULTS',
        resultsReturned: reusable.length,
        candidatesKept: reusable.length,
      });
      for (const s of reusable) strategyBySource.set(s.id, new Set(['reuse']));
      if (reusable.length > 0 && !this.stopReason()) await compare(reusable, []);

      // Hypotheses for the alternative-explanation mode.
      let hypotheses: Hypothesis[] = [];
      if (input.request.mode === 'ALTERNATIVE_EXPLANATION') {
        const h = await this.proposeHypotheses(input.claim.claimText, limits.maxHypothesisRequests);
        hypotheses = h.hypotheses;
        if (h.note) limitations.push(h.note);
      }

      // Rounds 1 and 2: deterministic query templates.
      const plan = STRATEGY_PLAN[input.request.mode].slice(0, limits.maxQueries);
      const perRound = Math.max(1, Math.ceil(plan.length / limits.maxRounds));
      let altIndex = 0;
      const claimKeywords = input.claim.claimText
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w.length >= 3);
      const relevanceHits = (c: { snippet?: string; candidateUrl: string }) => {
        const hay = `${c.snippet ?? ''} ${c.candidateUrl}`.toLowerCase();
        let hits = 0;
        for (const kw of claimKeywords) {
          if (hay.includes(kw)) hits++;
        }
        return hits;
      };
      for (let round = 1; round <= limits.maxRounds; round++) {
        const kinds = plan.slice((round - 1) * perRound, round * perRound);
        if (kinds.length === 0) break;
        if (round > 1) {
          if (comparisonsRun >= limits.maxComparisons || fetches >= limits.maxNewSnapshots) {
            for (const [i, kind] of kinds.entries()) {
              strategies.push({
                id: `r${round}-${i + 1}`,
                kind,
                round,
                status: 'SKIPPED_LIMIT',
                resultsReturned: 0,
                candidatesKept: 0,
              });
            }
            limitations.push(
              `Round ${round} was skipped cleanly because the configured comparison (${limits.maxComparisons}) or snapshot (${limits.maxNewSnapshots}) limit was already reached.`,
            );
            break;
          }
          const stanceBearing = allComparisons.some(
            (c) =>
              (c.semanticStance === 'SUPPORTS' || c.semanticStance === 'CONTRADICTS') &&
              c.matchedSpans.length > 0 &&
              isEligibleEvidenceSource(
                [...input.parentSources, ...newSources].find((s) => s.id === c.sourceId),
              ),
          );
          if (stanceBearing) {
            for (const [i, kind] of kinds.entries()) {
              strategies.push({
                id: `r${round}-${i + 1}`,
                kind,
                round,
                status: 'SKIPPED_LIMIT',
                resultsReturned: 0,
                candidatesKept: 0,
              });
            }
            limitations.push(
              'A second search round was not needed: the first round found eligible stance-bearing evidence.',
            );
            break;
          }
        }
        const roundCandidates: DiscoveredSourceCandidate[] = [];
        const perQuerySearch: Array<{
          id: string;
          kind: ChallengeStrategy['kind'];
          query: string;
          results: Array<{ url: string; title?: string; snippet?: string }>;
          strategyIndex: number;
        }> = [];
        for (const [i, kind] of kinds.entries()) {
          const id = `r${round}-${i + 1}`;
          let hypothesisQuery: string | undefined;
          if (kind === 'ALTERNATIVE_EXPLANATION') {
            const h = hypotheses[altIndex++];
            hypothesisQuery = h?.searchQuery;
            if (h) strategyBySource.set(`hyp:${h.id}`, new Set([id]));
          }
          const query = buildChallengeQuery(kind, input.claim.claimText, hypothesisQuery);
          const stop = this.stopReason();
          if (stop) {
            strategies.push({
              id,
              kind,
              round,
              query,
              status: stop,
              resultsReturned: 0,
              candidatesKept: 0,
            });
            incomplete = true;
            continue;
          }
          if (candidateCount >= limits.maxCandidateUrls) {
            strategies.push({
              id,
              kind,
              round,
              query,
              status: 'SKIPPED_LIMIT',
              resultsReturned: 0,
              candidatesKept: 0,
            });
            continue;
          }
          let results: Array<{ url: string; title?: string; snippet?: string }> = [];
          try {
            searches++;
            results = await this.deps.searchProvider.search(query, SEARCH_RESULTS_PER_QUERY, {
              signal: this.deps.signal,
              timeoutMs: Math.max(1000, Math.min(SEARCH_TIMEOUT_MS, this.remainingMs())),
            });
          } catch (err) {
            if (classifyProviderFailure(err) === 'CANCELLED') throw err;
            console.warn(
              JSON.stringify({
                level: 'WARN',
                event: 'SEARCH_FAILED',
                category: classifyProviderFailure(err),
                stage: 'CHALLENGE',
              }),
            );
            strategies.push({
              id,
              kind,
              round,
              query,
              status: 'FAILED',
              resultsReturned: 0,
              candidatesKept: 0,
            });
            incomplete = true;
            continue;
          }
          const strategyIndex = strategies.length;
          strategies.push({
            id,
            kind,
            round,
            query,
            status: results.length === 0 ? 'NO_RESULTS' : 'RUN',
            resultsReturned: results.length,
            candidatesKept: 0,
          });
          perQuerySearch.push({ id, kind, query, results, strategyIndex });
        }

        // Interleave candidates fairly across all queries in this round before capping maxCandidateUrls.
        const maxRank = Math.max(0, ...perQuerySearch.map((q) => q.results.length));
        for (let rank = 0; rank < maxRank; rank++) {
          if (candidateCount >= limits.maxCandidateUrls) break;
          for (const qEntry of perQuerySearch) {
            if (candidateCount >= limits.maxCandidateUrls) break;
            if (rank >= qEntry.results.length) continue;
            const r = qEntry.results[rank]!;
            const norm = normalizeUrl(r.url);
            if (known.has(norm) || !validateUrlForSsrf(r.url).isSafe) continue;
            const domain = getRegisteredDomain(r.url);
            if ((perDomain.get(domain) ?? 0) >= MAX_PER_DOMAIN) continue;
            known.add(norm);
            perDomain.set(domain, (perDomain.get(domain) ?? 0) + 1);
            candidateCount++;
            strategies[qEntry.strategyIndex]!.candidatesKept++;
            roundCandidates.push({
              id: crypto.randomUUID(),
              claimId: claim.id,
              queryUsed: qEntry.query,
              candidateUrl: r.url,
              searchEngineRank: rank + 1,
              snippet: (r.snippet ?? '').slice(0, 500),
              discoveredAt: now().toISOString(),
              origin: 'EXTERNAL_UNTRUSTED',
            } as DiscoveredSourceCandidate);
            const set = strategyBySource.get(norm) ?? new Set<string>();
            set.add(qEntry.id);
            strategyBySource.set(norm, set);
          }
        }

        // Fetch (relevant candidates first, then established hosts), bounded by both snapshot and comparison limits.
        const snapshotBudget = Math.min(
          limits.maxNewSnapshots - fetches,
          limits.maxComparisons - comparisonsRun,
        );
        const picked = roundCandidates
          .sort(
            (a, b) =>
              relevanceHits(b) - relevanceHits(a) ||
              priorityOfUrl(a.candidateUrl) - priorityOfUrl(b.candidateUrl),
          )
          .slice(0, Math.max(0, snapshotBudget));
        if (picked.length < roundCandidates.length) {
          limitations.push(
            `${roundCandidates.length - picked.length} discovered candidate(s) in round ${round} were outside the fetch/comparison limit (${snapshotBudget}).`,
          );
        }
        if (picked.length > 0 && !this.stopReason()) {
          fetches += picked.length;
          const fetched = await collection.executeStage(
            {
              candidateUrls: picked.map((c) => c.candidateUrl),
              timeoutMs: Math.min(this.deps.fetchTimeoutMs ?? 10000, this.remainingMs()),
              candidates: picked,
            },
            {
              signal: this.deps.signal,
              deadlineEpochMs:
                Date.now() + Math.min(this.deps.fetchTimeoutMs ?? 10000, this.remainingMs()),
            },
          );
          await new SourceQualityAnalysisStage().executeStage({ sources: fetched.sources });
          for (const s of fetched.sources) {
            const text = collection.snapshotsBySourceId.get(s.id);
            if (text !== undefined) snapshots.set(s.id, text);
            const strategyIds = strategyBySource.get(normalizeUrl(s.url));
            if (strategyIds) strategyBySource.set(s.id, strategyIds);
          }
          newSources.push(...fetched.sources);
          if (!this.stopReason()) await compare(fetched.sources, picked);
          else if (fetched.sources.length > 0) incomplete = true;
        }
      }

      return this.finish({
        input,
        claim,
        strategies,
        limitations,
        strategyBySource,
        snapshots,
        newSources,
        comparisons: allComparisons,
        counts: { comparisonsRun, fetches, searches, candidateCount },
        hypotheses,
        incomplete,
        cancelled,
        startedAt,
        telemetryBefore,
        now,
      });
    } catch (err) {
      if (classifyProviderFailure(err) !== 'CANCELLED' && !this.deps.signal?.aborted) throw err;
      cancelled = true;
      limitations.push('The Challenge was cancelled or reached its deadline before it finished.');
      return this.finish({
        input,
        claim,
        strategies,
        limitations,
        strategyBySource,
        snapshots,
        newSources,
        comparisons: allComparisons,
        counts: { comparisonsRun, fetches, searches, candidateCount },
        hypotheses: [],
        incomplete: true,
        cancelled,
        startedAt,
        telemetryBefore,
        now,
      });
    }
  }

  private finish(ctx: {
    input: ChallengeExecutionInput;
    claim: AtomicClaim;
    strategies: ChallengeStrategy[];
    limitations: string[];
    strategyBySource: Map<string, Set<string>>;
    snapshots: Map<string, string>;
    newSources: EvidenceSource[];
    comparisons: ClaimSourceComparison[];
    counts: { comparisonsRun: number; fetches: number; searches: number; candidateCount: number };
    hypotheses: Hypothesis[];
    incomplete: boolean;
    cancelled: boolean;
    startedAt: number;
    telemetryBefore: number;
    now: () => Date;
  }): ChallengeExecutionOutput {
    const { input, limits } = { input: ctx.input, limits: ctx.input.limits };
    const verifier = new DeterministicSpanVerifier();
    const allSources = new Map<string, EvidenceSource>();
    for (const s of input.parentSources) allSources.set(s.id, s);
    for (const s of ctx.newSources) allSources.set(s.id, s);
    const newIds = new Set(ctx.newSources.map((s) => s.id));

    // Verified passages from this Challenge's comparisons.
    const passages: ChallengePassage[] = [];
    const passagesBySource = new Map<string, ChallengePassage[]>();
    const addPassage = (
      sourceId: string,
      span: EvidenceSpan,
      stance: ChallengePassage['stance'],
    ) => {
      const snapshot = ctx.snapshots.get(sourceId);
      if (!snapshot) return;
      const record = verifier.verifySpan(span, snapshot);
      if (record.status !== 'EXACT_MATCH_VERIFIED' && record.status !== 'NORMALIZED_MATCH_VERIFIED')
        return;
      const quotation = snapshot.slice(span.startOffset, span.endOffset);
      if (!quotation) return;
      const p: ChallengePassage = {
        id: crypto.randomUUID(),
        sourceId,
        spanId: span.id,
        quotation: quotation.slice(0, 4000),
        startOffset: span.startOffset,
        endOffset: span.endOffset,
        spanHashSha256: computeSha256(quotation),
        verificationStatus: record.status,
        stance,
        origin: newIds.has(sourceId) ? 'CHALLENGE_RETRIEVAL' : 'PARENT_INVESTIGATION',
      };
      passages.push(p);
      passagesBySource.set(sourceId, [...(passagesBySource.get(sourceId) ?? []), p]);
    };
    const compBySource = new Map<string, ClaimSourceComparison>();
    for (const comp of ctx.comparisons) {
      compBySource.set(comp.sourceId, comp);
      if (comp.semanticStance === 'SUPPORTS' || comp.semanticStance === 'CONTRADICTS') {
        for (const span of comp.matchedSpans.slice(0, 2))
          addPassage(comp.sourceId, span, comp.semanticStance);
      }
      if (comp.framingMetadata?.verificationOutcome === 'VERIFIED_MATERIAL_OMISSION') {
        for (const span of comp.omittedOriginalSpans.slice(0, 2))
          addPassage(comp.sourceId, span, 'QUALIFIES');
      }
    }

    // Sources examined, with deterministic relations.
    const sources: ChallengeSource[] = [];
    const examined = [
      ...input.parentSources.filter((s) => compBySource.has(s.id)),
      ...ctx.newSources,
    ];
    for (const s of examined) {
      const ps = passagesBySource.get(s.id) ?? [];
      const comp = compBySource.get(s.id);
      const { relation, basis } = classifyRelation(comp, s, ps.length > 0);
      sources.push({
        sourceId: s.id,
        url: s.url.slice(0, 2048),
        title: (s.title || s.url).slice(0, 500),
        trustTier: s.trustTier ?? 'UNKNOWN_UNVERIFIED',
        evidenceClass: classifyEvidenceSource(s),
        origin: newIds.has(s.id) ? 'CHALLENGE_RETRIEVAL' : 'PARENT_INVESTIGATION',
        strategyIds: [...(ctx.strategyBySource.get(s.id) ?? [])].slice(0, 10),
        relation,
        relationBasis: basis,
        passageIds: ps.map((p) => p.id).slice(0, 10),
        eligible: isEligibleEvidenceSource(s),
      });
    }

    // Combined policy assessment: parent evidence and new evidence together, unchanged rules.
    const items: EvidenceItem[] = [];
    const parentSupporting: string[] = [];
    const parentContradicting: string[] = [];
    for (const c of input.parentCitations) {
      if (c.stance !== 'SUPPORTS' && c.stance !== 'CONTRADICTS') continue;
      const source = allSources.get(c.sourceId);
      if (!source) continue;
      (c.stance === 'SUPPORTS' ? parentSupporting : parentContradicting).push(c.sourceId);
      items.push({
        stance: c.stance,
        context: { source, snapshot: ctx.snapshots.get(c.sourceId), quote: c.quotation },
      });
    }
    for (const p of passages) {
      if (p.stance === 'QUALIFIES') continue;
      const source = allSources.get(p.sourceId)!;
      items.push({
        stance: p.stance,
        context: { source, snapshot: ctx.snapshots.get(p.sourceId), quote: p.quotation },
      });
    }
    const combined = assessFactualEvidence(items);

    // Shared-origin signals among eligible sources (not credited twice by the policy).
    const eligibleIds = [...new Set(items.map((i) => i.context.source.id))]
      .filter((id) => isEligibleEvidenceSource(allSources.get(id)))
      .slice(0, 12);
    const dependenceSignals: ChallengeResult['dependenceSignals'] = [];
    for (let i = 0; i < eligibleIds.length; i++) {
      for (let j = i + 1; j < eligibleIds.length; j++) {
        const a = allSources.get(eligibleIds[i]!)!;
        const b = allSources.get(eligibleIds[j]!)!;
        const signals = detectDependenceSignals(
          { source: a, snapshot: ctx.snapshots.get(a.id) },
          { source: b, snapshot: ctx.snapshots.get(b.id) },
        );
        if (signals.length > 0) {
          dependenceSignals.push({
            sourceIds: [a.id, b.id].sort() as [string, string],
            kinds: [...new Set(signals.map((s) => s.kind))],
          });
        }
      }
    }

    // Outcome.
    const isNewEvidence = (s: ChallengeSource) =>
      s.origin === 'CHALLENGE_RETRIEVAL' || compBySource.has(s.sourceId);
    const newContradictions = sources.filter(
      (s) => isNewEvidence(s) && s.relation === 'GENUINE_CONTRADICTION',
    );
    const qualifications = sources.filter((s) => s.relation === 'MATERIAL_QUALIFICATION');
    const eligibleExamined = sources.filter((s) => s.eligible && s.relation !== 'NOT_COMPARED');
    const nothingRan = ctx.counts.searches === 0 && ctx.comparisons.length === 0;
    let outcome: ChallengeResult['outcome'];
    if (
      combined.outcome === 'CONFLICTING' &&
      newContradictions.length + qualifications.length > 0
    ) {
      outcome = 'CONFLICTING_ELIGIBLE_EVIDENCE';
    } else if (combined.outcome === 'CONFLICTING') {
      outcome = 'CONFLICTING_ELIGIBLE_EVIDENCE';
    } else if (combined.outcome === 'CONTRADICTED' && newContradictions.length > 0) {
      outcome = 'MATERIAL_COUNTEREVIDENCE_IDENTIFIED';
    } else if (qualifications.length > 0) {
      outcome = 'MATERIAL_QUALIFICATION_IDENTIFIED';
    } else if (ctx.cancelled || nothingRan || ctx.incomplete) {
      outcome = newContradictions.length > 0 ? 'INSUFFICIENT_EVIDENCE' : 'INCOMPLETE_EXECUTION';
    } else if (
      newContradictions.length > 0 ||
      combined.outcome === 'INSUFFICIENT' ||
      eligibleExamined.length + items.length === 0
    ) {
      outcome = 'INSUFFICIENT_EVIDENCE';
    } else {
      outcome = 'NO_MATERIAL_COUNTEREVIDENCE_IN_SCOPE';
    }

    const mapped =
      combined.outcome === 'SUPPORTED'
        ? 'FACTUALLY_ACCURATE'
        : combined.outcome === 'CONTRADICTED'
          ? 'FACTUALLY_INACCURATE'
          : 'UNVERIFIABLE';
    const original = input.claim.factualStatus;
    const proposedAssessment =
      mapped !== original &&
      (combined.outcome !== 'INSUFFICIENT' ||
        original === 'FACTUALLY_ACCURATE' ||
        original === 'FACTUALLY_INACCURATE')
        ? combined.outcome === 'INSUFFICIENT'
          ? undefined
          : {
              factualStatus: mapped as
                'FACTUALLY_ACCURATE' | 'FACTUALLY_INACCURATE' | 'UNVERIFIABLE',
              basis: `The evidence policy over the parent's and the Challenge's evidence gives ${combined.outcome} (${combined.reason}). This is a proposal; the original result is unchanged.`,
              establishingSourceIds: combined.establishingSourceIds.slice(0, 10),
            }
        : undefined;

    // Alternative explanations.
    const alternativeExplanations: AlternativeExplanation[] = ctx.hypotheses.map((h) => {
      const strategyId = [...(ctx.strategyBySource.get(`hyp:${h.id}`) ?? [])][0];
      const strategy = ctx.strategies.find((s) => s.id === strategyId);
      const related = strategyId
        ? sources.filter(
            (s) =>
              s.strategyIds.includes(strategyId) &&
              s.eligible &&
              [
                'GENUINE_CONTRADICTION',
                'MATERIAL_QUALIFICATION',
                'SCOPE_MISMATCH',
                'METHODOLOGICAL_DISAGREEMENT',
                'DIFFERENT_PERIOD',
              ].includes(s.relation),
          )
        : [];
      const status: AlternativeExplanation['status'] =
        !strategy || strategy.status !== 'RUN'
          ? 'UNTESTED'
          : related.length > 0
            ? 'RELATED_EVIDENCE_FOUND'
            : 'NO_ELIGIBLE_EVIDENCE_FOUND';
      return {
        id: h.id,
        text: h.text,
        epistemic: 'MODEL_INFERRED',
        status,
        ...(strategyId ? { strategyId } : {}),
        passageIds: related.flatMap((s) => s.passageIds).slice(0, 10),
        note:
          status === 'RELATED_EVIDENCE_FOUND'
            ? 'A source found for this hypothesis bears on the claim. That does not establish the hypothesis.'
            : 'A model-proposed hypothesis; not established by evidence.',
      };
    });

    const unresolvedQuestions: string[] = [];
    if (sources.some((s) => s.relation === 'SCOPE_MISMATCH')) {
      unresolvedQuestions.push(
        'Some sources report the figure for a different scope or subset; which scope the claim intends is not resolved.',
      );
    }
    if (sources.some((s) => s.relation === 'DIFFERENT_PERIOD')) {
      unresolvedQuestions.push(
        'Some sources concern a different period; whether the claim holds for other periods is not resolved.',
      );
    }
    if (sources.some((s) => s.relation === 'METHODOLOGICAL_DISAGREEMENT')) {
      unresolvedQuestions.push(
        'Sources use a different measurement basis; the definitions were not reconciled.',
      );
    }

    const uncertainty: ChallengeResult['uncertainty'] = [
      {
        code: 'BOUNDED_SEARCH',
        message:
          'The Challenge searched a bounded set of queries and sources. Finding no counterevidence is not proof that none exists.',
      },
    ];
    if (dependenceSignals.length > 0) {
      uncertainty.push({
        code: 'POSSIBLE_SHARED_ORIGIN',
        message:
          'Some eligible sources show possible-shared-origin signals; they are not credited as independent corroboration.',
      });
    }
    if (sources.some((s) => s.relation === 'UNSUPPORTED_OBJECTION')) {
      uncertainty.push({
        code: 'UNSUPPORTED_OBJECTIONS',
        message:
          'Some proposed objections were not substantiated or came from ineligible sources; they carry no evidential weight.',
      });
    }

    const modelRequests = Math.max(
      0,
      (this.deps.coordinator?.getTelemetry().physicalAttempts ?? ctx.counts.comparisonsRun) -
        ctx.telemetryBefore,
    );
    const summary = summarize(
      outcome,
      sources,
      combined.outcome,
      proposedAssessment?.factualStatus,
    );
    const result = ChallengeResultSchema.parse({
      version: ANALYSIS_VERSIONS.CHALLENGE,
      challengeId: input.challengeId,
      parentInvestigationId: input.parentInvestigationId,
      request: input.request,
      target: { claimId: input.claim.id, claimText: input.claim.claimText.slice(0, 5000) },
      originalAssessment: {
        factualStatus: original.slice(0, 40),
        supportingSourceIds: [...new Set(parentSupporting)].slice(0, 50),
        contradictingSourceIds: [...new Set(parentContradicting)].slice(0, 50),
      },
      limits,
      strategies: ctx.strategies.slice(0, 16),
      sources: sources.slice(0, 40),
      passages: passages.slice(0, 60),
      alternativeExplanations,
      dependenceSignals: dependenceSignals.slice(0, 60),
      outcome,
      combinedPolicyOutcome: combined.outcome,
      combinedPolicyReason: combined.reason,
      ...(proposedAssessment ? { proposedAssessment } : {}),
      unresolvedQuestions,
      uncertainty,
      coverage: {
        queriesRun: ctx.counts.searches,
        roundsRun: new Set(
          ctx.strategies
            .filter((s) => s.round > 0 && (s.status === 'RUN' || s.status === 'NO_RESULTS'))
            .map((s) => s.round),
        ).size,
        candidateUrls: ctx.counts.candidateCount,
        snapshotsReused: input.parentSources.filter((s) => compBySource.has(s.id)).length,
        snapshotsFetched: ctx.newSources.length,
        comparisonsRun: ctx.counts.comparisonsRun,
        complete: !ctx.incomplete && !ctx.cancelled,
        limitations: ctx.limitations.slice(0, 10),
      },
      resources: {
        modelRequests,
        searchRequests: ctx.counts.searches,
        fetches: ctx.counts.fetches,
        reservedModelRequests: limits.maxComparisons + limits.maxHypothesisRequests + 1,
        durationMs: Math.max(0, Date.now() - ctx.startedAt),
      },
      summary,
      generatedAt: ctx.now().toISOString(),
    });
    const newSnapshots = new Map<string, string>();
    for (const s of ctx.newSources) {
      const t = ctx.snapshots.get(s.id);
      if (t !== undefined) newSnapshots.set(s.id, t);
    }
    return {
      result,
      newSources: ctx.newSources,
      newSnapshots,
      comparisons: ctx.comparisons,
      cancelled: ctx.cancelled,
    };
  }
}

function summarize(
  outcome: ChallengeResult['outcome'],
  sources: ChallengeSource[],
  combined: string,
  proposed?: string,
): string {
  const count = (r: CounterevidenceRelation) => sources.filter((s) => s.relation === r).length;
  const parts: string[] = [];
  switch (outcome) {
    case 'MATERIAL_COUNTEREVIDENCE_IDENTIFIED':
      parts.push('Eligible sources contradict the claim with verified passages.');
      break;
    case 'MATERIAL_QUALIFICATION_IDENTIFIED':
      parts.push('An established source supports the claim but adds a material qualification.');
      break;
    case 'CONFLICTING_ELIGIBLE_EVIDENCE':
      parts.push(
        'Eligible evidence points both ways. The conflict is preserved; no definitive conclusion is drawn.',
      );
      break;
    case 'NO_MATERIAL_COUNTEREVIDENCE_IN_SCOPE':
      parts.push(
        'No material counterevidence was identified within the searched scope. This is not proof that none exists.',
      );
      break;
    case 'INSUFFICIENT_EVIDENCE':
      parts.push('The searched evidence is insufficient to change or confirm the assessment.');
      break;
    case 'INCOMPLETE_EXECUTION':
      parts.push('The Challenge did not finish within its limits, so its search is incomplete.');
      break;
  }
  parts.push(
    `${sources.length} source(s) examined: ${count('GENUINE_CONTRADICTION')} contradicting, ${count('SUPPORTS_ORIGINAL')} supporting, ${count('SCOPE_MISMATCH') + count('DIFFERENT_PERIOD') + count('METHODOLOGICAL_DISAGREEMENT')} differing in scope, period or method, ${count('UNSUPPORTED_OBJECTION')} unsupported objection(s).`,
  );
  parts.push(`Evidence policy over all evidence: ${combined}.`);
  if (proposed) parts.push(`Proposed assessment: ${proposed} (the original result is unchanged).`);
  return parts.join(' ').slice(0, 1500);
}
