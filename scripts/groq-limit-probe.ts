/**
 * One-request diagnostic for an unexplained Groq 429 (Phase 5B.2).
 *   QUAL_ALLOW_LIVE=1 pnpm exec tsx scripts/groq-limit-probe.ts <model>
 * Charged to the qualification ledger. Prints the status, Retry-After, the rate-limit headers and
 * which limit the error names (an enum only: the provider message is never printed).
 */
import fs from 'node:fs';
import path from 'node:path';
import { FINAL_CEILINGS, FINAL_LEDGER_FILE, RequestLedger } from './lib/live-harness';

function loadEnv(p: string) {
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m && process.env[m[1]!] === undefined && m[2]!.trim())
      process.env[m[1]!] = m[2]!.trim().replace(/^['"]|['"]$/g, '');
  }
}

async function main() {
  if (process.env['QUAL_ALLOW_LIVE'] !== '1') throw new Error('refused');
  loadEnv(path.resolve(process.cwd(), '.env.local'));
  const model = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'qwen/qwen3.8-27b';
  const finalRound = process.argv.includes('--final');
  const ledger = finalRound
    ? new RequestLedger(path.resolve(process.cwd(), FINAL_LEDGER_FILE), FINAL_CEILINGS)
    : new RequestLedger(path.resolve(process.cwd(), 'docs/qualification/ledger.json'));
  ledger.charge(finalRound ? 'final' : 'qualification', 'groq', model, 'inference');
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${process.env['GROQ_API_KEY']}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: 'Reply with the word ok.' }],
      max_tokens: 16,
    }),
  });
  const body = await res.text();
  const limit = /tokens per day|\(TPD\)/i.test(body)
    ? 'TOKENS_PER_DAY'
    : /requests per day|\(RPD\)/i.test(body)
      ? 'REQUESTS_PER_DAY'
      : /tokens per minute|\(TPM\)/i.test(body)
        ? 'TOKENS_PER_MINUTE'
        : /requests per minute|\(RPM\)/i.test(body)
          ? 'REQUESTS_PER_MINUTE'
          : /capacity|overloaded/i.test(body)
            ? 'CAPACITY'
            : res.ok
              ? 'NONE'
              : 'UNRECOGNISED';
  const h = (n: string) => res.headers.get(n) ?? undefined;
  console.log(
    JSON.stringify({
      status: res.status,
      limitNamed: limit,
      retryAfter: h('retry-after'),
      remainingRequestsDay: h('x-ratelimit-remaining-requests'),
      remainingTokensMinute: h('x-ratelimit-remaining-tokens'),
      resetRequests: h('x-ratelimit-reset-requests'),
      resetTokens: h('x-ratelimit-reset-tokens'),
    }),
  );
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : 'Error');
  process.exitCode = 1;
});
