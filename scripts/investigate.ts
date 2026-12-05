#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import { InvestigationPipeline, type InvestigationPipelineOptions } from '@ghostwriter/pipeline';
import {
  createSearchProvider,
  GeminiLLMProvider,
  loadValidatedBudgetConfig,
  resolveDeadlineEnvelope,
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
  SafeContentFetchProvider,
} from '@ghostwriter/providers';
import { MigrationRunner, parseDatabaseConfig, PgDatabaseClient } from '@ghostwriter/db';

function loadEnvFile(envPath: string) {
  if (fs.existsSync(envPath)) {
    try {
      const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx > 0) {
          const key = trimmed.slice(0, eqIdx).trim();
          let val = trimmed.slice(eqIdx + 1).trim();
          if (
            (val.startsWith('"') && val.endsWith('"')) ||
            (val.startsWith("'") && val.endsWith("'"))
          ) {
            val = val.slice(1, -1);
          }
          if (!process.env[key] && val.length > 0) {
            process.env[key] = val;
          }
        }
      }
    } catch {
      // ignore
    }
  }
}

loadEnvFile(path.resolve(process.cwd(), '.env'));
loadEnvFile(path.resolve(process.cwd(), '.env.local'));

async function main() {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    console.log(`
Ghostwriter v2 — Automated Context & Evidence Investigation CLI

USAGE:
  pnpm investigate "<statement to investigate>" [options]

OPTIONS:
  --mock         Force deterministic mock provider execution (offline / demo mode)
  --json         Output raw structured JSON report
  --diagnostics  Output safe comparison & span matching diagnostics
  --help, -h     Show this help message

ENVIRONMENT VARIABLES:
  GEMINI_API_KEY         Google Gemini API Key (required for live AI)
  BRAVE_SEARCH_API_KEY   Brave Search API Key (or TAVILY_API_KEY / SERPER_API_KEY)
  GEMINI_MODEL           Gemini model override (default: gemini-2.0-flash / gemini-2.5-flash)
  DATABASE_URL           PostgreSQL connection string (optional; enables persistence)

EXAMPLES:
  pnpm investigate "The Eiffel Tower was moved to Tokyo in 1985"
  pnpm investigate "The Eiffel Tower is located in Paris, France" --mock
`);
    process.exit(0);
  }

  const isMock = args.includes('--mock');
  const isJson = args.includes('--json');
  const isDiagnostics = args.includes('--diagnostics') || args.includes('-d');
  const statement = args
    .filter((a) => !a.startsWith('--') && !a.startsWith('-'))
    .join(' ')
    .trim();

  if (!statement) {
    console.error('Error: Please provide a text statement to investigate.\n');
    console.error('Example: pnpm investigate "The Eiffel Tower was moved to Tokyo in 1985"');
    console.error('Run "pnpm investigate --help" for more options.');
    process.exit(1);
  }

  const hasGeminiKey = Boolean(process.env['GEMINI_API_KEY']);
  const useMock = isMock || !hasGeminiKey;

  if (!isJson && !isMock && !hasGeminiKey) {
    console.log('\n[NOTICE] GEMINI_API_KEY is not configured in the environment.');
    console.log('[NOTICE] Running in deterministic demonstration mode (--mock).\n');
  }

  let dbClient: PgDatabaseClient | undefined;
  let pool: Pool | undefined;
  const dbConfig = parseDatabaseConfig(process.env as Record<string, string | undefined>);

  if (dbConfig) {
    try {
      pool = new Pool({ connectionString: dbConfig.url, max: 2 });
      dbClient = new PgDatabaseClient(pool);
      // Run pending migrations
      const runner = new MigrationRunner(dbClient);
      await runner.runMigrations();
    } catch {
      if (!isJson) {
        console.warn(
          '[NOTICE] Could not connect to PostgreSQL database. Running in transient nonpersistent mode.',
        );
      }
      dbClient = undefined;
    }
  }

  const budgetConfig = loadValidatedBudgetConfig(process.env);
  const pipelineOptions: InvestigationPipelineOptions = {
    dbClient,
    maxTotalBudget: useMock ? undefined : budgetConfig.maxTotalBudget,
    protectedComparisonBudget: useMock ? undefined : budgetConfig.protectedComparisonBudget,
    reservedForFraming: budgetConfig.reservedForFraming,
    maxRequestsPerWindow: useMock ? undefined : budgetConfig.maxRequestsPerWindow,
    rollingWindowMs: budgetConfig.rollingWindowMs,
    investigationTimeoutMs: budgetConfig.investigationTimeoutMs,
    framingReserveMs: useMock ? undefined : budgetConfig.framingReserveMs,
    ...(useMock
      ? {}
      : { maxRetries: budgetConfig.maxRetries, requestPacingMs: budgetConfig.minIntervalMs }),
  };

  if (useMock) {
    const mockUrl = 'https://en.wikipedia.org/wiki/Eiffel_Tower';
    const mockBody = `Historical Records: The Eiffel Tower has remained permanently in Paris, France since 1889. It was never moved to Tokyo or any other city.`;

    pipelineOptions.llmProvider = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('extract atomic, verifiable factual claims')) {
          return {
            claims: [{ claimText: statement, quoteInInput: statement }],
          };
        }
        if (prompt.includes('targeted, neutral web search queries')) {
          const claimIdMatches = Array.from(prompt.matchAll(/ID:\s*([a-f0-9-]+)/gi)).map(
            (m) => m[1]!,
          );
          return {
            queries: ['Eiffel Tower location history Paris'],
            claims: claimIdMatches.map((id) => ({
              claimId: id,
              queries: ['Eiffel Tower location history Paris'],
            })),
          };
        }
        if (prompt.includes('forensic evidence comparison agent')) {
          const isTokyoMove =
            statement.toLowerCase().includes('tokyo') || statement.toLowerCase().includes('1985');
          if (isTokyoMove) {
            return {
              proposedQuote: 'It was never moved to Tokyo or any other city.',
              stance: 'CONTRADICTS',
              relevance: 'DIRECTLY_RELEVANT',
              quoteSubstantiatesStance: true,
              divergenceNotes:
                'Archival records state the Eiffel Tower has never been moved to Tokyo.',
            };
          }
          return {
            proposedQuote: 'The Eiffel Tower has remained permanently in Paris, France since 1889.',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            quoteSubstantiatesStance: true,
            divergenceNotes: 'Confirmed permanent location in Paris, France.',
          };
        }
        return {};
      },
    });

    pipelineOptions.searchProvider = new MockSearchProvider({
      defaultResults: [
        {
          title: 'Historical Records of Architectural Landmarks',
          url: mockUrl,
          snippet: 'Official history of the Eiffel Tower in Paris, France.',
        },
      ],
    });

    pipelineOptions.fetchProvider = new MockContentFetchProvider({
      urlMap: {
        [mockUrl]: { body: mockBody, status: 200 },
      },
    });
  } else {
    pipelineOptions.llmProvider = new GeminiLLMProvider();
    pipelineOptions.searchProvider = createSearchProvider();
    pipelineOptions.fetchProvider = new SafeContentFetchProvider();
  }

  const pipeline = new InvestigationPipeline(pipelineOptions);

  // The CLI uses the same deadline envelope as the web service: a hard service deadline that
  // cancels in-flight work, with the pipeline's soft deadline and framing reserve inside it.
  const envelope = resolveDeadlineEnvelope(budgetConfig);
  const abortController = new AbortController();
  const deadlineTimer = setTimeout(() => {
    const deadlineErr = new Error(
      `Investigation exceeded the service deadline of ${envelope.serviceDeadlineMs}ms.`,
    );
    deadlineErr.name = 'InvestigationDeadlineExceededError';
    abortController.abort(deadlineErr);
  }, envelope.serviceDeadlineMs);
  const onInterrupt = () => abortController.abort(new Error('Investigation cancelled by user.'));
  process.once('SIGINT', onInterrupt);

  try {
    const result = await pipeline.runInvestigation(statement, {
      signal: abortController.signal,
      deadlineMs: envelope.serviceDeadlineMs,
    });

    if (isJson) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log('='.repeat(78));
      console.log(' GHOSTWRITER v2 — INVESTIGATION REPORT');
      console.log('='.repeat(78));
      console.log(`Investigation ID: ${result.investigationId}`);
      console.log(`Generated At:     ${result.report.generatedAt}`);
      console.log(
        `Persistence:      ${result.persisted ? '[PERSISTED TO POSTGRESQL]' : '[TRANSIENT NON-PERSISTED MODE]'}`,
      );
      console.log(`Statement:        "${result.statement}"`);
      console.log('-'.repeat(78));

      console.log('\n[EXTRACTED CLAIMS & VERDICTS]');
      for (const claim of result.report.claims) {
        console.log(` • Claim: "${claim.claimText}"`);
        console.log(`   Factual Status: [${claim.factualStatus}]`);
        console.log(`   Framing Status: [${claim.framingStatus}]`);
      }

      console.log(`\n[DISCOVERED SOURCES & EVIDENCE (${result.report.sources.length})]`);
      for (const src of result.report.sources) {
        console.log(` • [${src.trustTier}] ${src.title}`);
        console.log(`   URL:      ${src.url}`);
        console.log(`   SHA-256:  ${src.snapshotHashSha256}`);
      }

      console.log(`\n[DETERMINISTICALLY VERIFIED CITATIONS (${result.report.citations.length})]`);
      if (result.report.citations.length === 0) {
        console.log(' • (No citations could be certified against retrieved snapshots)');
      } else {
        for (const citation of result.report.citations) {
          const span = result.report.evidenceSpans.find((s) => s.id === citation.evidenceSpanId);
          console.log(` • Citation [${citation.verificationStatus}]:`);
          if (span) {
            console.log(`   Exact Quoted Text: "${span.exactText}"`);
            console.log(`   Offsets (UTF-16):  [${span.startOffset}, ${span.endOffset}]`);
            console.log(`   Span Hash:         ${span.spanHashSha256}`);
          }
        }
      }

      if (result.report.uncertaintyNotes) {
        console.log(`\n[UNCERTAINTY & LIMITATIONS]`);
        console.log(` ${result.report.uncertaintyNotes}`);
      }

      const notices = result.technicalNotices ?? [];
      if (notices.length > 0) {
        console.log(`\n[TECHNICAL NOTICES]`);
        for (const notice of notices) {
          console.log(` (${notice.code}) ${notice.message}`);
        }
      }

      console.log('\n[EXECUTIVE SUMMARY]');
      console.log(` ${result.report.executiveSummary}`);

      if (isDiagnostics && result.diagnostics && result.diagnostics.length > 0) {
        console.log('\n[SAFE COMPARISON DIAGNOSTICS]');
        for (const diag of result.diagnostics) {
          console.log(` • Source URL:     ${diag.sourceUrl}`);
          console.log(`   Snapshot Length: ${diag.snapshotLength} chars`);
          console.log(`   Match Result:    ${diag.matchResult}`);
          console.log(`   Proposed Quote:  ${diag.proposedQuoteBounded ?? '(none)'}`);
          if (diag.matchedOffsetRange) {
            console.log(
              `   Offsets:         [${diag.matchedOffsetRange[0]}, ${diag.matchedOffsetRange[1]}]`,
            );
          }
        }
      }

      if (isDiagnostics && result.providerTelemetry) {
        console.log('\n[PROVIDER BUDGET & TELEMETRY]');
        console.log(` • Attempted Requests: ${result.providerTelemetry.attemptedRequests}`);
        console.log(` • Completed Requests: ${result.providerTelemetry.completedRequests}`);
        console.log(` • Failed Requests:    ${result.providerTelemetry.failedRequests}`);
        console.log(` • Retried Requests:   ${result.providerTelemetry.retriedRequests}`);
        console.log(` • Rate Limit (429):   ${result.providerTelemetry.rateLimitHits}`);
        console.log(` • Total Wait Time:    ${result.providerTelemetry.totalWaitTimeMs}ms`);
        console.log(` • Peak Concurrency:   ${result.providerTelemetry.peakConcurrency}`);
      }
      console.log('='.repeat(78));
    }
  } catch (err: unknown) {
    console.error('\nInvestigation failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  } finally {
    clearTimeout(deadlineTimer);
    process.off('SIGINT', onInterrupt);
    if (pool) {
      await pool.end();
    }
  }
}

main().catch((err) => {
  console.error('Fatal CLI error:', err);
  process.exit(1);
});
