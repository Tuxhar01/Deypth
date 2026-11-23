import { beforeEach, describe, expect, it } from 'vitest';
import { createRepositories } from '../src/repositories';
import { createTestDatabase, type TestDatabaseContext } from './test-utils';

describe('PostgreSQL Repositories Full Lifecycle & Integration', () => {
  let dbCtx: TestDatabaseContext;
  let repos: ReturnType<typeof createRepositories>;

  const invId = '11111111-1111-4111-8111-111111111111';
  const docId = '22222222-2222-4222-8222-222222222222';
  const claimId1 = '33333333-3333-4333-8333-333333333333';
  const claimId2 = '44444444-4444-4444-8444-444444444444';
  const relId = '55555555-5555-4555-8555-555555555555';
  const sourceId = '66666666-6666-4666-8666-666666666666';
  const spanId1 = '77777777-7777-4777-8777-777777777777';
  const spanId2 = '88888888-8888-4888-8888-888888888888';
  const compId = '99999999-9999-4999-8999-999999999999';
  const verifId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const citationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const gapId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const runId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

  const rawDocument =
    'According to quarterly SEC filings, aggregate corporate revenues surged 28% year-over-year while operating margins declined by 4% due to energy inputs.';
  const docHash = 'a'.repeat(64);
  const span1Text = 'aggregate corporate revenues surged 28% year-over-year';
  const span2Text = 'operating margins declined by 4% due to energy inputs';

  beforeEach(async () => {
    dbCtx = await createTestDatabase();
    await dbCtx.runner.runMigrations();
    repos = createRepositories(dbCtx.client);
  });

  it('performs full investigation creation, retrieval, and status lifecycle', async () => {
    const created = await repos.investigations.createInvestigation({
      id: invId,
      targetClaimOrEvent: 'Corporate Revenue Surge Claim',
      status: 'CREATED',
      metadata: { priority: 'high', tags: ['sec', 'earnings'] },
    });

    expect(created.id).toBe(invId);
    expect(created.targetClaimOrEvent).toBe('Corporate Revenue Surge Claim');
    expect(created.status).toBe('CREATED');

    const found = await repos.investigations.findInvestigationById(invId);
    expect(found).not.toBeNull();
    expect(found?.status).toBe('CREATED');
    expect(found?.metadata['priority']).toBe('high');

    await repos.investigations.updateInvestigationStatus(invId, 'IN_PROGRESS', { stage: 'CLAIMS' });
    const updated = await repos.investigations.findInvestigationById(invId);
    expect(updated?.status).toBe('IN_PROGRESS');
    expect(updated?.metadata['stage']).toBe('CLAIMS');

    const list = await repos.investigations.listInvestigations(10);
    expect(list.length).toBeGreaterThan(0);
    expect(list[0]?.id).toBe(invId);
  });

  it('persists and retrieves input documents and atomic claims with confidence metadata', async () => {
    await repos.investigations.createInvestigation({
      id: invId,
      targetClaimOrEvent: 'SEC Filing Investigation',
      status: 'IN_PROGRESS',
      metadata: {},
    });

    const inputId = '12345678-1234-4234-8234-123456789012';
    await repos.documentsAndClaims.saveDocument(
      {
        id: docId,
        inputId,
        mimeType: 'text/plain',
        rawContent: rawDocument,
        contentHashSha256: docHash,
        origin: 'USER_INPUT',
        ingestedAt: new Date().toISOString(),
      },
      invId,
    );

    const doc = await repos.documentsAndClaims.findDocumentById(docId);
    expect(doc).not.toBeNull();
    expect(doc?.rawContent).toBe(rawDocument);
    expect(doc?.inputId).toBe(inputId);

    await repos.documentsAndClaims.saveClaims(
      [
        {
          id: claimId1,
          documentId: docId,
          claimText: 'Corporate revenues surged 28%.',
          span: { startOffset: 36, endOffset: 90 },
          factualStatus: 'FACTUALLY_ACCURATE',
          framingStatus: 'MISLEADING_OMISSION',
          confidence: {
            rawModelScore: 0.95,
            evidenceQualityScore: 0.9,
            calibratedBand: 'HIGH',
            calibrationStatus: 'EMPIRICALLY_CALIBRATED',
            auditRationale: 'Statistically verified against official 10-Q filing.',
          },
        },
        {
          id: claimId2,
          documentId: docId,
          claimText: 'Operating margins expanded.',
          factualStatus: 'FACTUALLY_INACCURATE',
          framingStatus: 'UNDETERMINED',
          confidence: {
            calibrationStatus: 'UNCALIBRATED',
            auditRationale: 'Initial extraction before empirical verification.',
          },
        },
      ],
      invId,
    );

    const claims = await repos.documentsAndClaims.findClaimsByInvestigationId(invId);
    expect(claims).toHaveLength(2);

    const c1 = claims.find((c) => c.id === claimId1);
    expect(c1?.factualStatus).toBe('FACTUALLY_ACCURATE');
    expect(c1?.framingStatus).toBe('MISLEADING_OMISSION');
    expect(c1?.confidence?.calibratedBand).toBe('HIGH');
    expect(c1?.confidence?.calibrationStatus).toBe('EMPIRICALLY_CALIBRATED');
    expect(c1?.span?.startOffset).toBe(36);

    const c2 = claims.find((c) => c.id === claimId2);
    expect(c2?.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(c2?.framingStatus).toBe('UNDETERMINED');
    expect(c2?.confidence?.calibratedBand).toBeUndefined(); // Unavailable when UNCALIBRATED!

    // Claim relationships
    await repos.documentsAndClaims.saveClaimRelationships(
      [
        {
          id: relId,
          sourceClaimId: claimId1,
          targetClaimId: claimId2,
          type: 'CONTRADICTS',
          rationale: 'Revenues surged while margins actually collapsed.',
        },
      ],
      invId,
    );

    const rels = await repos.documentsAndClaims.findRelationshipsByInvestigationId(invId);
    expect(rels).toHaveLength(1);
    expect(rels[0]?.type).toBe('CONTRADICTS');
  });

  it('stores evidence sources with unknown dates, snapshots, and evidence spans', async () => {
    await repos.investigations.createInvestigation({
      id: invId,
      targetClaimOrEvent: 'Evidence Investigation',
      status: 'IN_PROGRESS',
      metadata: {},
    });

    await repos.evidence.saveSource(
      {
        id: sourceId,
        url: 'https://sec.gov/edgar/sample',
        title: 'SEC Edgar 10-Q Quarterly Filing',
        publishedAt: null, // Explicit unknown publication date
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'b'.repeat(64),
        trustTier: 'PRIMARY_OFFICIAL',
        lineage: {
          sourceId,
          originalPublisher: 'U.S. Securities and Exchange Commission',
          syndicationChain: ['Direct Primary Filer'],
          isCircularReporting: false,
          corroborationStatus: 'INDEPENDENT_CORROBORATION',
          independenceAnalysisRationale: 'Primary regulatory repository filing.',
        },
        quality: {
          sourceId,
          trustTier: 'PRIMARY_OFFICIAL',
          domainVerification: 'VERIFIED_OUTLET',
          hasEditorialProcess: true,
          classificationRationale: 'Official government regulatory document.',
        },
      },
      invId,
    );

    const source = await repos.evidence.findSourceById(sourceId);
    expect(source).not.toBeNull();
    expect(source?.publishedAt).toBeNull(); // Verifies unknown dates remain unknown
    expect(source?.trustTier).toBe('PRIMARY_OFFICIAL');
    expect(source?.lineage?.isCircularReporting).toBe(false);

    // Save snapshot
    await repos.evidence.saveSnapshot(sourceId, rawDocument, 'b'.repeat(64));
    const snapshot = await repos.evidence.findSnapshotBySourceId(sourceId);
    expect(snapshot?.rawContent).toBe(rawDocument);
    expect(snapshot?.contentHashSha256).toBe('b'.repeat(64));

    // Save evidence spans
    const span1Start = rawDocument.indexOf(span1Text);
    const span2Start = rawDocument.indexOf(span2Text);

    await repos.evidence.saveEvidenceSpans([
      {
        id: spanId1,
        sourceId,
        exactText: span1Text,
        startOffset: span1Start,
        endOffset: span1Start + span1Text.length,
        spanHashSha256: 'c'.repeat(64),
      },
      {
        id: spanId2,
        sourceId,
        exactText: span2Text,
        startOffset: span2Start,
        endOffset: span2Start + span2Text.length,
        spanHashSha256: 'd'.repeat(64),
      },
    ]);

    const spans = await repos.evidence.findEvidenceSpansBySourceId(sourceId);
    expect(spans).toHaveLength(2);
    expect(spans[0]?.exactText).toBe(span1Text);
  });

  it('stores verification records, citations, comparisons, and missing context gaps', async () => {
    await repos.investigations.createInvestigation({
      id: invId,
      targetClaimOrEvent: 'Verification & Gap Investigation',
      status: 'IN_PROGRESS',
      metadata: {},
    });

    await repos.documentsAndClaims.saveClaims(
      [
        {
          id: claimId1,
          claimText: 'Revenues surged 28%.',
          factualStatus: 'FACTUALLY_ACCURATE',
          framingStatus: 'MISLEADING_OMISSION',
        },
      ],
      invId,
    );

    await repos.evidence.saveSource(
      {
        id: sourceId,
        url: 'https://sec.gov/filing',
        title: 'Filing',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'b'.repeat(64),
        trustTier: 'PRIMARY_OFFICIAL',
      },
      invId,
    );

    await repos.evidence.saveEvidenceSpans([
      {
        id: spanId1,
        sourceId,
        exactText: span1Text,
        startOffset: 0,
        endOffset: span1Text.length,
        spanHashSha256: 'c'.repeat(64),
      },
      {
        id: spanId2,
        sourceId,
        exactText: span2Text,
        startOffset: span1Text.length + 1,
        endOffset: span1Text.length + 1 + span2Text.length,
        spanHashSha256: 'd'.repeat(64),
      },
    ]);

    // Save verification records
    const verifId2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab';
    await repos.verifications.saveVerificationRecords([
      {
        id: verifId,
        spanId: spanId1,
        sourceId,
        snapshotHashSha256: 'b'.repeat(64),
        status: 'EXACT_MATCH_VERIFIED',
        matchType: 'EXACT',
        calculatedHashSha256: 'c'.repeat(64),
        expectedHashSha256: 'c'.repeat(64),
        verifiedAt: new Date().toISOString(),
        auditLog: 'Exact match verified',
      },
      {
        id: verifId2,
        spanId: spanId2,
        sourceId,
        snapshotHashSha256: 'b'.repeat(64),
        status: 'EXACT_MATCH_VERIFIED',
        matchType: 'EXACT',
        calculatedHashSha256: 'd'.repeat(64),
        expectedHashSha256: 'd'.repeat(64),
        verifiedAt: new Date().toISOString(),
        auditLog: 'Exact match verified for span 2',
      },
    ]);

    const verif = await repos.verifications.findVerificationRecordById(verifId);
    expect(verif).not.toBeNull();
    expect(verif?.status).toBe('EXACT_MATCH_VERIFIED');
    expect(verif?.matchType).toBe('EXACT');

    // Save citation
    await repos.verifications.saveCitations(
      [
        {
          id: citationId,
          claimId: claimId1,
          sourceId,
          evidenceSpanId: spanId1,
          verificationRecordId: verifId,
          verificationStatus: 'EXACT_MATCH_VERIFIED',
        },
      ],
      invId,
    );

    const citations = await repos.verifications.findCitationsByInvestigationId(invId);
    expect(citations).toHaveLength(1);
    expect(citations[0]?.verificationRecordId).toBe(verifId);

    // Save comparison
    await repos.comparisonsAndGaps.saveComparisons(
      [
        {
          id: compId,
          claimId: claimId1,
          sourceId,
          matchedSpans: [
            {
              id: spanId1,
              sourceId,
              exactText: span1Text,
              startOffset: 0,
              endOffset: span1Text.length,
              spanHashSha256: 'c'.repeat(64),
            },
          ],
          omittedOriginalSpans: [
            {
              id: spanId2,
              sourceId,
              exactText: span2Text,
              startOffset: span1Text.length + 1,
              endOffset: span1Text.length + 1 + span2Text.length,
              spanHashSha256: 'd'.repeat(64),
            },
          ],
          divergenceNotes: 'Revenues highlighted without margin compression.',
          comparisonStatus: 'VERIFIED',
          isEnforced: true,
          enforcementReason: 'All evidence spans verified.',
        },
      ],
      invId,
    );

    const comps = await repos.comparisonsAndGaps.findComparisonsByInvestigationId(invId);
    expect(comps).toHaveLength(1);
    expect(comps[0]?.comparisonStatus).toBe('VERIFIED');
    expect(comps[0]?.matchedSpans).toHaveLength(1);

    // Save context gap
    await repos.comparisonsAndGaps.saveContextGaps(
      [
        {
          id: gapId,
          claimId: claimId1,
          comparisonId: compId,
          category: 'MISSING_QUALIFIERS',
          gapDescription: 'Report omitted margin compression caveat from SEC filing.',
          presentedContext: span1Text,
          originalSourceContext: span2Text,
          presentedSpanRef: spanId1,
          originalEvidenceSpanId: spanId2,
          severity: 'HIGH',
          isVerified: true,
          enforcementReason: 'Context gap verified against source snapshot.',
        },
      ],
      invId,
    );

    const gaps = await repos.comparisonsAndGaps.findContextGapsByInvestigationId(invId);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.category).toBe('MISSING_QUALIFIERS');
    expect(gaps[0]?.isVerified).toBe(true);
  });

  it('manages pipeline runs and structured stage execution history', async () => {
    await repos.investigations.createInvestigation({
      id: invId,
      targetClaimOrEvent: 'Pipeline Run Test',
      status: 'IN_PROGRESS',
      metadata: {},
    });

    await repos.pipelineRuns.createRun({
      id: runId,
      investigationId: invId,
      currentStage: 'INPUT_INGESTION',
      stageHistory: [
        {
          stage: 'INPUT_INGESTION',
          status: 'RUNNING',
          startedAt: new Date().toISOString(),
        },
      ],
      isCompleted: false,
      hasFailed: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const run = await repos.pipelineRuns.findRunById(runId);
    expect(run).not.toBeNull();
    expect(run?.currentStage).toBe('INPUT_INGESTION');
    expect(run?.stageHistory).toHaveLength(1);

    // Record stage completion
    await repos.pipelineRuns.recordStageExecution(runId, {
      stage: 'INPUT_INGESTION',
      status: 'COMPLETED',
      startedAt: run!.stageHistory[0]!.startedAt,
      completedAt: new Date().toISOString(),
    });

    // Advance stage
    await repos.pipelineRuns.updateRunStage(runId, 'CLAIM_EXTRACTION');
    await repos.pipelineRuns.recordStageExecution(runId, {
      stage: 'CLAIM_EXTRACTION',
      status: 'RUNNING',
      startedAt: new Date().toISOString(),
    });

    const updatedRun = await repos.pipelineRuns.findRunById(runId);
    expect(updatedRun?.currentStage).toBe('CLAIM_EXTRACTION');
    expect(updatedRun?.stageHistory).toHaveLength(2);
  });

  it('rolls back multi-record writes when an error occurs inside a transaction', async () => {
    await repos.investigations.createInvestigation({
      id: invId,
      targetClaimOrEvent: 'Transaction Rollback Test',
      status: 'IN_PROGRESS',
      metadata: {},
    });

    const newClaimId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

    await expect(
      dbCtx.client.transaction(async (session) => {
        const txRepos = createRepositories(session);

        // 1. Save valid claim
        await txRepos.documentsAndClaims.saveClaims(
          [
            {
              id: newClaimId,
              claimText: 'Valid claim inserted before error',
              factualStatus: 'UNVERIFIABLE',
              framingStatus: 'UNDETERMINED',
            },
          ],
          invId,
        );

        // 2. Deliberately execute invalid query to trigger failure
        await session.query('INSERT INTO non_existent_table VALUES (1);');
      }),
    ).rejects.toThrow();

    // Verify claim was rolled back and does not exist in state
    const claims = await repos.documentsAndClaims.findClaimsByInvestigationId(invId);
    expect(claims.find((c) => c.id === newClaimId)).toBeUndefined();
  });

  it('guarantees idempotent retries on repeated writes without creating duplicates', async () => {
    await repos.investigations.createInvestigation({
      id: invId,
      targetClaimOrEvent: 'Idempotency Test',
      status: 'IN_PROGRESS',
      metadata: {},
    });

    const claimData = [
      {
        id: claimId1,
        claimText: 'Idempotent claim',
        factualStatus: 'FACTUALLY_ACCURATE' as const,
        framingStatus: 'UNDETERMINED' as const,
      },
    ];

    // First write
    await repos.documentsAndClaims.saveClaims(claimData, invId);
    const claims1 = await repos.documentsAndClaims.findClaimsByInvestigationId(invId);
    expect(claims1).toHaveLength(1);

    // Second write (identical retry)
    await repos.documentsAndClaims.saveClaims(claimData, invId);
    const claims2 = await repos.documentsAndClaims.findClaimsByInvestigationId(invId);
    expect(claims2).toHaveLength(1); // No duplicates!
  });
});
