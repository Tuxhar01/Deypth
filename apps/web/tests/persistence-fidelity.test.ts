import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRepositories } from '@ghostwriter/db';
import { InvestigationResponseSchema, type InvestigationResponse } from '../src/lib/api-types';
import { formatInvestigationSummaryText } from '../src/components/InvestigationSummary';
import {
  resetConcurrencyForTesting,
  runInvestigationAttempt,
  type InvestigationAttemptResult,
} from '../src/lib/investigation-service';
import { loadVerifiedReport, toStoredDocument, writeReportBundle } from '../src/lib/report-store';
import {
  createFixturePipeline,
  createWorkspaceDb,
  EXPECTED_STATUS,
  WEBB_STATEMENT,
  type WorkspaceDb,
} from './helpers/phase6-fixtures';

type ReportAttempt = Extract<InvestigationAttemptResult, { kind: 'REPORT' }>;

async function runFixture(
  outcome: 'complete' | 'partial' | 'insufficient',
): Promise<ReportAttempt> {
  const attempt = await runInvestigationAttempt({
    text: WEBB_STATEMENT,
    requestId: `fidelity-${outcome}`,
    options: { pipeline: createFixturePipeline(outcome) },
  });
  if (attempt.kind !== 'REPORT') throw new Error(`expected a report, got ${attempt.errorCode}`);
  return attempt;
}

describe('Persistence fidelity: stored reports reconstruct exactly', () => {
  let db: WorkspaceDb;

  beforeEach(async () => {
    resetConcurrencyForTesting();
    db = await createWorkspaceDb();
  });
  afterEach(async () => {
    await db.cleanup();
  });

  for (const outcome of ['complete', 'partial', 'insufficient'] as const) {
    it(`round-trips a ${EXPECTED_STATUS[outcome]} report without changing any field`, async () => {
      const attempt = await runFixture(outcome);
      const live = attempt.response;
      expect(live.status).toBe(EXPECTED_STATUS[outcome]);

      const stored = toStoredDocument(live);
      await db.client.transaction((s) =>
        writeReportBundle(s, { result: attempt.result, document: stored }),
      );

      const loaded = await loadVerifiedReport(db.client, live.investigationId);
      expect(loaded.kind).toBe('OK');
      if (loaded.kind !== 'OK') return;

      // Identical to the live response apart from the one-time token and persistence flags.
      const { accessToken: _t, persisted: _p, persistenceStatus: _s, ...liveRest } = live;
      const { accessToken: _t2, persisted, persistenceStatus, ...loadedRest } = loaded.response;
      void _t;
      void _p;
      void _s;
      void _t2;
      expect(loadedRest).toEqual(liveRest);
      expect(persisted).toBe(true);
      expect(persistenceStatus).toBe('PERSISTED');
      expect(InvestigationResponseSchema.safeParse(loaded.response).success).toBe(true);

      // Status, notices, coverage and per-claim uncertainty are the live values, not defaults.
      expect(loaded.response.status).toBe(live.status);
      expect(loaded.response.technicalNotices).toEqual(live.technicalNotices);
      expect(loaded.response.evidenceCoverage).toEqual(live.evidenceCoverage);
      expect(loaded.response.claims.map((c) => c.uncertaintyReasons)).toEqual(
        live.claims.map((c) => c.uncertaintyReasons),
      );
      expect(loaded.response.sources.map((s) => s.evaluationStatus)).toEqual(
        live.sources.map((s) => s.evaluationStatus),
      );
      expect(loaded.response.modelProvenance).toEqual(live.modelProvenance);
      expect(loaded.response.submittedText).toBe(WEBB_STATEMENT);

      // The clipboard text agrees between the live and the retrieved report.
      expect(formatInvestigationSummaryText(loaded.response)).toBe(
        formatInvestigationSummaryText(live),
      );
    });
  }

  it('stores the derived status and never records an incomplete run as completed', async () => {
    const attempt = await runFixture('partial');
    await db.client.transaction((s) =>
      writeReportBundle(s, {
        result: attempt.result,
        document: toStoredDocument(attempt.response),
      }),
    );
    const id = attempt.response.investigationId;
    const inv = await createRepositories(db.client).investigations.findInvestigationById(id);
    expect(inv?.status).toBe('INCOMPLETE');
    expect(inv?.metadata['reportStatus']).toBe('PARTIAL_FAILURE');
    const row = await db.client.query<{
      report_status: string;
      evidence_complete: boolean | null;
      technical_notice_codes: unknown;
      behavior_version: string;
      report_schema_version: string;
    }>(
      `SELECT report_status, evidence_complete, technical_notice_codes, behavior_version, report_schema_version
       FROM investigation_reports WHERE investigation_id = $1;`,
      [id],
    );
    expect(row.rows[0]!.report_status).toBe('PARTIAL_FAILURE');
    expect(row.rows[0]!.technical_notice_codes).toContain('PROVIDER_UNAVAILABLE');
    expect(row.rows[0]!.report_schema_version).toBe('2.0.0');
    // Phase 7 changed reporting behaviour (input extraction policy), so the version moved on.
    expect(row.rows[0]!.behavior_version).toMatch(/phase7/);
    expect(row.rows[0]!.evidence_complete).toBe(
      attempt.response.evidenceCoverage?.isComplete ?? null,
    );
  });

  it('persists domain fields that 001 dropped: uncertainty, citation roles, source flags', async () => {
    const attempt = await runFixture('insufficient');
    const payload = attempt.result.persistencePayload!;
    await db.client.transaction((s) =>
      writeReportBundle(s, {
        result: attempt.result,
        document: toStoredDocument(attempt.response),
      }),
    );
    const repos = createRepositories(db.client);
    const id = attempt.response.investigationId;

    const claims = await repos.documentsAndClaims.findClaimsByInvestigationId(id);
    expect(claims.map((c) => c.id)).toEqual(payload.claims.map((c) => c.id));
    expect(claims.map((c) => c.uncertaintyReasons ?? null)).toEqual(
      payload.claims.map((c) => c.uncertaintyReasons ?? null),
    );
    expect(claims.some((c) => (c.uncertaintyReasons?.length ?? 0) > 0)).toBe(true);
    expect(claims.map((c) => c.contextNotes ?? null)).toEqual(
      payload.claims.map((c) => c.contextNotes ?? null),
    );

    const sources = await repos.evidence.findSourcesByInvestigationId(id);
    const byId = new Map(payload.sources.map((s) => [s.id, s]));
    for (const s of sources) {
      expect(s.isContextual).toBe(byId.get(s.id)?.isContextual ?? false);
      expect(s.discoveredForClaimIds).toEqual(byId.get(s.id)?.discoveredForClaimIds ?? []);
    }

    const docs = await repos.documentsAndClaims.findDocumentsByInvestigationId(id);
    expect(docs[0]?.rawContent).toBe(WEBB_STATEMENT);
  });

  it('round-trips citation stance, verdict role and evidence class', async () => {
    const attempt = await runFixture('complete');
    await db.client.transaction((s) =>
      writeReportBundle(s, {
        result: attempt.result,
        document: toStoredDocument(attempt.response),
      }),
    );
    const stored = await createRepositories(db.client).verifications.findCitationsByInvestigationId(
      attempt.response.investigationId,
    );
    const expected = attempt.result.persistencePayload!.citations;
    const pick = (c: (typeof expected)[number]) => ({
      id: c.id,
      stance: c.stance,
      verdictRole: c.verdictRole,
      evidenceClass: c.evidenceClass,
      isContextualSource: c.isContextualSource,
      verificationStatus: c.verificationStatus,
    });
    const sort = <T extends { id: string }>(xs: T[]) =>
      [...xs].sort((a, b) => a.id.localeCompare(b.id));
    expect(sort(stored.map(pick))).toEqual(sort(expected.map(pick)));
    expect(stored.some((c) => c.verdictRole !== undefined)).toBe(true);
  });

  it('refuses to serve a report whose snapshot was altered', async () => {
    const attempt = await runFixture('complete');
    await db.client.transaction((s) =>
      writeReportBundle(s, {
        result: attempt.result,
        document: toStoredDocument(attempt.response),
      }),
    );
    const sourceId = attempt.response.citations[0]!.sourceId;
    await db.client.query(`UPDATE source_snapshots SET raw_content = $2 WHERE source_id = $1;`, [
      sourceId,
      'Altered snapshot text',
    ]);
    const loaded = await loadVerifiedReport(db.client, attempt.response.investigationId);
    expect(loaded).toEqual({ kind: 'INTEGRITY_FAILED', reason: 'SNAPSHOT' });
  });

  it('refuses to serve a report whose citation record no longer matches', async () => {
    const attempt = await runFixture('complete');
    await db.client.transaction((s) =>
      writeReportBundle(s, {
        result: attempt.result,
        document: toStoredDocument(attempt.response),
      }),
    );
    const citationId = attempt.response.citations[0]!.id;
    await db.client.query(
      `UPDATE citations SET verification_status = 'UNVERIFIED', verification_record_id = NULL WHERE id = $1;`,
      [citationId],
    );
    const loaded = await loadVerifiedReport(db.client, attempt.response.investigationId);
    expect(loaded).toEqual({ kind: 'INTEGRITY_FAILED', reason: 'CITATION' });
  });

  it('refuses to serve a report whose document was edited', async () => {
    const attempt = await runFixture('complete');
    await db.client.transaction((s) =>
      writeReportBundle(s, {
        result: attempt.result,
        document: toStoredDocument(attempt.response),
      }),
    );
    const edited: InvestigationResponse = {
      ...toStoredDocument(attempt.response),
      status: 'FAILED',
    };
    await db.client.query(
      `UPDATE investigation_reports SET response_document = $2 WHERE investigation_id = $1;`,
      [attempt.response.investigationId, JSON.stringify(edited)],
    );
    const loaded = await loadVerifiedReport(db.client, attempt.response.investigationId);
    expect(loaded).toEqual({ kind: 'INTEGRITY_FAILED', reason: 'DIGEST' });
  });

  it('writes nothing when any part of the bundle fails', async () => {
    const attempt = await runFixture('complete');
    const doc = toStoredDocument(attempt.response);
    await expect(
      db.client.transaction(async (s) => {
        await writeReportBundle(s, { result: attempt.result, document: doc });
        throw new Error('simulated failure after the writes');
      }),
    ).rejects.toThrow();
    const left = await db.client.query<{ n: number }>(
      'SELECT COUNT(*) AS n FROM investigations WHERE id = $1;',
      [attempt.response.investigationId],
    );
    expect(Number(left.rows[0]!.n)).toBe(0);
    expect((await loadVerifiedReport(db.client, attempt.response.investigationId)).kind).toBe(
      'MISSING',
    );
  });

  it('does not store the one-time access token in the report document', async () => {
    const attempt = await runInvestigationAttempt({
      text: WEBB_STATEMENT,
      requestId: 'token-check',
      options: { pipeline: createFixturePipeline('complete') },
      issueAccessToken: true,
    });
    if (attempt.kind !== 'REPORT') throw new Error('expected report');
    expect(attempt.response.accessToken).toMatch(/^[0-9a-f]{64}$/);
    await db.client.transaction((s) =>
      writeReportBundle(s, {
        result: attempt.result,
        document: toStoredDocument(attempt.response),
        metadata: { accessTokenHash: attempt.accessTokenHash },
      }),
    );
    const raw = await db.client.query<{ response_document: unknown }>(
      'SELECT response_document FROM investigation_reports;',
    );
    const dump = JSON.stringify(raw.rows);
    expect(dump).not.toContain(attempt.response.accessToken!);
    const meta = await db.client.query<{ metadata: unknown }>(
      'SELECT metadata FROM investigations;',
    );
    expect(JSON.stringify(meta.rows)).not.toContain(attempt.response.accessToken!);
  });
});
