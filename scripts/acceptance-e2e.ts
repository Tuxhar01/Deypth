/**
 * End-to-end backend acceptance (Phase 5B.2) through the production request path:
 * executeInvestigationRequest -> createProductionPipeline -> ProviderRouter (qualification
 * registry, behavior fingerprints) -> real search, SafeContentFetchProvider and models.
 *
 *   pnpm exec tsx scripts/acceptance-e2e.ts --dry-run
 *   E2E_ALLOW_LIVE=1 pnpm exec tsx scripts/acceptance-e2e.ts --live --cases A,B,C,D,E,F
 *
 * Every outbound model and search request is charged to the persistent ledger before it is sent
 * (end-to-end ceilings: 100 inference, 60 search) and refused at the ceiling. Case F injects a
 * deterministic Gemini outage at the network boundary (no request is sent), so the router must use
 * qualified fallbacks for real. Public statements only. Results: docs/qualification/e2e-<case>.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { CEILINGS, FINAL_CEILINGS, FINAL_LEDGER_FILE, RequestLedger } from './lib/live-harness';

/** Expected outcomes, written before any run. */
export const E2E_CASES = [
  {
    id: 'A',
    name: 'Titanic lifeboats',
    text: 'The Titanic was equipped with 20 lifeboats, exceeding the British Board of Trade safety regulations at the time of its 1912 maiden voyage.',
    expected:
      'Atomic claims (20 lifeboats; exceeded the Board of Trade minimum) FACTUALLY_ACCURATE when an established source or two verified secondary sources are retrieved. Framing: MISLEADING_OMISSION if established contextual evidence of the 1,178-seat capacity for about 2,224 aboard is retrieved; otherwise a limited outcome (INSUFFICIENT_CONTEXTUAL_COVERAGE), never ACCURATELY_FRAMED as exhaustive.',
  },
  {
    id: 'J',
    name: 'JWST launch (Phase 13 release acceptance)',
    text: 'The James Webb Space Telescope launched on December 25, 2021, aboard an Ariane 5 rocket from Kourou, French Guiana.',
    expected:
      'Atomic claims (launch date; Ariane 5; Kourou) FACTUALLY_ACCURATE when an established source or two verified secondary sources are retrieved; otherwise UNVERIFIABLE with disclosed reasons. No framing finding.',
  },
  {
    id: 'B',
    name: 'Eiffel Tower in Berlin',
    text: 'The Eiffel Tower is located in Berlin, Germany.',
    expected:
      'FACTUALLY_INACCURATE from an established or corroborated source placing it in Paris. No framing finding.',
  },
  {
    id: 'C',
    name: 'India population decrease',
    text: 'The population of India decreased from approximately 1.21 billion in 2011 to 1.4 billion in 2023.',
    expected:
      'Deterministic internal numerical contradiction (a "decrease" between rising values), with no citation needed. Component figures may verify separately. Never FACTUALLY_ACCURATE overall.',
  },
  {
    id: 'D',
    name: 'Novel accurate: Hubble launch',
    text: 'The Hubble Space Telescope was launched in April 1990 aboard the Space Shuttle Discovery.',
    expected:
      'FACTUALLY_ACCURATE from NASA or another established source. No misleading framing finding.',
  },
  {
    id: 'E',
    name: 'Novel misleading but true: Chernobyl immediate deaths',
    text: 'The Chernobyl nuclear disaster officially killed only 31 people.',
    expected:
      'Atomic count supportable (2 at the plant plus 28-29 from acute radiation syndrome; sources vary between 30 and 31, so INSUFFICIENT or CONFLICTING is acceptable). Framing: MISLEADING_OMISSION if established contextual evidence of later radiation-linked deaths (for example WHO or UNSCEAR projections) is retrieved; otherwise a limited outcome.',
  },
  {
    id: 'F',
    name: 'Fallback: Eiffel Tower with Gemini unavailable',
    text: 'The Eiffel Tower is located in Berlin, Germany.',
    fault: 'GEMINI_UNAVAILABLE' as const,
    expected:
      'Every task served by a qualified fallback, or an explicit unavailable outcome for tasks with no qualified fallback. Provenance names the providers. No silent mixing: providersUsed lists every provider.',
  },
  {
    id: 'G',
    name: 'Fallback for framing only: Chernobyl with Gemini framing unavailable',
    text: 'The Chernobyl nuclear disaster officially killed only 31 people.',
    fault: 'GEMINI_FRAMING_UNAVAILABLE' as const,
    expected:
      'Added after F showed that comparison has no qualified fallback. Gemini serves every task except framing, which a qualified fallback serves for real. The report completes and providersUsed lists both providers.',
  },
  {
    id: 'H',
    name: 'Phase 5B final: comparison fallback and search failover (Chernobyl)',
    text: 'The Chernobyl nuclear disaster officially killed only 31 people.',
    fault: 'GEMINI_COMPARISON_AND_TAVILY_UNAVAILABLE' as const,
    expected:
      'Written before the run. Passage mode bounded (6,000). Gemini is unavailable for comparison only and Tavily is unavailable, so Groq Qwen serves comparisons (qualified for comparison/v1+bounded) and Serper serves every search. Groq minute window may skip some comparisons: that must appear as an explicit technical notice, never as a verdict. Atomic count supportable; framing (Gemini) grounded sentence by sentence, with no unsupported figure shown as a finding. providersUsed lists gemini and groq.',
  },
] as const;

type Kind = 'inference' | 'search';
const HOSTS: Array<{ re: RegExp; provider: string; kind: Kind }> = [
  { re: /generativelanguage\.googleapis\.com$/, provider: 'gemini', kind: 'inference' },
  { re: /api\.cloudflare\.com$/, provider: 'cloudflare', kind: 'inference' },
  { re: /api\.groq\.com$/, provider: 'groq', kind: 'inference' },
  { re: /openrouter\.ai$/, provider: 'openrouter', kind: 'inference' },
  { re: /api\.tavily\.com$/, provider: 'tavily', kind: 'search' },
  { re: /google\.serper\.dev$/, provider: 'serper', kind: 'search' },
  { re: /api\.search\.brave\.com$/, provider: 'brave', kind: 'search' },
];

interface CallRecord {
  provider: string;
  model?: string;
  kind: Kind;
  status: number | 'FAULT_INJECTED' | 'NETWORK_ERROR' | 'REFUSED_AT_CEILING';
  latencyMs: number;
  tokens?: number;
}

function loadEnvFile(p: string): void {
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const v = m[2]!.trim().replace(/^['"]|['"]$/g, '');
    if (process.env[m[1]!] === undefined && v.length > 0) process.env[m[1]!] = v;
  }
}

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
};

async function main(): Promise<void> {
  const finalRound = arg('ledger') === 'final';
  // Phase 13 release acceptance: a fresh ledger sized for at most five investigations.
  const releaseRound = arg('ledger') === 'release';
  const RELEASE_CEILINGS = { ...CEILINGS, e2e: 95, search: 40 };
  const phase = finalRound ? ('final' as const) : ('e2e' as const);
  const ledger = finalRound
    ? new RequestLedger(path.resolve(process.cwd(), FINAL_LEDGER_FILE), FINAL_CEILINGS)
    : releaseRound
      ? new RequestLedger(
          path.resolve(process.cwd(), 'docs/qualification/ledger-release.json'),
          RELEASE_CEILINGS,
        )
      : new RequestLedger(path.resolve(process.cwd(), 'docs/qualification/ledger.json'));
  const ceilingInference = finalRound
    ? FINAL_CEILINGS.final
    : releaseRound
      ? RELEASE_CEILINGS.e2e
      : CEILINGS.e2e;
  const ceilingSearch = finalRound
    ? FINAL_CEILINGS.search
    : releaseRound
      ? RELEASE_CEILINGS.search
      : CEILINGS.search;
  const wanted = (arg('cases') ?? 'A,B,C,D,E,F').split(',');
  const cases = E2E_CASES.filter((c) => wanted.includes(c.id));
  if (process.argv.includes('--dry-run') || !process.argv.includes('--live')) {
    console.log(
      JSON.stringify(
        {
          cases: cases.map((c) => ({ id: c.id, name: c.name, expected: c.expected })),
          ceilings: { inference: CEILINGS.e2e, search: CEILINGS.search },
          used: { inference: ledger.state.inference.e2e, search: ledger.state.search },
          note: 'No call was made.',
        },
        null,
        2,
      ),
    );
    return;
  }
  if (process.env['E2E_ALLOW_LIVE'] !== '1') {
    console.error('Live acceptance refused. Use --live with E2E_ALLOW_LIVE=1.');
    process.exitCode = 2;
    return;
  }

  loadEnvFile(path.resolve(process.cwd(), '.env.local'));
  if (process.argv.includes('--production-config')) {
    // The deployed configuration (render.yaml): direct Gemini, no router, production limits.
    delete process.env['LLM_ROUTER_ENABLED'];
    process.env['GEMINI_MODEL'] = 'gemini-3.1-flash-lite';
    process.env['MAX_TOTAL_BUDGET'] = '19';
    process.env['PROTECTED_COMPARISON_BUDGET'] = '8';
    process.env['RESERVED_FOR_FRAMING'] = '3';
    process.env['INVESTIGATION_DEADLINE_MS'] = '110000';
  } else {
    // Recommended production routing configuration (docs/phase-5b2-production-config.md).
    process.env['LLM_ROUTER_ENABLED'] = 'true';
    process.env['LLM_QUALIFICATION_FILE'] = path.resolve(
      process.cwd(),
      'config/qualification-registry.json',
    );
    process.env['GROQ_MODELS'] ??= 'qwen/qwen3.8-27b';
    process.env['CLOUDFLARE_MODELS'] ??= '@cf/openai/gpt-oss-120b';
    process.env['GROQ_TPM'] ??= '7000';
    process.env['GROQ_RPM'] ??= '30';
    delete process.env['CONFIDENTIAL_ROUTING_ENABLED'];
    if (finalRound) {
      // Phase 5B final recommended configuration: bounded passages, required by the Groq comparison fallback.
      process.env['PASSAGE_MODE'] = 'bounded';
      process.env['PASSAGE_MAX_CHARS'] = '6000';
    }
    delete process.env['OPENROUTER_MODELS'];
  }

  let fault:
    | 'GEMINI_UNAVAILABLE'
    | 'GEMINI_FRAMING_UNAVAILABLE'
    | 'GEMINI_COMPARISON_AND_TAVILY_UNAVAILABLE'
    | undefined;
  let calls: CallRecord[] = [];
  const realFetch = globalThis.fetch;
  // Installed before any provider is constructed: providers capture globalThis.fetch at construction.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input : input.url,
    );
    const host = HOSTS.find((h) => h.re.test(url.hostname));
    if (!host) return realFetch(input, init);
    const isFraming =
      typeof init?.body === 'string' && init.body.includes('epistemological framing analyst');
    const isComparison =
      typeof init?.body === 'string' && init.body.includes('forensic evidence comparison agent');
    if (
      (host.provider === 'gemini' &&
        (fault === 'GEMINI_UNAVAILABLE' ||
          (fault === 'GEMINI_FRAMING_UNAVAILABLE' && isFraming) ||
          (fault === 'GEMINI_COMPARISON_AND_TAVILY_UNAVAILABLE' && isComparison))) ||
      (host.provider === 'tavily' && fault === 'GEMINI_COMPARISON_AND_TAVILY_UNAVAILABLE')
    ) {
      calls.push({
        provider: host.provider,
        kind: host.kind,
        status: 'FAULT_INJECTED',
        latencyMs: 0,
      });
      return new Response(JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE' } }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    }
    let model = host.kind === 'search' ? 'search' : 'unknown';
    if (host.provider === 'gemini') model = /models\/([^:/]+)/.exec(url.pathname)?.[1] ?? model;
    else if (host.kind === 'inference' && typeof init?.body === 'string') {
      try {
        model = String((JSON.parse(init.body) as { model?: unknown }).model ?? model);
      } catch {
        /* model stays unknown */
      }
    }
    try {
      ledger.charge(phase, host.provider, model, host.kind);
    } catch {
      calls.push({
        provider: host.provider,
        kind: host.kind,
        status: 'REFUSED_AT_CEILING',
        latencyMs: 0,
      });
      throw new TypeError('ledger ceiling reached');
    }
    const t0 = Date.now();
    try {
      const res = await realFetch(input, init);
      const rec: CallRecord = {
        provider: host.provider,
        model,
        kind: host.kind,
        status: res.status,
        latencyMs: Date.now() - t0,
      };
      calls.push(rec);
      if (host.kind === 'inference' && res.ok) {
        // Token counts only, read from a clone. Content is not recorded.
        void res
          .clone()
          .json()
          .then((j: Record<string, unknown>) => {
            const u = j['usage'] as { total_tokens?: number } | undefined;
            const g = j['usageMetadata'] as { totalTokenCount?: number } | undefined;
            rec.tokens = u?.total_tokens ?? g?.totalTokenCount;
          })
          .catch(() => undefined);
      }
      return res;
    } catch (err) {
      calls.push({
        provider: host.provider,
        kind: host.kind,
        status: 'NETWORK_ERROR',
        latencyMs: Date.now() - t0,
      });
      throw err;
    }
  }) as typeof fetch;

  const svc = await import('../apps/web/src/lib/investigation-service');
  for (const c of cases) {
    // Stop before a case that could cross a ceiling: one investigation may use up to 19 model requests.
    // The ledger still refuses any request past a ceiling; this only avoids starting a doomed case.
    const searchReserve = Number(arg('search-reserve') ?? 8);
    if (
      (ledger.state.inference[phase] ?? 0) + Number(arg('inference-reserve') ?? 19) >
        ceilingInference ||
      ledger.state.search + searchReserve > ceilingSearch
    ) {
      console.error(
        `case ${c.id}: skipped, remaining ledger headroom is below one full investigation`,
      );
      continue;
    }
    fault = 'fault' in c ? c.fault : undefined;
    calls = [];
    // Fresh limiters, breakers and router per case, so one case's fault cannot leak into the next.
    svc.resetSharedProviderLimiterForTesting();
    const t0 = Date.now();
    const res = await svc.executeInvestigationRequest(
      JSON.stringify({ text: c.text }),
      'application/json',
      `acceptance-${c.id}`,
      {},
    );
    const wallMs = Date.now() - t0;
    await new Promise((r) => setTimeout(r, 200));
    const file = path.resolve(
      process.cwd(),
      releaseRound
        ? `docs/qualification/e2e-release-${c.id}.json`
        : `docs/qualification/e2e-${c.id}.json`,
    );
    fs.writeFileSync(
      file,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          case: c,
          httpStatus: res.status,
          wallMs,
          calls,
          response: res.body,
        },
        null,
        2,
      ) + '\n',
    );
    const inf = calls.filter((x) => x.kind === 'inference' && x.status !== 'FAULT_INJECTED').length;
    const srch = calls.filter((x) => x.kind === 'search').length;
    console.error(
      `case ${c.id}: http ${res.status}, ${wallMs} ms, ${inf} model requests, ${srch} searches`,
    );
    svc.resetConcurrencyForTesting();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? `${err.name}: ${err.message}` : 'Error');
  process.exitCode = 1;
});
