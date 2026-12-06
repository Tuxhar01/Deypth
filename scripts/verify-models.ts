/**
 * Metadata-only checks of model identifiers and account limits (no inference, no search).
 *   pnpm exec tsx scripts/verify-models.ts
 * Prints model ids, token limits and quota counters. Never prints credentials or response bodies.
 */
import fs from 'node:fs';
import path from 'node:path';

function loadEnvFile(p: string): void {
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const v = m[2]!.trim().replace(/^['"]|['"]$/g, '');
    if (process.env[m[1]!] === undefined && v.length > 0) process.env[m[1]!] = v;
  }
}
loadEnvFile(path.resolve(process.cwd(), '.env.local'));

/** The metadata fields read below. Gemini model, Groq model list and OpenRouter key responses. */
interface ProviderMeta {
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  supportedGenerationMethods?: string[];
  data?: unknown;
}
interface GroqModel {
  id: string;
  context_window?: number;
  max_completion_tokens?: number;
}
interface OpenRouterKey {
  is_free_tier?: boolean;
  free_model_daily_requests?: number;
  limit_remaining?: number | null;
}

async function getJson(
  url: string,
  headers: Record<string, string>,
): Promise<{ status: number; data: ProviderMeta | null; headers: Headers }> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  let data: ProviderMeta | null = null;
  try {
    data = (await res.json()) as ProviderMeta;
  } catch {
    /* not JSON */
  }
  return { status: res.status, data, headers: res.headers };
}

async function main(): Promise<void> {
  const out: Record<string, unknown> = {};

  const gKey = process.env['GEMINI_API_KEY'];
  if (gKey) {
    const rows: unknown[] = [];
    for (const id of ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.8-flash']) {
      const r = await getJson(`https://generativelanguage.googleapis.com/v1beta/models/${id}`, {
        'x-goog-api-key': gKey,
      });
      rows.push({
        id,
        status: r.status,
        inputTokenLimit: r.data?.inputTokenLimit,
        outputTokenLimit: r.data?.outputTokenLimit,
        generateContent: r.data?.supportedGenerationMethods?.includes('generateContent'),
      });
    }
    out['gemini'] = rows;
  }

  const grKey = process.env['GROQ_API_KEY'];
  if (grKey) {
    const r = await getJson('https://api.groq.com/openai/v1/models', {
      Authorization: `Bearer ${grKey}`,
    });
    const wanted = ['openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b'];
    const models: GroqModel[] = Array.isArray(r.data?.data) ? (r.data.data as GroqModel[]) : [];
    const ids = models.map((m) => m.id);
    out['groq'] = {
      status: r.status,
      available: Object.fromEntries(wanted.map((w) => [w, ids.includes(w)])),
      contextWindows: Object.fromEntries(
        models
          .filter((m) => wanted.includes(m.id))
          .map((m) => [
            m.id,
            { context: m.context_window, maxCompletion: m.max_completion_tokens },
          ]),
      ),
    };
  }

  const orKey = process.env['OPENROUTER_API_KEY'];
  if (orKey) {
    const r = await getJson('https://openrouter.ai/api/v1/key', {
      Authorization: `Bearer ${orKey}`,
    });
    const d = r.data?.data as OpenRouterKey | undefined;
    out['openrouter'] = {
      status: r.status,
      isFreeTier: d?.is_free_tier,
      freeModelDailyRequests: d?.free_model_daily_requests,
      creditLimitRemaining: d?.limit_remaining,
    };
  }

  console.log(
    JSON.stringify(
      {
        checkedAt: new Date().toISOString(),
        note: 'Metadata only. No inference or search request was made.',
        ...out,
      },
      null,
      2,
    ),
  );
}

main().catch((e) => {
  console.error(e instanceof Error ? e.name : 'Error');
  process.exitCode = 1;
});
