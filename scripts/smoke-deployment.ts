/**
 * Deypth — Production Deployment Smoke Test Suite
 *
 * Validates production runtime without external AI or search API calls:
 *   1. Health endpoint (/api/health) returns 200 without leaked telemetry
 *   2. Public demonstration gallery report retrieval (/api/investigations/d0000002-...)
 *   3. Private / un-persisted UUID rejection (404 INVESTIGATION_NOT_FOUND)
 *   4. Invalid UUID Format Boundary Guard (400 INVALID_ID)
 *   5. Empty Request Body Validation Rejection (400 VALIDATION_ERROR / INVALID_REQUEST)
 *   6. Payload size limit guard (413 PAYLOAD_TOO_LARGE)
 *   7. Root landing page and static assets (HTTP 200 HTML)
 */

interface SmokeCheckResult {
  check: string;
  passed: boolean;
  details: string;
}

const checks: SmokeCheckResult[] = [];

function record(check: string, passed: boolean, details: string) {
  checks.push({ check, passed, details });
  const icon = passed ? '✓ [PASS]' : '✗ [FAIL]';
  console.log(`  ${icon} ${check}: ${details}`);
}

async function main(): Promise<void> {
  const baseUrl = process.env['SMOKE_BASE_URL'] || 'http://localhost:3005';
  console.log('='.repeat(72));
  console.log(`  Deypth — Production Deployment Smoke Test (${baseUrl})`);
  console.log('='.repeat(72));

  // 1. Health Endpoint Verification
  try {
    const res = await fetch(`${baseUrl}/api/health`);
    const data = await res.json();
    const passed =
      res.status === 200 &&
      data.status === 'healthy' &&
      data.service === 'deypth-web' &&
      (data.database === 'transient' || data.database === 'connected') &&
      data.concurrency === undefined &&
      data.processAllowance === undefined &&
      data.deadlines === undefined;
    record(
      '1. Health Endpoint Telemetry',
      passed,
      `status=${res.status}, db=${data.database}, leakedInternals=${data.concurrency !== undefined}`,
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    record('1. Health Endpoint Telemetry', false, `Connection failed: ${msg}`);
  }

  // 2. Public Demonstration Gallery Retrieval
  const titanicDemoId = 'd0000002-0000-4000-8000-000000000002';
  try {
    const res = await fetch(`${baseUrl}/api/investigations/${titanicDemoId}`);
    const cacheHeader = res.headers.get('cache-control') || '';
    const data = await res.json();
    const hasPublicCache = cacheHeader.includes('public');
    const isOfflineDemo =
      data.isDemoExample === true &&
      (data.demoProvenanceType === 'DIAGNOSTIC_OFFLINE_FIXTURE' ||
        data.demoProvenanceType === 'MANUAL_OFFLINE_FIXTURE') &&
      data.statementFraming?.framingClassification === 'MISLEADING_OMISSION';
    record(
      '2. Public Demo Gallery Report Retrieval',
      res.status === 200 && isOfflineDemo && hasPublicCache,
      `status=${res.status}, provenance=${data.demoProvenanceType}, cache="${cacheHeader}"`,
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    record('2. Public Demo Gallery Report Retrieval', false, `Failed: ${msg}`);
  }

  // 3. Private / Un-persisted UUID Authorization Rejection
  const unpersistedId = '00000000-0000-4000-8000-000000000099';
  try {
    const res = await fetch(`${baseUrl}/api/investigations/${unpersistedId}`);
    const data = await res.json();
    const passed = res.status === 404 && data.error === 'INVESTIGATION_NOT_FOUND';
    record(
      '3. Un-persisted Investigation Rejection',
      passed,
      `status=${res.status}, error=${data.error}`,
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    record('3. Un-persisted Investigation Rejection', false, `Failed: ${msg}`);
  }

  // 4. Invalid UUID Format Rejection
  try {
    const res = await fetch(`${baseUrl}/api/investigations/not-a-valid-uuid`);
    const data = await res.json();
    const passed = res.status === 400 && data.error === 'INVALID_ID';
    record(
      '4. Invalid UUID Format Boundary Guard',
      passed,
      `status=${res.status}, error=${data.error}`,
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    record('4. Invalid UUID Format Boundary Guard', false, `Failed: ${msg}`);
  }

  // 5. Empty Request Body Validation Rejection
  try {
    const res = await fetch(`${baseUrl}/api/investigations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = await res.json();
    const passed =
      res.status === 400 && (data.error === 'VALIDATION_ERROR' || data.error === 'INVALID_REQUEST');
    record(
      '5. Input Validation (Empty Body Rejection)',
      passed,
      `status=${res.status}, error=${data.error}`,
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    record('5. Input Validation (Empty Body Rejection)', false, `Failed: ${msg}`);
  }

  // 6. Payload Size Limit Guard (Payload Too Large)
  try {
    const hugeBody = JSON.stringify({ text: 'x'.repeat(70000) });
    const res = await fetch(`${baseUrl}/api/investigations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: hugeBody,
    });
    const data = await res.json();
    const passed = res.status === 413 && data.error === 'PAYLOAD_TOO_LARGE';
    record(
      '6. Payload Size Limit Guard (413 Too Large)',
      passed,
      `status=${res.status}, error=${data.error}`,
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    record('6. Payload Size Limit Guard (413 Too Large)', false, `Failed: ${msg}`);
  }

  // 7. Landing Page & Static Shell Delivery
  try {
    const res = await fetch(`${baseUrl}/`);
    const html = await res.text();
    const passed =
      res.status === 200 &&
      (html.includes('Deypth') || html.includes('deypth')) &&
      html.includes('<!DOCTYPE html>');
    record(
      '7. Landing Page HTML & Shell Delivery',
      passed,
      `status=${res.status}, bytes=${html.length}`,
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    record('7. Landing Page HTML & Shell Delivery', false, `Failed: ${msg}`);
  }

  console.log('='.repeat(72));
  console.log('  Deployment Smoke Test Summary');
  console.log('='.repeat(72));
  const allPassed = checks.every((c) => c.passed);
  console.log(`Total Checks: ${checks.length}`);
  console.log(`Passed: ${checks.filter((c) => c.passed).length}`);
  console.log(`Failed: ${checks.filter((c) => !c.passed).length}`);
  console.log(`Status: ${allPassed ? 'ALL PASS (RELEASE READY)' : 'FAILED'}`);
  console.log('='.repeat(72));

  if (!allPassed) {
    process.exit(1);
  }
}

main().catch((err: unknown) => {
  console.error('Fatal error in smoke test:', err);
  process.exit(1);
});
