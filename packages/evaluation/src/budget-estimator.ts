import type { ComparisonFixture, EvalCase } from './eval-schema';

/**
 * Estimates the model requests and tokens a live evaluation run would need, from the fixtures.
 * It exists so a live run can be approved against a stated budget before anything is called.
 * The numbers are planning estimates, not measurements: prompt sizes use the fixture text and a
 * fixed overhead, and completions use fixed allowances.
 */
export interface UsageEstimate {
  label: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

const CHARS_PER_TOKEN = 3.5;
/** Fixed prompt text around an excerpt (instructions and schema description), in characters. */
const COMPARISON_OVERHEAD_CHARS = 5500;
const SMALL_PROMPT_CHARS = 1800;
const COMPARISON_COMPLETION_TOKENS = 500;
const SMALL_COMPLETION_TOKENS = 300;
/** Share of calls assumed to need one counted repair attempt. */
const REPAIR_ALLOWANCE = 0.1;
const FULL_EXCERPT_CHARS = 25000;

const tokens = (chars: number) => Math.ceil(chars / CHARS_PER_TOKEN);

function finish(
  label: string,
  requests: number,
  prompt: number,
  completion: number,
): UsageEstimate {
  const withRepair = Math.ceil(requests * (1 + REPAIR_ALLOWANCE));
  const scale = requests === 0 ? 1 : withRepair / requests;
  const p = Math.ceil(prompt * scale);
  const c = Math.ceil(completion * scale);
  return { label, requests: withRepair, promptTokens: p, completionTokens: c, totalTokens: p + c };
}

/** Whether the statement alone settles framing with no model call (see framingNeedsNoModelCall). */
function isNumericalContradictionCase(c: EvalCase): boolean {
  return c.category === 'NUMERICAL_CONTRADICTION';
}

export function estimateEndToEnd(
  label: string,
  cases: EvalCase[],
  options: { excerptChars?: number } = {},
): UsageEstimate {
  const excerptChars = options.excerptChars ?? FULL_EXCERPT_CHARS;
  let requests = 0;
  let prompt = 0;
  let completion = 0;
  for (const c of cases) {
    // Claim extraction, claim relationships, query generation, contextual query generation.
    requests += 4;
    prompt += 4 * tokens(SMALL_PROMPT_CHARS + c.statement.length);
    completion += 4 * SMALL_COMPLETION_TOKENS;
    // Atomic comparisons are skipped for numerically contradictory claims.
    if (!isNumericalContradictionCase(c)) {
      const fetchable = c.sources.filter((s) => !s.fetchFails).slice(0, 4);
      for (const s of fetchable) {
        requests += 1;
        prompt += tokens(COMPARISON_OVERHEAD_CHARS + Math.min(s.body.length, excerptChars));
        completion += COMPARISON_COMPLETION_TOKENS;
      }
      // Framing runs only when there is evidence to frame.
      if (fetchable.length > 0 && !c.simulateProviderOutage) {
        requests += 1;
        prompt += tokens(SMALL_PROMPT_CHARS + c.statement.length + 3000);
        completion += SMALL_COMPLETION_TOKENS * 2;
      }
    }
  }
  return finish(label, requests, prompt, completion);
}

export function estimateComparison(
  label: string,
  fixtures: ComparisonFixture[],
  options: { excerptChars?: number } = {},
): UsageEstimate {
  const excerptChars = options.excerptChars ?? FULL_EXCERPT_CHARS;
  const prompt = fixtures.reduce(
    (sum, f) =>
      sum + tokens(COMPARISON_OVERHEAD_CHARS + Math.min(f.sourceBody.length, excerptChars)),
    0,
  );
  return finish(label, fixtures.length, prompt, fixtures.length * COMPARISON_COMPLETION_TOKENS);
}

export function estimateSmoke(label: string, calls: number): UsageEstimate {
  return finish(label, calls, calls * tokens(SMALL_PROMPT_CHARS), calls * SMALL_COMPLETION_TOKENS);
}

export function sumEstimates(label: string, parts: UsageEstimate[]): UsageEstimate {
  return {
    label,
    requests: parts.reduce((a, p) => a + p.requests, 0),
    promptTokens: parts.reduce((a, p) => a + p.promptTokens, 0),
    completionTokens: parts.reduce((a, p) => a + p.completionTokens, 0),
    totalTokens: parts.reduce((a, p) => a + p.totalTokens, 0),
  };
}
