import { InvestigationPipeline } from '@ghostwriter/pipeline';
import {
  GeminiProviderError,
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import type { IDatabaseClient } from '@ghostwriter/db';
import {
  createAcceptanceDatabase,
  insertTestUser,
  type TestDatabaseContext,
} from '@ghostwriter/db/testing';

export const WEBB_STATEMENT = 'The James Webb Space Telescope launched on December 25, 2021.';
export const SOURCE_1_URL = 'https://science.nasa.gov/mission/webb/';
export const SOURCE_1_SNAPSHOT = `NASA Spacecraft Details\nWebb launched on Dec. 25th 2021.\nIt is an international program led by NASA.`;
export const SOURCE_2_URL = 'https://science.nasa.gov/mission/webb/launch/';
export const SOURCE_2_SNAPSHOT = `NASA Launch Coverage\nThe James Webb Space Telescope was launched on December 25, 2021.`;
export const SUPPORT_QUOTE = 'The James Webb Space Telescope was launched on December 25, 2021.';

export type FixtureOutcome = 'complete' | 'partial' | 'insufficient' | 'failed';

const SUPPORTING = {
  proposedQuote: SUPPORT_QUOTE,
  stance: 'SUPPORTS',
  relevance: 'DIRECTLY_RELEVANT',
  entityAlignment: 'EXACT_MATCH',
  predicateRelation: 'EQUIVALENT',
  temporalAlignment: 'EXACT_OR_CONTAINED',
  modality: 'FACTUAL_HISTORICAL',
  evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
  contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
  quoteSupportsVerdict: true,
  divergenceNotes: 'The source confirms the launch date.',
};

/**
 * Deterministic pipelines (mock model, search and fetch; no network) for each report outcome:
 * complete (COMPLETED), partial (PARTIAL_FAILURE: one comparison fails technically), insufficient
 * (INSUFFICIENT_EVIDENCE) and failed (every comparison fails: no report).
 */
export function createFixturePipeline(
  outcome: FixtureOutcome,
  hooks: { onComparison?: () => Promise<void> } = {},
): InvestigationPipeline {
  const llm = new MockLLMProvider({
    structuredHandler: async (prompt: string) => {
      if (prompt.includes('extract atomic, verifiable factual claims')) {
        return { claims: [{ claimText: WEBB_STATEMENT, quoteInInput: WEBB_STATEMENT }] };
      }
      if (prompt.includes('targeted, neutral web search queries')) {
        return { queries: ['James Webb launch date'] };
      }
      if (prompt.includes('forensic evidence comparison agent')) {
        await hooks.onComparison?.();
        const urlMatch = prompt.match(/Source: [^(\n]+ \((https:\/\/[^)]+)\)/);
        const sourceUrl = urlMatch ? urlMatch[1]! : '';
        if (outcome === 'failed') {
          throw new GeminiProviderError('503 Service Unavailable: high demand', 503, true);
        }
        if (outcome === 'partial' && sourceUrl === SOURCE_1_URL) {
          throw new GeminiProviderError('503 Service Unavailable', 503, true);
        }
        if (outcome === 'insufficient') {
          return {
            proposedQuote: undefined,
            stance: 'INSUFFICIENT',
            relevance: 'IRRELEVANT',
            quoteSupportsVerdict: false,
            divergenceNotes: 'The source does not address the claim.',
          };
        }
        return SUPPORTING;
      }
      return {};
    },
  });
  const results =
    outcome === 'complete'
      ? [{ title: 'Launch', url: SOURCE_2_URL, snippet: 'Launched' }]
      : [
          { title: 'Source 1', url: SOURCE_1_URL, snippet: 'S1' },
          { title: 'Source 2', url: SOURCE_2_URL, snippet: 'S2' },
        ];
  return new InvestigationPipeline({
    llmProvider: llm,
    searchProvider: new MockSearchProvider({ searchHandler: async () => results }),
    fetchProvider: new MockContentFetchProvider({
      urlMap: {
        [SOURCE_1_URL]: { body: SOURCE_1_SNAPSHOT },
        [SOURCE_2_URL]: { body: SOURCE_2_SNAPSHOT },
      },
    }),
  });
}

export const EXPECTED_STATUS: Record<Exclude<FixtureOutcome, 'failed'>, string> = {
  complete: 'COMPLETED',
  partial: 'PARTIAL_FAILURE',
  insufficient: 'INSUFFICIENT_EVIDENCE',
};

export interface WorkspaceDb extends TestDatabaseContext {
  client: IDatabaseClient;
}

/** All migrations and two users: the emulator, or real PostgreSQL when DB_ACCEPTANCE=real. */
export async function createWorkspaceDb(): Promise<WorkspaceDb> {
  const ctx = await createAcceptanceDatabase();
  await ctx.runner.runMigrations();
  await insertTestUser(ctx.client, 'alice', 'alice@example.test');
  await insertTestUser(ctx.client, 'bob', 'bob@example.test');
  return ctx;
}

export const AUTH_TEST_ENV: Record<string, string> = {
  DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  BETTER_AUTH_SECRET: 'test-secret-that-is-long-enough-0123456789',
  BETTER_AUTH_URL: 'http://localhost:3000',
  GITHUB_CLIENT_ID: 'test-client-id',
  GITHUB_CLIENT_SECRET: 'test-client-secret-value',
};

export function applyEnv(env: Record<string, string>): () => void {
  const previous: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    previous[k] = process.env[k];
    process.env[k] = v;
  }
  return () => {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}
