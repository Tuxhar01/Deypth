import { InvestigationPipeline } from '../packages/pipeline/src/index';
import {
  MockLLMProvider,
  MockSearchProvider,
  MockContentFetchProvider,
} from '../packages/providers/src/index';

async function runMemoryProfile() {
  console.log('=== Deypth Offline Resource & Peak Memory Profile ===\n');

  // Baseline startup memory
  if (global.gc) global.gc();
  const startupMem = process.memoryUsage();
  console.log('1. Production Startup Memory:');
  console.log(`   RSS:          ${(startupMem.rss / 1024 / 1024).toFixed(2)} MB`);
  console.log(`   Heap Total:   ${(startupMem.heapTotal / 1024 / 1024).toFixed(2)} MB`);
  console.log(`   Heap Used:    ${(startupMem.heapUsed / 1024 / 1024).toFixed(2)} MB`);
  console.log(`   External:     ${(startupMem.external / 1024 / 1024).toFixed(2)} MB`);
  console.log(`   ArrayBuffers: ${(startupMem.arrayBuffers / 1024 / 1024).toFixed(2)} MB\n`);

  // Setup Mock providers simulating multi-claim investigation with large snapshots
  const mockHtml1 = `<html><body><article><h1>JWST Launch Overview</h1><p>${'A'.repeat(50000)} Webb launched on Dec. 25th 2021. ${'B'.repeat(50000)}</p></article></body></html>`;
  const mockHtml2 = `<html><body><article><h1>Ariane 5 Flight</h1><p>${'C'.repeat(50000)} The James Webb Space Telescope was launched on an Ariane 5 rocket. ${'D'.repeat(50000)}</p></article></body></html>`;
  const mockHtml3 = `<html><body><article><h1>Kourou Spaceport</h1><p>${'E'.repeat(50000)} The telescope launched on an Ariane 5 from Europe's Spaceport in French Guiana. ${'F'.repeat(50000)}</p></article></body></html>`;

  const urlMap: Record<string, { body: string }> = {
    'https://example.com/source1': { body: mockHtml1 },
    'https://example.com/source2': { body: mockHtml2 },
    'https://example.com/source3': { body: mockHtml3 },
  };

  const mockLLM = new MockLLMProvider({
    structuredHandler: (prompt: string) => {
      // 1. Claim extraction
      if (prompt.includes('extract') || prompt.includes('atomic')) {
        return {
          claims: [
            {
              claimText: 'The James Webb Space Telescope launched on December 25, 2021.',
              confidence: 'HIGH',
              subject: 'JWST',
              predicate: 'launch',
            },
            {
              claimText: 'The telescope launched aboard an Ariane 5 rocket.',
              confidence: 'HIGH',
              subject: 'JWST',
              predicate: 'launch vehicle',
            },
            {
              claimText: 'The launch occurred from Kourou, French Guiana.',
              confidence: 'HIGH',
              subject: 'JWST',
              predicate: 'launch site',
            },
          ],
        };
      }
      // 2. Relationship extraction
      if (prompt.includes('relationship')) {
        return { relationships: [] };
      }
      // 3. Batch query generation
      if (prompt.includes('queries') || prompt.includes('batch')) {
        return {
          claims: [
            { claimId: 'c1', queries: ['webb launch date 2021'] },
            { claimId: 'c2', queries: ['webb ariane 5 rocket'] },
            { claimId: 'c3', queries: ['webb kourou french guiana'] },
          ],
        };
      }
      // 4. Comparison
      if (prompt.includes('comparison') || prompt.includes('quote')) {
        return {
          hasCandidateQuote: true,
          exactQuote: 'Webb launched on Dec. 25th 2021.',
          semanticRelationship: 'EXPLICITLY_SUBSTANTIATES',
          explanation: 'Source directly corroborates launch details.',
        };
      }
      // 5. Framing
      return {
        proposedFraming: 'ACCURATELY_FRAMED',
        evidenceOutcome: 'NO_OMISSION_OBSERVED',
        materialImplication: 'Statement accurately describes the mission launch.',
        explanation: 'Factual information is confirmed across primary sources.',
        isVerified: true,
      };
    },
  });

  const mockSearch = new MockSearchProvider({
    searchResults: [
      { title: 'Source 1', url: 'https://example.com/source1', snippet: 'Webb launch' },
      { title: 'Source 2', url: 'https://example.com/source2', snippet: 'Ariane 5' },
      { title: 'Source 3', url: 'https://example.com/source3', snippet: 'French Guiana' },
    ],
  });

  const mockFetch = new MockContentFetchProvider({ urlMap });

  const pipeline = new InvestigationPipeline({
    llmProvider: mockLLM,
    searchProvider: mockSearch,
    fetchProvider: mockFetch,
    budgetConfig: {
      maxTotalBudget: 19,
      protectedComparisonBudget: 8,
      reservedForFraming: 3,
      maxRequestsPerWindow: 12,
      rollingWindowMs: 60000,
      maxConcurrency: 1,
      maxRetries: 2,
      baseDelayMs: 10,
      maxDelayMs: 100,
      minIntervalMs: 10,
      investigationTimeoutMs: 30000,
      serviceDeadlineMs: 35000,
      maxComparisonsPerClaim: 4,
    },
  });

  let peakRss = startupMem.rss;
  let peakHeapUsed = startupMem.heapUsed;
  let sampleCount = 0;

  const sampler = setInterval(() => {
    sampleCount++;
    const mem = process.memoryUsage();
    if (mem.rss > peakRss) peakRss = mem.rss;
    if (mem.heapUsed > peakHeapUsed) peakHeapUsed = mem.heapUsed;
  }, 2);

  console.log(
    '2. Executing Mock Representative Multi-Claim Investigation (3 Claims, 3 Large Snapshots)...',
  );
  const t0 = Date.now();
  const result = await pipeline.runInvestigation(
    'The James Webb Space Telescope launched on December 25, 2021, aboard an Ariane 5 rocket from Kourou, French Guiana.',
  );
  const elapsed = Date.now() - t0;
  clearInterval(sampler);

  console.log(`   Investigation completed in ${elapsed}ms.`);
  console.log(
    `   Claims: ${result.report.claims.length}, Sources: ${result.report.sources.length}`,
  );
  console.log(`   Memory Samples Captured: ${sampleCount}\n`);

  console.log('3. Peak Memory During Execution:');
  console.log(`   Peak RSS:        ${(peakRss / 1024 / 1024).toFixed(2)} MB`);
  console.log(`   Peak Heap Used:  ${(peakHeapUsed / 1024 / 1024).toFixed(2)} MB`);
  console.log(`   Render Free Limit: 512.00 MB`);
  console.log(
    `   Safety Headroom: ${(512 - peakRss / 1024 / 1024).toFixed(2)} MB (${((1 - peakRss / 1024 / 1024 / 512) * 100).toFixed(1)}%)\n`,
  );

  const endMem = process.memoryUsage();
  console.log('4. Post-Execution Memory:');
  console.log(`   RSS:          ${(endMem.rss / 1024 / 1024).toFixed(2)} MB`);
  console.log(`   Heap Used:    ${(endMem.heapUsed / 1024 / 1024).toFixed(2)} MB\n`);
}

runMemoryProfile().catch((err) => {
  console.error('Memory profile failed:', err);
  process.exit(1);
});
