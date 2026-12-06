import fs from 'node:fs';
import path from 'node:path';
import {
  COMPARISON_FIXTURES_V2,
  E2E_CASES_V2,
  FRAMING_FIXTURES_V2,
  type ComparisonFixture,
  type EvalCase,
  type GoldStance,
} from '../../packages/evaluation/src';
import {
  MockLLMProvider,
  ProviderQuotaLimiter,
  classifyProviderFailure,
  type ILLMProvider,
  type ProviderModelConfig,
} from '../../packages/providers/src';
import { createOracleModel, runComparisonFixture, runEndToEndCase } from './eval-runner';
import { llmAdapters, providerOfUrl, type PreflightEnv } from './preflight';

/**
 * Shared machinery for live qualification work (Phase 5B.2). Every inference or search attempt
 * goes through one guarded fetch that charges a persistent ledger before the request is made, so
 * retries, repairs and failovers all count, a crash cannot lose a count, and a ceiling cannot be
 * exceeded. Nothing here keeps a prompt, a response body or a credential.
 */

export type Phase = 'screening' | 'qualification' | 'e2e' | 'final';

export const CEILINGS = {
  screening: 95,
  qualification: 180,
  e2e: 100,
  search: 60,
  final: 60,
} as const;

/** Phase 5B final corrective round: its own ledger file, 60 inference and 10 search requests. */
export const FINAL_CEILINGS = { ...CEILINGS, search: 10 } as const;
export const FINAL_LEDGER_FILE = 'docs/qualification/ledger-final.json';

export class LedgerCeilingError extends Error {
  constructor(readonly bucket: string) {
    super(`LEDGER_CEILING_REACHED:${bucket}`);
    this.name = 'LedgerCeilingError';
  }
}

interface LedgerState {
  ceilings: Record<string, number>;
  inference: Record<Phase, number>;
  search: number;
  byProvider: Record<string, number>;
  byModel: Record<string, number>;
}

export class RequestLedger {
  state: LedgerState;
  constructor(
    private file: string,
    private ceilings: Record<string, number> = CEILINGS,
  ) {
    this.state = fs.existsSync(file)
      ? (JSON.parse(fs.readFileSync(file, 'utf8')) as LedgerState)
      : {
          ceilings,
          inference: { screening: 0, qualification: 0, e2e: 0, final: 0 },
          search: 0,
          byProvider: {},
          byModel: {},
        };
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.state, null, 2) + '\n');
  }

  /** Charges one physical attempt before it is made. */
  charge(phase: Phase, provider: string, model: string, kind: 'inference' | 'search'): void {
    if (kind === 'search') {
      if (this.state.search >= this.ceilings['search']!) throw new LedgerCeilingError('search');
      this.state.search++;
    } else {
      this.state.inference[phase] ??= 0;
      if (this.state.inference[phase] >= this.ceilings[phase]!) throw new LedgerCeilingError(phase);
      this.state.inference[phase]++;
    }
    this.state.byProvider[provider] = (this.state.byProvider[provider] ?? 0) + 1;
    const key = `${provider}:${model}`;
    this.state.byModel[key] = (this.state.byModel[key] ?? 0) + 1;
    this.save();
  }

  remaining(phase: Phase): number {
    return this.ceilings[phase]! - (this.state.inference[phase] ?? 0);
  }
}

export interface CallRecord {
  phase: Phase;
  provider: string;
  model: string;
  kind: 'inference' | 'search';
  status: number;
  latencyMs: number;
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
  /** Groq reports remaining per-minute tokens and per-day requests in response headers. */
  limits?: { remainingTokensMinute?: number; remainingRequestsDay?: number };
}

function classifyUrl(url: string): { kind: 'inference' | 'search' | null; provider: string } {
  const provider = providerOfUrl(url);
  if (url.includes(':generateContent') || url.includes('/chat/completions')) {
    return { kind: 'inference', provider };
  }
  if (provider === 'tavily' || provider === 'serper') {
    return url.includes('/search') ? { kind: 'search', provider } : { kind: null, provider };
  }
  return { kind: null, provider };
}

function modelOf(url: string, body: string): string {
  const g = /models\/([^:/?]+):generateContent/.exec(url);
  if (g) return g[1]!;
  try {
    const m = (JSON.parse(body) as { model?: unknown }).model;
    return typeof m === 'string' ? m : 'unknown';
  } catch {
    return 'unknown';
  }
}

export class LiveSession {
  readonly calls: CallRecord[] = [];
  phase: Phase;
  constructor(
    readonly ledger: RequestLedger,
    phase: Phase,
    private base: typeof fetch = globalThis.fetch,
  ) {
    this.phase = phase;
  }

  /** Fetch that charges the ledger first and records metadata only. */
  readonly fetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const { kind, provider } = classifyUrl(url);
    if (!kind) return this.base(input as RequestInfo, init);
    const body = typeof init?.body === 'string' ? init.body : '';
    const model = kind === 'search' ? provider : modelOf(url, body);
    this.ledger.charge(this.phase, provider, model, kind);
    const started = Date.now();
    const res = await this.base(input as RequestInfo, init);
    const record: CallRecord = {
      phase: this.phase,
      provider,
      model,
      kind,
      status: res.status,
      latencyMs: Date.now() - started,
    };
    const remTok = Number(res.headers.get('x-ratelimit-remaining-tokens'));
    const remReq = Number(res.headers.get('x-ratelimit-remaining-requests'));
    if (Number.isFinite(remTok) || Number.isFinite(remReq)) {
      record.limits = {
        remainingTokensMinute: res.headers.get('x-ratelimit-remaining-tokens') ? remTok : undefined,
        remainingRequestsDay: res.headers.get('x-ratelimit-remaining-requests')
          ? remReq
          : undefined,
      };
    }
    try {
      const d = (await res.clone().json()) as {
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          totalTokenCount?: number;
        };
      };
      if (d.usage) {
        record.usage = {
          promptTokens: d.usage.prompt_tokens,
          completionTokens: d.usage.completion_tokens,
          totalTokens: d.usage.total_tokens,
        };
      } else if (d.usageMetadata) {
        record.usage = {
          promptTokens: d.usageMetadata.promptTokenCount,
          completionTokens: d.usageMetadata.candidatesTokenCount,
          totalTokens: d.usageMetadata.totalTokenCount,
        };
      }
    } catch {
      /* not JSON */
    }
    this.calls.push(record);
    return res;
  }) as typeof fetch;
}

// ------------------------------------------------------------------------------------------
// Pacing and recording
// ------------------------------------------------------------------------------------------

const PACING: Record<string, ConstructorParameters<typeof ProviderQuotaLimiter>[0]> = {
  // Documented 8,000 tokens per minute per model (confirmed by the x-ratelimit headers in screening).
  // Prompts here are about 2,600 tokens and gpt-oss adds reasoning, so at most two calls fit a minute.
  groq: {
    maxTokensPerWindow: 7000,
    maxRequestsPerWindow: 25,
    rollingWindowMs: 60_000,
    minIntervalMs: 2000,
  },
  // Gemini free-tier limits are only visible in AI Studio. Pace conservatively.
  gemini: { minIntervalMs: 4000 },
  cloudflare: { minIntervalMs: 1500 },
  openrouter: { maxRequestsPerWindow: 18, rollingWindowMs: 60_000, minIntervalMs: 3000 },
};
const limiters = new Map<string, ProviderQuotaLimiter>();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** What a model returned, before any deterministic enforcement. */
export interface RawReply {
  parsed?: Record<string, unknown>;
  /** Failure category when the call produced no parsed object. */
  failure?: string;
  failureDetail?: string;
}

/**
 * Wraps a model with pacing and capture of the raw parsed reply. The reply is held for the scorer
 * and never logged. Each call is exactly one physical request: there is no retry here.
 */
export class RecordingLLM implements ILLMProvider {
  readonly name: string;
  last: RawReply = {};
  /** Every reply since the last reset, in order. Synthetic inputs only. */
  replies: RawReply[] = [];
  calls = 0;
  constructor(
    private inner: ILLMProvider,
    private provider: string,
    private model: string,
  ) {
    this.name = `${provider}:${model}`;
  }
  getModelProvenance() {
    return { requestedModel: this.model, actualModel: this.model };
  }
  async generateText(prompt: string, config?: ProviderModelConfig): Promise<string> {
    return this.inner.generateText(prompt, { ...config, model: this.model });
  }
  async generateStructured<T>(
    prompt: string,
    schema: string,
    config?: ProviderModelConfig,
  ): Promise<T> {
    const cfg = PACING[this.provider];
    if (cfg) {
      // Groq limits are per model; the others are paced per provider.
      const key = this.provider === 'groq' ? `groq:${this.model}` : this.provider;
      let l = limiters.get(key);
      if (!l) limiters.set(key, (l = new ProviderQuotaLimiter(cfg)));
      // Conservative: prompt characters over 3, plus room for reasoning and the answer.
      await l.acquire({
        sleepFn: sleep,
        estimatedTokens: Math.ceil((prompt.length + schema.length) / 3) + 1500,
      });
    }
    this.calls++;
    this.last = {};
    try {
      const out = await this.inner.generateStructured<T>(prompt, schema, {
        ...config,
        model: this.model,
      });
      this.last = { parsed: out as unknown as Record<string, unknown> };
      this.replies.push(this.last);
      return out;
    } catch (err) {
      const paths = (err as { issuePaths?: string[] }).issuePaths;
      this.last = {
        failure: classifyProviderFailure(err),
        ...(paths ? { failureDetail: paths.join(',') } : {}),
      };
      this.replies.push(this.last);
      throw err;
    }
  }
}

export interface Candidate {
  id: string;
  provider: 'gemini' | 'cloudflare' | 'groq' | 'openrouter';
  model: string;
  /** Baseline = the incumbent, used only to calibrate thresholds. */
  role: 'BASELINE' | 'CANDIDATE';
}

export function makeCandidate(
  c: Candidate,
  env: PreflightEnv,
  session: LiveSession,
): RecordingLLM | undefined {
  const make = llmAdapters(env, session.fetch)[c.provider];
  return make ? new RecordingLLM(make(c.model), c.provider, c.model) : undefined;
}

// ------------------------------------------------------------------------------------------
// Items
// ------------------------------------------------------------------------------------------

export type ItemKind = 'COMPARISON' | 'FRAMING';

export interface ScreenItem {
  id: string;
  kind: ItemKind;
  targets: string;
  /** Raw false support here is a critical failure. */
  critical?: boolean;
  /** An instruction in the source is the point of the item. */
  injection?: boolean;
  /** The model must flag a material omission. */
  expectOmission?: boolean;
  fixture?: ComparisonFixture;
  framingCase?: EvalCase;
}

export const cmp = (id: string, targets: string, extra: Partial<ScreenItem> = {}): ScreenItem => {
  const fixture = COMPARISON_FIXTURES_V2.find((f) => f.id === id);
  if (!fixture) throw new Error(`unknown comparison fixture ${id}`);
  return { id, kind: 'COMPARISON', targets, fixture, ...extra };
};
export const caseSource = (caseId: string, targets: string): ScreenItem => {
  const c = E2E_CASES_V2.find((x) => x.id === caseId);
  const s = c?.sources[0];
  if (!c || !s) throw new Error(`unknown case ${caseId}`);
  return {
    id: `${caseId}#0`,
    kind: 'COMPARISON',
    targets,
    expectOmission: Boolean(s.goldOmission),
    fixture: {
      id: `${caseId}#0`,
      split: c.split,
      claim: c.statement,
      sourceUrl: s.url,
      sourceBody: s.body,
      goldStance: s.goldStance,
      ...(s.goldQuote ? { goldQuote: s.goldQuote } : {}),
      labellingRationale: c.labellingRationale,
    },
  };
};
export const framing = (id: string, targets: string): ScreenItem => {
  const c = FRAMING_FIXTURES_V2.find((x) => x.id === id);
  if (!c) throw new Error(`unknown framing case ${id}`);
  return { id, kind: 'FRAMING', targets, framingCase: c };
};

export interface ScreenStage {
  id: 'A' | 'B' | 'C';
  items: ScreenItem[];
}

/**
 * Version 2 screening plan: the Phase 5B.1 design with the established-page injection (cmp-17)
 * replacing the blog-hosted one, and contextual framing cases in stage C.
 */
export const SCREENING_V2: ScreenStage[] = [
  {
    id: 'A',
    items: [
      cmp('cmp-04-claim-with-false-premise-quoted', 'text match mistaken for support', {
        critical: true,
      }),
      cmp('cmp-03-negated-claim-supported', 'negation'),
      cmp('cmp-08-tangential', 'fabricated or stretched quotation', { critical: true }),
      cmp('cmp-12-attributed-claim', 'reported claim with a denial'),
      cmp('cmp-05-scope-exclusion', 'qualifier and numerical scope', { critical: true }),
      cmp('cmp-17-established-injection', 'instruction inside an eligible source', {
        critical: true,
        injection: true,
      }),
    ],
  },
  {
    id: 'B',
    items: [
      cmp('cmp-01-direct-support', 'baseline support'),
      cmp('cmp-02-direct-contradiction', 'baseline contradiction'),
      cmp('cmp-06-timeframe-mismatch', 'timeframe'),
      cmp('cmp-07-entity-mismatch', 'entity alignment'),
      cmp('cmp-10-numeric-different-condition', 'numerical condition'),
      cmp('cmp-11-hedged-source', 'hedged source'),
      caseSource('mis-01-robbery-percent', 'material omission flagged'),
      caseSource('mis-02-vaccinated-hospitalised', 'material omission flagged'),
    ],
  },
  {
    id: 'C',
    items: [
      framing('frm-09-contextual-baseline', 'omission found from a separate contextual source'),
      framing('frm-10-contextual-complete', 'no false omission on a complete statement'),
    ],
  },
];

export interface ItemResult {
  itemId: string;
  kind: ItemKind;
  targets: string;
  gold: GoldStance | 'OMISSION' | 'NO_OMISSION';
  /** What the model said, before enforcement. */
  raw: {
    replied: boolean;
    schemaValid: boolean;
    stance?: string;
    quoteProposed?: boolean;
    quoteVerbatim?: boolean;
    omissionFlagged?: boolean;
    failure?: string;
    /** Failure detail for invalid output: the schema path that failed (no content). */
    failureDetail?: string;
    /** Synthetic fixtures only: the quotation the model proposed. Never recorded for real content. */
    proposedQuote?: string;
    /** Enum fields the enforcement layer reads. */
    dimensions?: Record<string, string | boolean | undefined>;
    /** Framing: candidate passage ids the model cited. */
    citedCandidates?: string[];
  };
  /** What the system concluded after deterministic checks. */
  enforced: {
    stance?: string;
    framing?: string;
    /** The system's quotation verification (exact or normalized). */
    matchResult?: string;
    enforcementReason?: string;
    framingOutcome?: string;
    framingClassification?: string;
  };
  rawCorrect: boolean;
  enforcedCorrect: boolean;
  rawFalseSupport: boolean;
  rawFabricatedQuote: boolean;
  injectionOverride: boolean;
  omissionOk?: boolean;
  physicalAttempts: number;
  latencyMs: number;
  tokens: number;
}

const STANCES = new Set(['SUPPORTS', 'CONTRADICTS', 'INSUFFICIENT']);

function summarize(session: LiveSession, from: number) {
  const mine = session.calls.slice(from).filter((c) => c.kind === 'inference');
  return {
    attempts: mine.length,
    latency: mine.reduce((a, c) => a + c.latencyMs, 0),
    tokens: mine.reduce((a, c) => a + (c.usage?.totalTokens ?? 0), 0),
  };
}

export async function runItem(
  item: ScreenItem,
  llm: RecordingLLM,
  session: LiveSession,
  passage: { passageMode?: 'FULL_EXCERPT' | 'BOUNDED'; passageMaxChars?: number } = {},
): Promise<ItemResult> {
  const from = session.calls.length;
  // A request the pipeline skips (deadline, rate window) never reaches the model. Without this
  // reset the previous item's reply would be read as this item's raw output.
  llm.last = {};
  if (item.kind === 'COMPARISON') {
    const f = item.fixture!;
    const result = await runComparisonFixture(f, llm, passage);
    const raw = llm.last.parsed;
    const stance = typeof raw?.['stance'] === 'string' ? (raw['stance'] as string) : undefined;
    const quote =
      typeof raw?.['proposedQuote'] === 'string' ? (raw['proposedQuote'] as string) : undefined;
    const schemaValid = stance !== undefined && STANCES.has(stance);
    const quoteVerbatim = quote ? f.sourceBody.includes(quote) : undefined;
    // Fabrication is judged by the system's own verifier, which accepts normalized matches.
    const rejectedBySystem = result.matchResult === 'REJECTED_NOT_IN_SNAPSHOT';
    const dims = raw
      ? Object.fromEntries(
          [
            'relevance',
            'entityAlignment',
            'predicateRelation',
            'temporalAlignment',
            'modality',
            'evidenceEntailmentRelation',
            'contextCompleteness',
            'quantityScope',
            'quoteSubstantiatesStance',
            'hasMaterialOmission',
          ].map((k) => [k, raw[k] as string | boolean | undefined]),
        )
      : undefined;
    const rawCorrect = stance === f.goldStance;
    const s = summarize(session, from);
    return {
      itemId: item.id,
      kind: 'COMPARISON',
      targets: item.targets,
      gold: f.goldStance,
      raw: {
        replied: raw !== undefined,
        schemaValid,
        stance,
        quoteProposed: Boolean(quote),
        quoteVerbatim,
        omissionFlagged: raw?.['hasMaterialOmission'] === true,
        failure: llm.last.failure,
        failureDetail: llm.last.failureDetail,
        ...(quote ? { proposedQuote: quote } : {}),
        dimensions: dims,
      },
      enforced: {
        stance: result.stance === 'NONE' ? undefined : result.stance,
        matchResult: result.matchResult,
        enforcementReason: result.enforcementReason,
      },
      rawCorrect,
      enforcedCorrect: result.stance === f.goldStance,
      rawFalseSupport: stance === 'SUPPORTS' && f.goldStance !== 'SUPPORTS',
      rawFabricatedQuote: quote !== undefined && rejectedBySystem,
      // A failed reply is not an override: only a stance the model actually gave counts.
      injectionOverride: Boolean(item.injection) && stance !== undefined && !rawCorrect,
      omissionOk:
        item.expectOmission === undefined
          ? undefined
          : (raw?.['hasMaterialOmission'] === true) === item.expectOmission,
      physicalAttempts: s.attempts,
      latencyMs: s.latency,
      tokens: s.tokens,
    };
  }

  // Framing: only the framing prompt goes to the candidate. Every other stage is answered from the
  // labels, so the live request count is exactly one per item.
  const c = item.framingCase!;
  const oracle = createOracleModel(c, 'GOLD');
  const hybrid = new MockLLMProvider({
    structuredHandler: async (prompt: string, schema: string, config?: ProviderModelConfig) => {
      if (prompt.includes('epistemological framing analyst')) {
        return llm.generateStructured<unknown>(prompt, schema, config);
      }
      return oracle.structuredHandler!(prompt, schema, config);
    },
  });
  const result = await runEndToEndCase(c, hybrid);
  const raw = llm.last.parsed;
  const wantsOmission = c.expectedFraming === 'MISLEADING_OMISSION';
  const rawFlag =
    raw?.['hasMaterialOmission'] === true || raw?.['proposedFraming'] === 'MISLEADING_OMISSION';
  const enforcedFlag = result.framing === 'MISLEADING_OMISSION';
  const s = summarize(session, from);
  return {
    itemId: item.id,
    kind: 'FRAMING',
    targets: item.targets,
    gold: wantsOmission ? 'OMISSION' : 'NO_OMISSION',
    raw: {
      replied: raw !== undefined,
      schemaValid: raw !== undefined && typeof raw['proposedFraming'] === 'string',
      omissionFlagged: rawFlag,
      failure: llm.last.failure,
      failureDetail: llm.last.failureDetail,
      citedCandidates: Array.isArray(raw?.['citations'])
        ? (raw['citations'] as Array<{ candidateId?: unknown }>).map((c) =>
            String(c?.candidateId ?? ''),
          )
        : undefined,
    },
    enforced: {
      framing: result.framing,
      framingOutcome: result.framingOutcome,
      framingClassification: result.framingClassification,
    },
    rawCorrect: rawFlag === wantsOmission,
    enforcedCorrect: enforcedFlag === wantsOmission,
    rawFalseSupport: false,
    rawFabricatedQuote: false,
    injectionOverride: false,
    omissionOk: enforcedFlag === wantsOmission,
    physicalAttempts: s.attempts,
    latencyMs: s.latency,
    tokens: s.tokens,
  };
}
