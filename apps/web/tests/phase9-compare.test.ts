import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CompareReportSchema,
  validateTraceGraph,
  type CompareReport,
  type CompareVerification,
  type TraceGraph,
} from '@ghostwriter/core';
import {
  confirmDocument,
  EXTRACTOR_VERSIONS,
  finalizeDocument,
  type NormalizedDocument,
} from '@ghostwriter/ingestion';
import { InvestigationPipeline } from '@ghostwriter/pipeline';
import {
  GeminiProviderError,
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { PgWorkspaceRepository } from '@ghostwriter/db';
import { computeSha256 } from '@ghostwriter/verification';
import { setSessionResolverForTesting, type AuthenticatedPrincipal } from '../src/lib/auth/session';
import { MAX_INPUT_TEXT_LENGTH } from '../src/lib/api-types';
import { setDatabaseClientForTesting } from '../src/lib/db-client';
import { compareDigest, compareReservation } from '../src/lib/compare-service';
import { signUrlPreview } from '../src/lib/ingestion-service';
import { resetConcurrencyForTesting } from '../src/lib/investigation-service';
import { JobRunner, type JobRunnerConfig } from '../src/lib/jobs/job-runner';
import {
  cancelComparison,
  createComparisonVerification,
  createShare,
  deleteComparison,
  executeWorkspaceAttempt,
  getComparison,
  getInvestigationAnalysis,
  getInvestigationReport,
  getSubmittedDocument,
  listComparisons,
  listInvestigations,
  retryComparison,
  setBackgroundSchedulerForTesting,
  setJobRunnerForTesting,
  submitComparison,
  type ServiceResponse,
} from '../src/lib/jobs/workspace-service';
import {
  applyEnv,
  AUTH_TEST_ENV,
  createFixturePipeline,
  createWorkspaceDb,
  type WorkspaceDb,
} from './helpers/phase6-fixtures';

const ORIGIN = 'http://localhost:3000';
const NOW = Date.now();
const principal = (userId: string): AuthenticatedPrincipal => ({
  userId,
  sessionId: `sess-${userId}`,
  sessionCreatedAt: new Date(NOW - 60_000).toISOString(),
  sessionExpiresAt: new Date(NOW + 86_400_000).toISOString(),
  email: `${userId}@example.test`,
  name: userId,
  isAllowed: true,
});
const SESSIONS: Record<string, AuthenticatedPrincipal> = {
  'valid-alice': principal('alice'),
  'valid-bob': principal('bob'),
};
const resolver = async (headers: Headers) => {
  const m = (headers.get('cookie') ?? '').match(/deypth\.session_token=([^;]+)/);
  return m ? (SESSIONS[m[1]!] ?? null) : null;
};
function headersFor(session: string | null, extra: Record<string, string> = {}): Headers {
  const h = new Headers({ origin: ORIGIN, 'content-type': 'application/json', ...extra });
  if (session) h.set('cookie', `deypth.session_token=${session}`);
  return h;
}
const body = <T>(res: ServiceResponse) => res.body as T;

// Distinctive text that must never appear in logs.
const SECRET_PHRASE = 'Zephyrine Harbour';
const DOC_A_TEXT = `Unemployment in ${SECRET_PHRASE} fell from 10% to 8% in 2024.\n\nThe Lindqvist Bridge is made of steel.`;
const DOC_B_TEXT = `Unemployment in ${SECRET_PHRASE} decreased by 20% in 2024.\n\nThe Lindqvist Bridge is not made of steel.`;

function extraction(prompt: string) {
  const m = /<<UNTRUSTED:INPUT_TEXT:[^>]+>>\n?([\s\S]*?)\n?<<END_UNTRUSTED:INPUT_TEXT/.exec(prompt);
  const text = m?.[1] ?? '';
  const sentences = text
    .split(/(?<=[.!?])\s+|\n\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3);
  return { claims: sentences.map((s) => ({ claimText: s, quoteInInput: s })) };
}

let comparePrompts: string[] = [];
let failExtractionFor: string | null = null;
function comparePipeline() {
  return new InvestigationPipeline({
    llmProvider: new MockLLMProvider({
      structuredHandler: async (prompt: string) => {
        comparePrompts.push(prompt);
        if (failExtractionFor && prompt.includes(failExtractionFor)) {
          throw new GeminiProviderError('503 Service Unavailable', 503, true);
        }
        return extraction(prompt);
      },
    }),
    searchProvider: new MockSearchProvider({
      searchHandler: async () => {
        throw new Error('Compare must not search.');
      },
    }),
    fetchProvider: new MockContentFetchProvider(),
  });
}

const clientProvenance = (method: 'PDF_TEXT_LAYER' | 'OCR_TESSERACT', mimeType: string) => ({
  extraction: {
    location: 'CLIENT' as const,
    method,
    extractorVersion: EXTRACTOR_VERSIONS[method],
    extractedAt: new Date().toISOString(),
  },
  artifact: {
    sha256: 'a'.repeat(64),
    byteLength: 1234,
    mimeType,
    verification: 'CLIENT_REPORTED' as const,
  },
  metadataVerification: 'CLIENT_REPORTED' as const,
  history: [],
});

async function pdfDoc(paragraphs: string[]): Promise<NormalizedDocument> {
  return confirmDocument(
    await finalizeDocument({
      documentId: crypto.randomUUID(),
      kind: 'PDF',
      metadata: { filename: 'report.pdf', title: 'Quarterly report' },
      drafts: paragraphs.map((text, i) => ({
        kind: i === 0 ? 'HEADING' : 'PARAGRAPH',
        method: 'PDF_TEXT_LAYER',
        page: 1,
        text,
        bbox: { x0: 0.1, y0: 0.1 + i * 0.1, x1: 0.9, y1: 0.15 + i * 0.1 },
      })),
      pages: [
        {
          page: 1,
          hasTextLayer: true,
          method: 'PDF_TEXT_LAYER',
          processed: true,
          charCount: 10,
          blockCount: paragraphs.length,
        },
      ],
      warnings: [],
      coverage: { totalPages: 1, processedPages: 1, ocrPages: 0, truncated: false },
      provenance: clientProvenance('PDF_TEXT_LAYER', 'application/pdf'),
      confirmationRequired: true,
    }),
  );
}

async function imageDoc(text: string, lowWord: string): Promise<NormalizedDocument> {
  const start = text.indexOf(lowWord);
  return confirmDocument(
    await finalizeDocument({
      documentId: crypto.randomUUID(),
      kind: 'IMAGE',
      metadata: { filename: 'screenshot.png' },
      drafts: [
        {
          kind: 'PARAGRAPH',
          method: 'OCR_TESSERACT',
          page: 1,
          text,
          ocr: {
            meanConfidence: 0.7,
            lowConfidenceWords: [
              { text: lowWord, confidence: 0.4, start, end: start + lowWord.length },
            ],
          },
        },
      ],
      pages: [
        {
          page: 1,
          hasTextLayer: false,
          method: 'OCR_TESSERACT',
          processed: true,
          charCount: text.length,
          blockCount: 1,
          ocrMeanConfidence: 0.7,
        },
      ],
      warnings: [],
      coverage: { totalPages: 1, processedPages: 1, ocrPages: 1, truncated: false },
      provenance: clientProvenance('OCR_TESSERACT', 'image/png'),
      confirmationRequired: true,
    }),
  );
}

async function urlDoc(
  text: string,
): Promise<{ document: NormalizedDocument; attestation: string }> {
  const at = new Date().toISOString();
  const document = await finalizeDocument({
    documentId: crypto.randomUUID(),
    kind: 'URL',
    metadata: { title: 'Wire story', siteName: 'Example Wire' },
    drafts: text
      .split('\n\n')
      .map((t) => ({ kind: 'PARAGRAPH' as const, method: 'URL_READABILITY' as const, text: t })),
    warnings: [],
    coverage: { truncated: false },
    provenance: {
      extraction: {
        location: 'SERVER',
        method: 'URL_READABILITY',
        extractorVersion: EXTRACTOR_VERSIONS.URL_READABILITY,
        extractedAt: at,
      },
      source: {
        requestedUrl: 'https://wire.example.org/a',
        finalUrl: 'https://wire.example.org/a',
        redirectCount: 0,
        contentType: 'text/html',
        retrievedAt: at,
      },
      metadataVerification: 'SERVER_VERIFIED',
      history: [],
    },
    confirmationRequired: true,
  });
  return { document: confirmDocument(document), attestation: signUrlPreview('alice', document) };
}

const all = (d: NormalizedDocument) => ({ blockIds: d.blocks.map((b) => b.id) });

describe('Phase 9: Narrative Compare in the workspace', () => {
  let db: WorkspaceDb;
  let restoreEnv: () => void;
  let pending: Promise<void>[];
  const config: JobRunnerConfig = {
    leaseMs: 2_000,
    heartbeatMs: 20,
    maxRunning: 1,
    globalDailyAttemptLimit: 100,
    reservedModelRequests: 14,
    reservedCompareModelRequests: compareReservation(),
    attemptDeadlineMs: 60_000,
    retention: {
      unsavedRetentionDays: 7,
      legacyRetentionDays: 7,
      ledgerRetentionDays: 35,
      shareRetentionDays: 30,
    },
    purgeIntervalMs: 60 * 60_000,
  };
  const drained = async () => {
    while (pending.length > 0) await Promise.all(pending.splice(0));
  };
  const submit = (
    documents: unknown[],
    key = 'cmp-key-0001',
    session = 'valid-alice',
    extra: Record<string, string> = {},
  ) =>
    submitComparison({
      method: 'POST',
      headers: headersFor(session, { 'idempotency-key': key, ...extra }),
      rawBody: JSON.stringify({ documents }),
    });
  const textDocs = () => [
    { label: 'Daily Ledger', ingestion: { kind: 'TEXT', text: DOC_A_TEXT } },
    { label: 'Evening Post', ingestion: { kind: 'TEXT', text: DOC_B_TEXT } },
  ];
  const runComparison = async (documents: unknown[] = textDocs(), key = 'cmp-key-0001') => {
    const res = await submit(documents, key);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const id = body<{ comparisonId: string }>(res).comparisonId;
    await drained();
    const got = await getComparison({ headers: headersFor('valid-alice'), id });
    expect(got.status).toBe(200);
    return {
      id,
      got: body<{
        report: CompareReport;
        trace: TraceGraph;
        verifications: CompareVerification[];
        status: { state: string };
        documents: Array<{ scopeText: string }>;
        policy: { reservedModelRequests: number; searchRequests: number };
      }>(got),
    };
  };

  beforeEach(async () => {
    resetConcurrencyForTesting();
    restoreEnv = applyEnv(AUTH_TEST_ENV);
    db = await createWorkspaceDb();
    setDatabaseClientForTesting(db.client);
    setSessionResolverForTesting(resolver);
    pending = [];
    comparePrompts = [];
    failExtractionFor = null;
    setBackgroundSchedulerForTesting((task) => {
      pending.push(task());
    });
    setJobRunnerForTesting(
      new JobRunner({
        client: db.client,
        config,
        acquireSlot: () => true,
        releaseSlot: () => undefined,
        executeAttempt: (job, ctx) =>
          executeWorkspaceAttempt(db.client, job, ctx, {
            pipeline:
              job.jobKind === 'COMPARE' ? comparePipeline() : createFixturePipeline('complete'),
          }),
        workerId: 'phase9-test-worker',
      }),
    );
  });

  afterEach(async () => {
    await drained();
    setJobRunnerForTesting(undefined);
    setBackgroundSchedulerForTesting(null);
    setSessionResolverForTesting(null);
    setDatabaseClientForTesting(null);
    await db.cleanup();
    restoreEnv();
    vi.restoreAllMocks();
  });

  it('runs a durable comparison, stores a verified report and accounts quota without search', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a) => void logs.push(a.join(' ')));
    vi.spyOn(console, 'error').mockImplementation((...a) => void logs.push(a.join(' ')));
    const { id, got } = await runComparison();
    expect(got.status.state).toBe('COMPLETED');
    const r = got.report;
    expect(CompareReportSchema.safeParse(r).success).toBe(true);
    expect(r.documents.map((d) => d.label)).toEqual(['Daily Ledger', 'Evening Post']);
    const types = r.relationships.map((x) => x.type).sort();
    expect(types).toContain('COMPATIBLE');
    expect(types).toContain('DIRECT_CONTRADICTION');
    expect(r.coverage.capabilities.semanticAdjudication).toBe('QUALIFICATION_BLOCKED');
    // One extraction prompt per document, never concatenated; no adjudication prompt.
    expect(comparePrompts).toHaveLength(2);
    expect(comparePrompts.some((p) => p.includes('two different documents'))).toBe(false);
    expect(got.policy.searchRequests).toBe(0);
    expect(validateTraceGraph(got.trace).ok).toBe(true);
    expect(got.trace.nodes.filter((n) => n.type === 'DOCUMENT')).toHaveLength(2);
    // Ledger: the Compare reservation, settled with the observed physical attempts.
    const ledger = await db.client.query<{
      reserved_model_requests: number;
      accounted_model_requests: number;
      outcome: string;
      observed_search_requests: number;
    }>(
      'SELECT reserved_model_requests, accounted_model_requests, outcome, observed_search_requests FROM provider_dispatch_ledger WHERE investigation_id = $1;',
      [id],
    );
    expect(ledger.rows).toHaveLength(1);
    expect(Number(ledger.rows[0]!.reserved_model_requests)).toBe(compareReservation());
    expect(ledger.rows[0]!.outcome).toBe('SETTLED');
    expect(Number(ledger.rows[0]!.accounted_model_requests)).toBe(2);
    expect(Number(ledger.rows[0]!.observed_search_requests)).toBe(0);
    // Logs carry ids, codes and counts only.
    const dump = logs.join('\n');
    expect(dump).not.toContain(SECRET_PHRASE);
    expect(dump).not.toContain('Lindqvist');
    // Listed as a comparison, not as an investigation.
    const list = body<{ items: Array<{ comparisonId: string; labels: string[] }> }>(
      await listComparisons({ headers: headersFor('valid-alice') }),
    );
    expect(list.items.map((i) => i.comparisonId)).toEqual([id]);
    expect(list.items[0]!.labels).toEqual(['Daily Ledger', 'Evening Post']);
    const inv = body<{ items: unknown[] }>(
      await listInvestigations({ headers: headersFor('valid-alice') }),
    );
    expect(inv.items).toHaveLength(0);
  });

  it('accepts mixed formats and keeps provenance, regions and OCR uncertainty', async () => {
    const pdf = await pdfDoc([
      'Unemployment fell to 8%',
      `Unemployment in ${SECRET_PHRASE} fell from 10% to 8% in 2024.`,
    ]);
    const img = await imageDoc('The Lindqvist Bridge is not made of steel.', 'steel');
    const url = await urlDoc(
      `Unemployment in ${SECRET_PHRASE} decreased by 20% in 2024.\n\nThe Lindqvist Bridge is made of steel.`,
    );
    const { got } = await runComparison([
      { label: 'Board PDF', ingestion: { kind: 'PDF', document: pdf, selection: all(pdf) } },
      { label: 'Screenshot', ingestion: { kind: 'IMAGE', document: img, selection: all(img) } },
      {
        label: 'Wire',
        ingestion: {
          kind: 'URL',
          document: url.document,
          attestation: url.attestation,
          selection: all(url.document),
        },
      },
    ]);
    const r = got.report;
    const byLabel = Object.fromEntries(r.documents.map((d) => [d.label, d]));
    expect(byLabel['Board PDF']!.provenance.artifactVerification).toBe('CLIENT_REPORTED');
    expect(byLabel['Board PDF']!.provenance.extractionLocation).toBe('CLIENT');
    expect(byLabel['Wire']!.provenance.serverAttested).toBe(true);
    expect(byLabel['Wire']!.metadata.finalUrl).toBe('https://wire.example.org/a');
    expect(byLabel['Screenshot']!.lowConfidenceOcrBlocks).toBe(1);
    // The OCR claim is low-confidence: none of its relationships is definitive.
    const ocrClaim = r.claims.find((c) => c.documentId === byLabel['Screenshot']!.documentId)!;
    expect(ocrClaim.lowConfidenceOcr).toBe(true);
    for (const x of r.relationships.filter((y) => y.claimIds.includes(ocrClaim.id))) {
      expect([
        'UNRESOLVED',
        'SCOPE_DIFFERENCE',
        'TEMPORAL_DIFFERENCE',
        'DIFFERENT_MODALITY',
        'DIFFERENT_ATTRIBUTION',
      ]).toContain(x.type);
    }
    // PDF claims map to page and block regions, and the heading is identified.
    const pdfClaims = r.claims.filter((c) => c.documentId === byLabel['Board PDF']!.documentId);
    expect(pdfClaims.every((c) => c.regions.every((g) => g.page === 1))).toBe(true);
    expect(pdfClaims.some((c) => c.regions.some((g) => g.heading))).toBe(true);
    expect(r.notices.join(' ')).toMatch(/extracted in your browser/);
  });

  it('validates submissions: counts, sizes, provenance claims, attestation and labels', async () => {
    const one = await submit([textDocs()[0]], 'cmp-bad-0001');
    expect(one.status).toBe(422);
    const five = await submit(
      Array.from({ length: 5 }, (_, i) => ({
        label: `D${i}`,
        ingestion: { kind: 'TEXT', text: `Doc ${i}.` },
      })),
      'cmp-bad-0002',
    );
    expect(five.status).toBe(422);
    const big = await submit(
      [textDocs()[0], { label: 'Big', ingestion: { kind: 'TEXT', text: 'x'.repeat(5001) } }],
      'cmp-bad-0003',
    );
    expect(big.status).toBe(413);
    const pdf = await pdfDoc(['Heading', 'Body text.']);
    const forged = {
      ...pdf,
      provenance: {
        ...pdf.provenance,
        artifact: { ...pdf.provenance.artifact!, verification: 'SERVER_VERIFIED' },
      },
    };
    const forgedRes = await submit(
      [
        textDocs()[0],
        { label: 'Forged', ingestion: { kind: 'PDF', document: forged, selection: all(pdf) } },
      ],
      'cmp-bad-0004',
    );
    expect(forgedRes.status).toBe(422);
    expect(body<{ error: string }>(forgedRes).error).toBe('DOCUMENT_REJECTED');
    const url = await urlDoc('Some text.');
    const noAtt = await submit(
      [
        textDocs()[0],
        {
          label: 'URL',
          ingestion: {
            kind: 'URL',
            document: url.document,
            attestation: 'x'.repeat(40),
            selection: all(url.document),
          },
        },
      ],
      'cmp-bad-0005',
    );
    expect(body<{ error: string }>(noAtt).error).toBe('ATTESTATION_INVALID');
    const badLabel = await submit(
      [{ ...textDocs()[0], label: '<script>alert(1)</script>' }, textDocs()[1]],
      'cmp-bad-0006',
    );
    expect(badLabel.status).toBe(422);
    const dup = await submit(
      [
        { label: 'A', ingestion: { kind: 'PDF', document: pdf, selection: all(pdf) } },
        { label: 'B', ingestion: { kind: 'PDF', document: pdf, selection: all(pdf) } },
      ],
      'cmp-bad-0007',
    );
    expect(body<{ error: string }>(dup).error).toBe('DUPLICATE_DOCUMENT');
    const noKey = await submitComparison({
      method: 'POST',
      headers: headersFor('valid-alice'),
      rawBody: JSON.stringify({ documents: textDocs() }),
    });
    expect(noKey.status).toBe(400);
    const malformed = await submitComparison({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': 'cmp-bad-0008' }),
      rawBody: '{',
    });
    expect(malformed.status).toBe(400);
    // Errors never echo submitted text.
    expect(
      JSON.stringify([one, five, big, forgedRes, noAtt, badLabel, dup].map((x) => x.body)),
    ).not.toContain(SECRET_PHRASE);
    // Nothing was queued.
    expect(
      body<{ items: unknown[] }>(await listComparisons({ headers: headersFor('valid-alice') }))
        .items,
    ).toHaveLength(0);
  });

  it('is idempotent and isolates tenants; existing investigation endpoints do not expose comparisons', async () => {
    const { id } = await runComparison();
    const replay = await submit(textDocs());
    expect(body<{ comparisonId: string; replayed: boolean }>(replay)).toMatchObject({
      comparisonId: id,
      replayed: true,
    });
    const conflict = await submit([
      textDocs()[0],
      { label: 'Other', ingestion: { kind: 'TEXT', text: 'Different.' } },
    ]);
    expect(conflict.status).toBe(409);
    for (const res of [
      await getComparison({ headers: headersFor('valid-bob'), id }),
      await deleteComparison({ method: 'DELETE', headers: headersFor('valid-bob'), id }),
      await cancelComparison({ method: 'POST', headers: headersFor('valid-bob'), id }),
      await createComparisonVerification({
        method: 'POST',
        headers: headersFor('valid-bob', { 'idempotency-key': 'bob-verify-01' }),
        id,
        rawBody: JSON.stringify({ claimIds: ['x'] }),
      }),
    ]) {
      expect(res.status).toBe(404);
    }
    expect((await getComparison({ headers: headersFor(null), id })).status).toBe(401);
    const evil = await submit(textDocs(), 'cmp-evil-001', 'valid-alice', {
      origin: 'https://evil.example',
    });
    expect(evil.status).toBe(403);
    // Investigation endpoints refuse a comparison id.
    expect(
      (await getInvestigationAnalysis({ headers: headersFor('valid-alice'), id })).status,
    ).toBe(404);
    expect((await getSubmittedDocument({ headers: headersFor('valid-alice'), id })).status).toBe(
      404,
    );
    expect(
      (await getInvestigationReport({ headers: headersFor('valid-alice'), id })).status,
    ).not.toBe(200);
    const share = await createShare({
      method: 'POST',
      headers: headersFor('valid-alice'),
      id,
      rawBody: '{}',
    });
    expect(share.status).toBe(404);
  });

  it('external verification is user-triggered, linked, follows the comparison and is deleted with it', async () => {
    const { id, got } = await runComparison();
    const contradiction = got.report.relationships.find((x) => x.type === 'DIRECT_CONTRADICTION')!;
    expect(got.verifications).toHaveLength(0);
    // Nothing is investigated automatically.
    expect((await db.client.query('SELECT 1 FROM comparison_verifications;')).rows).toHaveLength(0);
    const unknown = await createComparisonVerification({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': 'verify-unk-01' }),
      id,
      rawBody: JSON.stringify({ claimIds: ['00000000-0000-4000-8000-000000000000'] }),
    });
    expect(unknown.status).toBe(422);
    const created = await createComparisonVerification({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': 'verify-key-01' }),
      id,
      rawBody: JSON.stringify({ claimIds: contradiction.claimIds }),
    });
    expect(created.status).toBe(202);
    const verificationId = body<{ verificationId: string }>(created).verificationId;
    const queued = body<{ verifications: CompareVerification[] }>(
      await getComparison({ headers: headersFor('valid-alice'), id }),
    );
    expect(queued.verifications[0]!.status).toBe('VERIFICATION_QUEUED');
    await drained();
    const done = body<{
      verifications: CompareVerification[];
      trace: TraceGraph;
      report: CompareReport;
    }>(await getComparison({ headers: headersFor('valid-alice'), id }));
    expect(done.verifications[0]!.investigationId).toBe(verificationId);
    expect([
      'VERIFIED_ASSESSMENT_AVAILABLE',
      'INSUFFICIENT_EVIDENCE',
      'CONFLICTING_EVIDENCE',
    ]).toContain(done.verifications[0]!.status);
    expect(done.trace.nodes.some((n) => n.type === 'LINKED_INVESTIGATION')).toBe(true);
    expect(done.trace.edges.some((e) => e.type === 'VERIFIES')).toBe(true);
    // The comparison report is unchanged by the verification.
    expect(done.report).toEqual(got.report);
    // The child is a normal investigation (report, Lens, Challenge) visible only to its owner,
    // and is not listed separately.
    expect(
      (await getInvestigationReport({ headers: headersFor('valid-alice'), id: verificationId }))
        .status,
    ).toBe(200);
    expect(
      (await getInvestigationReport({ headers: headersFor('valid-bob'), id: verificationId }))
        .status,
    ).toBe(404);
    expect(
      body<{ items: unknown[] }>(await listInvestigations({ headers: headersFor('valid-alice') }))
        .items,
    ).toHaveLength(0);
    // Deleting the comparison deletes its documents, result, links and the verification.
    expect(
      (await deleteComparison({ method: 'DELETE', headers: headersFor('valid-alice'), id })).status,
    ).toBe(200);
    for (const table of [
      'comparison_documents',
      'comparison_results',
      'comparison_verifications',
    ]) {
      expect((await db.client.query(`SELECT 1 FROM ${table};`)).rows, table).toHaveLength(0);
    }
    const left = await db.client.query('SELECT id FROM investigations WHERE id = $1 OR id = $2;', [
      id,
      verificationId,
    ]);
    expect(left.rows).toHaveLength(0);
  });

  it('refuses, never truncates, a verification whose original wording exceeds the investigation limit', async () => {
    const long = (subject: string) =>
      `The ${subject} committee reported that ${'the regional transport budget was reviewed again '.repeat(38).trim()}.`;
    const docs = ['Halvard', 'Orsund', 'Vesterby'].map((s, i) => ({
      label: `Bulletin ${i + 1}`,
      ingestion: { kind: 'TEXT', text: long(s) },
    }));
    const { id, got } = await runComparison(docs, 'cmp-long-0001');
    const located = got.report.claims.filter((c) => c.span);
    expect(located).toHaveLength(3);
    const total = located.reduce((s, c) => s + c.span!.quote.length, 0) + 2 * 2;
    expect(total).toBeGreaterThan(MAX_INPUT_TEXT_LENGTH);
    const res = await createComparisonVerification({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': 'verify-long-01' }),
      id,
      rawBody: JSON.stringify({ claimIds: located.map((c) => c.id) }),
    });
    expect(res.status).toBe(413);
    expect(body<{ error: string }>(res).error).toBe('VERIFICATION_TOO_LARGE');
    expect(JSON.stringify(res.body)).not.toContain('regional transport');
    expect((await db.client.query('SELECT 1 FROM comparison_verifications;')).rows).toHaveLength(0);
    // Fewer claims fit and are accepted with their full wording.
    const ok = await createComparisonVerification({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': 'verify-long-02' }),
      id,
      rawBody: JSON.stringify({ claimIds: located.slice(0, 2).map((c) => c.id) }),
    });
    expect(ok.status).toBe(202);
    const childId = body<{ verificationId: string }>(ok).verificationId;
    const stored = await db.client.query<{ input_text: string }>(
      'SELECT input_text FROM investigation_jobs WHERE investigation_id = $1;',
      [childId],
    );
    expect(stored.rows[0]!.input_text).toBe(
      located
        .slice(0, 2)
        .map((c) => c.span!.quote)
        .join('\n\n'),
    );
  });

  it('retention purges an unsaved comparison with its verification; account deletion removes everything', async () => {
    const { id, got } = await runComparison();
    const claim = got.report.claims.find((c) => c.span)!;
    await createComparisonVerification({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': 'verify-ret-01' }),
      id,
      rawBody: JSON.stringify({ claimIds: [claim.id] }),
    });
    await drained();
    const repo = new PgWorkspaceRepository(db.client);
    const future = new Date(Date.now() + 30 * 86_400_000);
    const purged = await repo.purgeExpired(future, config.retention);
    expect(purged.unsavedInvestigations).toBe(1);
    expect((await db.client.query('SELECT id FROM investigations;')).rows).toHaveLength(0);
    await runComparison(textDocs(), 'cmp-key-0002');
    await repo.deleteAccount('alice');
    for (const table of ['comparison_documents', 'comparison_results', 'investigations']) {
      expect(
        (await db.client.query(`SELECT 1 FROM ${table} WHERE owner_id = $1;`, ['alice'])).rows,
        table,
      ).toHaveLength(0);
    }
  });

  it('rejects a stored report whose digest is valid but whose span or document no longer verifies', async () => {
    const { id, got } = await runComparison();
    const store = async (doc: CompareReport) =>
      db.client.query(
        'UPDATE comparison_results SET result_document = $1, result_digest = $2 WHERE comparison_id = $3;',
        [JSON.stringify(doc), compareDigest(doc), id],
      );
    const forged = structuredClone(got.report);
    forged.relationships[0]!.spans[0]!.quote = 'Fabricated wording that is not in the document.';
    forged.relationships[0]!.spans[0]!.quoteSha256 = computeSha256(
      'Fabricated wording that is not in the document.',
    );
    await store(forged);
    const res = await getComparison({ headers: headersFor('valid-alice'), id });
    expect(res.status).toBe(500);
    expect(body<{ error: string }>(res).error).toBe('COMPARISON_INTEGRITY_FAILED');
    expect(JSON.stringify(res.body)).not.toContain('Fabricated');
    await store(got.report);
    expect((await getComparison({ headers: headersFor('valid-alice'), id })).status).toBe(200);
    // Tampering with a stored document breaks its fingerprint.
    await db.client.query(
      `UPDATE comparison_documents SET scope_sha256 = $1 WHERE comparison_id = $2 AND position = 0;`,
      ['b'.repeat(64), id],
    );
    expect((await getComparison({ headers: headersFor('valid-alice'), id })).status).toBe(500);
  });

  it('a failed extraction is a partial comparison; cancellation and retry work; completed cannot be retried', async () => {
    failExtractionFor = 'Evening';
    const docs = [
      { label: 'Daily Ledger', ingestion: { kind: 'TEXT', text: DOC_A_TEXT } },
      {
        label: 'Evening Post',
        ingestion: { kind: 'TEXT', text: `Evening edition. ${DOC_B_TEXT}` },
      },
      {
        label: 'Third',
        ingestion: { kind: 'TEXT', text: 'The Lindqvist Bridge is made of steel.' },
      },
    ];
    const { id, got } = await runComparison(docs);
    expect(got.status.state).toBe('PARTIAL_FAILURE');
    expect(got.report.status).toBe('PARTIAL');
    expect(got.report.documents[1]!.extraction.status).toBe('FAILED');
    expect(got.report.coverage.complete).toBe(false);
    failExtractionFor = null;
    const retried = await retryComparison({
      method: 'POST',
      headers: headersFor('valid-alice', { 'idempotency-key': 'cmp-retry-01' }),
      id,
    });
    expect(retried.status).toBe(202);
    const newId = body<{ comparisonId: string }>(retried).comparisonId;
    expect(newId).not.toBe(id);
    await drained();
    const second = body<{ status: { state: string }; report: CompareReport }>(
      await getComparison({ headers: headersFor('valid-alice'), id: newId }),
    );
    expect(second.status.state).toBe('COMPLETED');
    expect(
      (
        await retryComparison({
          method: 'POST',
          headers: headersFor('valid-alice', { 'idempotency-key': 'cmp-retry-02' }),
          id: newId,
        })
      ).status,
    ).toBe(409);
    // The original record is unchanged.
    expect(
      body<{ report: CompareReport }>(
        await getComparison({ headers: headersFor('valid-alice'), id }),
      ).report.status,
    ).toBe('PARTIAL');
    // Cancel a queued comparison before it runs.
    const queued = await submit(textDocs(), 'cmp-cancel-01');
    const qid = body<{ comparisonId: string }>(queued).comparisonId;
    const cancel = await cancelComparison({
      method: 'POST',
      headers: headersFor('valid-alice'),
      id: qid,
    });
    expect(body<{ state: string }>(cancel).state).toBe('CANCELLED');
    await drained();
    const after = body<{ status: { state: string }; report: unknown }>(
      await getComparison({ headers: headersFor('valid-alice'), id: qid }),
    );
    expect(after.status.state).toBe('CANCELLED');
    expect(after.report).toBeNull();
  });
});
