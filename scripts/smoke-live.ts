#!/usr/bin/env node
import { InvestigationPipeline } from '@ghostwriter/pipeline';
import {
  createSearchProvider,
  GeminiLLMProvider,
  SafeContentFetchProvider,
} from '@ghostwriter/providers';

async function main() {
  console.log('='.repeat(70));
  console.log('Ghostwriter v2 — Opt-in Live Provider Smoke Test');
  console.log('='.repeat(70));

  const geminiKey = process.env['GEMINI_API_KEY'];
  const searchKey =
    process.env['BRAVE_SEARCH_API_KEY'] ||
    process.env['TAVILY_API_KEY'] ||
    process.env['SERPER_API_KEY'];

  const missingKeys: string[] = [];
  if (!geminiKey) missingKeys.push('GEMINI_API_KEY');
  if (!searchKey) {
    missingKeys.push(
      'Search provider key (one of: BRAVE_SEARCH_API_KEY, TAVILY_API_KEY, or SERPER_API_KEY)',
    );
  }

  if (missingKeys.length > 0) {
    console.log('\n[LIVE SMOKE TEST SKIPPED] Missing required credentials:');
    for (const key of missingKeys) {
      console.log(`  - ${key}`);
    }
    console.log(
      '\nTo run live smoke tests against real external providers, configure the required',
    );
    console.log('environment variables and re-run. No paid or external calls were attempted.');
    console.log('Live test will not substitute mock data.\n');
    process.exit(0);
  }

  console.log('\nCredentials detected:');
  console.log('  - GEMINI_API_KEY: Configured');
  console.log('  - Search Provider Key: Configured');
  console.log('\nExecuting end-to-end live investigation against public web...');

  const statement = 'The Eiffel Tower is located in Paris, France.';
  console.log(`\nInvestigating Statement: "${statement}"`);

  const pipeline = new InvestigationPipeline({
    llmProvider: new GeminiLLMProvider({ apiKey: geminiKey }),
    searchProvider: createSearchProvider(),
    fetchProvider: new SafeContentFetchProvider({ maxBytes: 512 * 1024 }),
  });

  try {
    const result = await pipeline.runInvestigation(statement);

    console.log('\n--- Investigation Completed ---');
    console.log(`Status: ${result.pipelineRun.isCompleted ? 'COMPLETED' : 'INCOMPLETE'}`);
    console.log(`Claims Extracted: ${result.report.claims.length}`);
    console.log(`Sources Retrieved: ${result.report.sources.length}`);
    console.log(`Verified Citations: ${result.report.citations.length}`);
    console.log(`Executive Summary: ${result.report.executiveSummary}`);

    for (const claim of result.report.claims) {
      console.log(`\nClaim: "${claim.claimText}"`);
      console.log(`  Factual Status: ${claim.factualStatus}`);
      console.log(`  Framing Status: ${claim.framingStatus}`);
      if (claim.contextNotes) console.log(`  Context Notes: ${claim.contextNotes}`);
    }

    for (const citation of result.report.citations) {
      console.log(`\nVerified Citation:`);
      console.log(`  Source ID: ${citation.sourceId}`);
      console.log(`  Span ID: ${citation.evidenceSpanId}`);
      console.log(`  Status: ${citation.verificationStatus}`);
    }

    if (result.report.uncertaintyNotes) {
      console.log(`\nUncertainty Notes:\n  ${result.report.uncertaintyNotes}`);
    }

    // Verify deterministic guarantees
    for (const citation of result.report.citations) {
      const span = result.report.evidenceSpans.find((s) => s.id === citation.evidenceSpanId);
      const source = result.report.sources.find((s) => s.id === citation.sourceId);
      if (!span || !source) {
        throw new Error('Integrity error: Citation refers to nonexistent span or source');
      }
      if (!source.snapshotHashSha256) {
        throw new Error('Integrity error: Source lacks snapshot SHA-256 hash');
      }
    }

    console.log(
      '\n[LIVE SMOKE TEST PASSED] All deterministic and provenance constraints verified.',
    );
    process.exit(0);
  } catch (err: unknown) {
    console.error('\n[LIVE SMOKE TEST FAILED]:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

main();
