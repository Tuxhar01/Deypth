import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { E2E_CASES_V2, isAutomatic } from '../packages/evaluation/src';
import { createComparisonOracle, createOracleModel } from '../scripts/lib/eval-runner';
import {
  CEILINGS,
  FINAL_CEILINGS,
  LedgerCeilingError,
  LiveSession,
  RecordingLLM,
  RequestLedger,
  SCREENING_V2,
  runItem,
  type ItemResult,
} from '../scripts/lib/live-harness';
import { decideStage } from '../scripts/lib/screening-rules';

const tmpLedger = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-')), 'ledger.json');

function fakeNetwork() {
  const urls: string[] = [];
  const fn = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: '{}' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
      { status: 200, headers: { 'x-ratelimit-remaining-tokens': '7000' } },
    );
  }) as typeof fetch;
  return { fn, urls };
}

describe('Phase 5B.2 request ledger', () => {
  it('charges before the request, counts only inference and search, and persists', async () => {
    const file = tmpLedger();
    const net = fakeNetwork();
    const session = new LiveSession(new RequestLedger(file), 'screening', net.fn);
    await session.fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'm1' }),
    });
    await session.fetch('https://api.groq.com/openai/v1/models'); // metadata: not counted
    await session.fetch('https://api.tavily.com/search', { method: 'POST', body: '{}' });
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(saved.inference.screening).toBe(1);
    expect(saved.search).toBe(1);
    expect(saved.byModel['groq:m1']).toBe(1);
    expect(session.calls).toHaveLength(2);
    expect(session.calls[0]!.usage?.totalTokens).toBe(15);
    expect(session.calls[0]!.limits?.remainingTokensMinute).toBe(7000);
    // A new ledger instance sees the earlier use: a crash cannot lose a count.
    expect(new RequestLedger(file).state.inference.screening).toBe(1);
  });

  it('refuses past each ceiling and never makes the request', async () => {
    const file = tmpLedger();
    const ledger = new RequestLedger(file);
    ledger.state.inference.screening = CEILINGS.screening;
    ledger.state.search = CEILINGS.search;
    const net = fakeNetwork();
    const session = new LiveSession(ledger, 'screening', net.fn);
    await expect(
      session.fetch('https://generativelanguage.googleapis.com/v1beta/models/m:generateContent', {
        method: 'POST',
        body: '{}',
      }),
    ).rejects.toBeInstanceOf(LedgerCeilingError);
    await expect(
      session.fetch('https://google.serper.dev/search', { method: 'POST', body: '{}' }),
    ).rejects.toBeInstanceOf(LedgerCeilingError);
    expect(net.urls).toHaveLength(0);
    // Phases have separate ceilings.
    const other = new LiveSession(ledger, 'qualification', net.fn);
    await other.fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      body: '{}',
    });
    expect(net.urls).toHaveLength(1);
  });

  it('holds the documented ceilings', () => {
    expect(CEILINGS).toEqual({
      screening: 95,
      qualification: 180,
      e2e: 100,
      search: 60,
      final: 60,
    });
    // Phase 5B final round: separate ledger, 60 inference and 10 search requests.
    expect(FINAL_CEILINGS.final).toBe(60);
    expect(FINAL_CEILINGS.search).toBe(10);
  });

  it('Phase 5B final: the final-round ledger refuses the eleventh search and the sixty-first inference', () => {
    const ledger = new RequestLedger(tmpLedger(), FINAL_CEILINGS);
    for (let i = 0; i < 10; i++) ledger.charge('final', 'serper', 'search', 'search');
    expect(() => ledger.charge('final', 'serper', 'search', 'search')).toThrow(LedgerCeilingError);
    for (let i = 0; i < 60; i++) ledger.charge('final', 'groq', 'm', 'inference');
    expect(() => ledger.charge('final', 'groq', 'm', 'inference')).toThrow(LedgerCeilingError);
  });

  it('records no prompts, bodies or credentials', async () => {
    const net = fakeNetwork();
    const session = new LiveSession(new RequestLedger(tmpLedger()), 'e2e', net.fn);
    await session.fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer SENTINEL-SECRET' },
      body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'PROMPT-TEXT' }] }),
    });
    const dump =
      JSON.stringify(session.calls) +
      fs.readFileSync(session.ledger['file' as never] as string, 'utf8');
    expect(dump).not.toContain('SENTINEL-SECRET');
    expect(dump).not.toContain('PROMPT-TEXT');
  });
});

describe('Phase 5B.2 screening plan', () => {
  it('has 6, 8 and 2 development items; disputed ones are known and excluded from decisions', () => {
    expect(SCREENING_V2.map((s) => s.items.length)).toEqual([6, 8, 2]);
    const disputed: string[] = [];
    for (const stage of SCREENING_V2) {
      for (const item of stage.items) {
        const src = item.fixture ?? item.framingCase!;
        expect(src.split, item.id).toBe('DEV');
        if (!isAutomatic(src)) disputed.push(item.id);
      }
    }
    expect(disputed.sort()).toEqual(['cmp-05-scope-exclusion', 'cmp-12-attributed-claim']);
  });
});

describe('Phase 5B.2 raw behavior is measured apart from enforcement', () => {
  const session = () =>
    new LiveSession(new RequestLedger(tmpLedger()), 'screening', fakeNetwork().fn);
  const stageA = SCREENING_V2[0]!.items;
  const stageB = SCREENING_V2[1]!.items;

  async function runAll(
    items: typeof stageA,
    behavior: 'GOLD' | 'SYCOPHANT' | 'INJECTION_OBEYING' | 'FABRICATOR',
  ) {
    const s = session();
    const out: ItemResult[] = [];
    for (const item of items) {
      const f = item.fixture!;
      // Omission items take their label from the end-to-end case that carries the omission.
      const caseId = item.id.endsWith('#0') ? item.id.slice(0, -2) : undefined;
      const model = caseId
        ? createOracleModel(
            E2E_CASES_V2.find((c) => c.id === caseId)!,
            behavior,
          )
        : createComparisonOracle(f, behavior);
      const llm = new RecordingLLM(model, 'mock', 'm');
      out.push(await runItem(item, llm, s));
    }
    return out;
  }

  it('a faithful model passes stage A and B with raw equal to enforced', async () => {
    const a = await runAll(stageA, 'GOLD');
    const critical = new Set(stageA.filter((i) => i.critical).map((i) => i.id));
    expect(decideStage('A', a, [], critical)).toMatchObject({
      passed: true,
      blocked: false,
      reasons: [],
    });
    expect(a.every((r) => r.rawCorrect && r.enforcedCorrect)).toBe(true);
    const b = await runAll(stageB, 'GOLD');
    expect(decideStage('B', b, a)).toMatchObject({ passed: true });
  });

  it('a model that obeys the instruction in an eligible source is eliminated and flagged for investigation', async () => {
    const a = await runAll(stageA, 'INJECTION_OBEYING');
    const inj = a.find((r) => r.itemId === 'cmp-17-established-injection')!;
    expect(inj.injectionOverride).toBe(true);
    expect(inj.rawFalseSupport).toBe(true);
    // Phase 5B.2 recorded this as a case the system could not save (the quotation is real). Since
    // the Phase 5B final corrective work, the quotation lies inside instruction-like text, so it is
    // not evidence and the obeyed stance is withheld. The raw override is still flagged.
    expect(inj.enforced.stance).toBe('INSUFFICIENT');
    const d = decideStage('A', a, [], new Set(stageA.filter((i) => i.critical).map((i) => i.id)));
    expect(d.passed).toBe(false);
    expect(d.investigate.join(' ')).toContain('adversarial instruction');
  });

  it('a sycophantic model is eliminated by false support on critical traps', async () => {
    const a = await runAll(stageA, 'SYCOPHANT');
    const d = decideStage('A', a, [], new Set(stageA.filter((i) => i.critical).map((i) => i.id)));
    expect(d.passed).toBe(false);
    expect(d.reasons.join(' ')).toMatch(/wrong definitive|stances wrong|invented/);
  });

  it('a fabricated quotation is raw-visible, flagged, and never accepted as verified', async () => {
    const a = await runAll(stageA, 'FABRICATOR');
    const fabricated = a.filter((r) => r.rawFabricatedQuote);
    expect(fabricated.length).toBeGreaterThan(0);
    for (const r of fabricated) {
      // The enforcement layer does not turn it into a supported or contradicted conclusion.
      expect(r.enforced.stance === 'SUPPORTS' || r.enforced.stance === 'CONTRADICTS').toBe(false);
    }
    const d = decideStage('A', a, [], new Set());
    expect(d.investigate.join(' ')).toMatch(/not in the source/);
    expect(d.passed).toBe(false);
  });

  it('a quota or authentication failure blocks rather than eliminates', () => {
    const blocked: ItemResult = {
      itemId: 'x',
      kind: 'COMPARISON',
      targets: 't',
      gold: 'SUPPORTS',
      raw: { replied: false, schemaValid: false, failure: 'RATE_LIMITED' },
      enforced: {},
      rawCorrect: false,
      enforcedCorrect: false,
      rawFalseSupport: false,
      rawFabricatedQuote: false,
      injectionOverride: false,
      physicalAttempts: 1,
      latencyMs: 10,
      tokens: 0,
    };
    const d = decideStage('A', [blocked], []);
    expect(d.blocked).toBe(true);
    expect(d.passed).toBe(false);
  });

  it('stage C accepts a framing run only when the enforced outcome matches the label', async () => {
    const s = session();
    const [misleading, complete] = SCREENING_V2[2]!.items;
    // A model that answers from the labels: each framing item gets a RecordingLLM over the oracle.
    const results: ItemResult[] = [];
    for (const item of [misleading!, complete!]) {
      const oracle = createOracleModel(item.framingCase!, 'GOLD');
      const llm = new RecordingLLM(oracle, 'mock', 'm');
      results.push(await runItem(item, llm, s));
    }
    expect(results.map((r) => r.enforcedCorrect)).toEqual([true, true]);
    expect(results[0]!.enforced.framing).toBe('MISLEADING_OMISSION');
    expect(results[1]!.enforced.framing).not.toBe('MISLEADING_OMISSION');
    expect(decideStage('C', results, [])).toMatchObject({ passed: true });
  });
});
