import { describe, expect, it } from 'vitest';
import type {
  CitationRecord,
  DeterministicVerificationRecord,
  EvidenceSource,
  EvidenceSpan,
} from '@ghostwriter/core';
import { CitationVerifier, computeSha256 } from '../src/index';

describe('CitationVerifier', () => {
  const verifier = new CitationVerifier();

  const sourceId1 = '11111111-1111-4111-8111-111111111111';
  const sourceId2 = '22222222-2222-4222-8222-222222222222';
  const spanId1 = '33333333-3333-4333-8333-333333333333';
  const spanId2 = '44444444-4444-4444-8444-444444444444';
  const claimId = '55555555-5555-4555-8555-555555555555';
  const citationId = '66666666-6666-4666-8666-666666666666';
  const verifRecordId1 = '77777777-7777-4777-8777-777777777777';

  const snapshotContent1 =
    'The Bureau of Labor Statistics confirmed headline inflation stabilized at 2.9% in July 2024.';
  const snapshotHash1 = computeSha256(snapshotContent1);

  const quoteText = 'headline inflation stabilized at 2.9%';
  const startOffset = snapshotContent1.indexOf(quoteText);
  const endOffset = startOffset + quoteText.length;
  const quoteHash = computeSha256(quoteText);

  function createValidContext() {
    const sources = new Map<string, EvidenceSource>([
      [
        sourceId1,
        {
          id: sourceId1,
          url: 'https://bls.gov/cpi/summary',
          title: 'CPI Summary',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: snapshotHash1,
        },
      ],
    ]);

    const snapshots = new Map<string, string>([[sourceId1, snapshotContent1]]);

    const evidenceSpans = new Map<string, EvidenceSpan>([
      [
        spanId1,
        {
          id: spanId1,
          sourceId: sourceId1,
          exactText: quoteText,
          startOffset,
          endOffset,
          spanHashSha256: quoteHash,
        },
      ],
    ]);

    const verificationRecords = new Map<string, DeterministicVerificationRecord>([
      [
        verifRecordId1,
        {
          id: verifRecordId1,
          spanId: spanId1,
          sourceId: sourceId1,
          snapshotHashSha256: snapshotHash1,
          status: 'EXACT_MATCH_VERIFIED',
          matchType: 'EXACT',
          expectedHashSha256: quoteHash,
          calculatedHashSha256: quoteHash,
          verifiedAt: new Date().toISOString(),
          auditLog: 'Exact match verified',
        },
      ],
    ]);

    return {
      sources,
      snapshots,
      evidenceSpans,
      verificationRecords,
      recordUsageTracker: new Map<string, string>(),
    };
  }

  it('validates a legitimate, verified citation linking claim to verified evidence', () => {
    const context = createValidContext();
    const citation: CitationRecord = {
      id: citationId,
      claimId,
      evidenceSpanId: spanId1,
      sourceId: sourceId1,
      verificationStatus: 'EXACT_MATCH_VERIFIED',
      verificationRecordId: verifRecordId1,
    };

    const result = verifier.verifyCitation(citation, context);

    expect(result.isVerified).toBe(true);
    expect(result.verificationStatus).toBe('EXACT_MATCH_VERIFIED');
    expect(result.rejectionReason).toBeUndefined();
  });

  it('rejects citation if source record does not exist', () => {
    const context = createValidContext();
    const citation: CitationRecord = {
      id: citationId,
      claimId,
      evidenceSpanId: spanId1,
      sourceId: '99999999-9999-4999-8999-999999999999', // Missing source
      verificationStatus: 'EXACT_MATCH_VERIFIED',
      verificationRecordId: verifRecordId1,
    };

    const result = verifier.verifyCitation(citation, context);

    expect(result.isVerified).toBe(false);
    expect(result.rejectionReason).toBe('SOURCE_NOT_FOUND');
  });

  it('rejects citation if snapshot hash is tampered', () => {
    const context = createValidContext();
    // Tamper with the source snapshot content
    context.snapshots.set(sourceId1, 'Tampered snapshot content without original text');

    const citation: CitationRecord = {
      id: citationId,
      claimId,
      evidenceSpanId: spanId1,
      sourceId: sourceId1,
      verificationStatus: 'EXACT_MATCH_VERIFIED',
      verificationRecordId: verifRecordId1,
    };

    const result = verifier.verifyCitation(citation, context);

    expect(result.isVerified).toBe(false);
    expect(result.rejectionReason).toBe('SNAPSHOT_HASH_MISMATCH');
  });

  it('rejects correct quotation attached to incorrect source', () => {
    const context = createValidContext();
    // Add second source
    context.sources.set(sourceId2, {
      id: sourceId2,
      url: 'https://other-agency.gov',
      title: 'Other Agency',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256('different text'),
    });
    context.snapshots.set(sourceId2, 'different text');

    // Citation claims quotation belongs to sourceId2, but span belongs to sourceId1
    const citation: CitationRecord = {
      id: citationId,
      claimId,
      evidenceSpanId: spanId1,
      sourceId: sourceId2, // Wrong source!
      verificationStatus: 'EXACT_MATCH_VERIFIED',
      verificationRecordId: verifRecordId1,
    };

    const result = verifier.verifyCitation(citation, context);

    expect(result.isVerified).toBe(false);
    expect(result.rejectionReason).toBe('SPAN_SOURCE_MISMATCH');
  });

  it('rejects fabricated quotation when snapshot slice does not match quoted text', () => {
    const context = createValidContext();
    // Fabricated span text
    context.evidenceSpans.set(spanId1, {
      id: spanId1,
      sourceId: sourceId1,
      exactText: 'Fabricated quotation claiming inflation collapsed to 0%',
      startOffset,
      endOffset,
      spanHashSha256: computeSha256('Fabricated quotation claiming inflation collapsed to 0%'),
    });

    const citation: CitationRecord = {
      id: citationId,
      claimId,
      evidenceSpanId: spanId1,
      sourceId: sourceId1,
      verificationStatus: 'EXACT_MATCH_VERIFIED',
      verificationRecordId: verifRecordId1,
    };

    const result = verifier.verifyCitation(citation, context);

    expect(result.isVerified).toBe(false);
    expect(result.rejectionReason).toBe('TEXT_MISMATCH');
  });

  it('rejects citation if verification record was issued for a different span', () => {
    const context = createValidContext();
    // Add a second span
    context.evidenceSpans.set(spanId2, {
      id: spanId2,
      sourceId: sourceId1,
      exactText: quoteText,
      startOffset,
      endOffset,
      spanHashSha256: quoteHash,
    });

    // Citation attempts to authorize spanId2 using verifRecordId1 (which was issued for spanId1)
    const citation: CitationRecord = {
      id: citationId,
      claimId,
      evidenceSpanId: spanId2, // Span 2!
      sourceId: sourceId1,
      verificationStatus: 'EXACT_MATCH_VERIFIED',
      verificationRecordId: verifRecordId1, // Record for Span 1!
    };

    const result = verifier.verifyCitation(citation, context);

    expect(result.isVerified).toBe(false);
    expect(result.rejectionReason).toBe('VERIFICATION_RECORD_SPAN_MISMATCH');
  });

  it('rejects reusing a single verification record to authorize multiple distinct spans', () => {
    const context = createValidContext();
    const verifierInstance = new CitationVerifier();

    // Verify first citation for spanId1
    const citation1: CitationRecord = {
      id: citationId,
      claimId,
      evidenceSpanId: spanId1,
      sourceId: sourceId1,
      verificationStatus: 'EXACT_MATCH_VERIFIED',
      verificationRecordId: verifRecordId1,
    };
    const res1 = verifierInstance.verifyCitation(citation1, context);
    expect(res1.isVerified).toBe(true);

    // Try to reuse verifRecordId1 to authorize spanId2
    context.evidenceSpans.set(spanId2, {
      id: spanId2,
      sourceId: sourceId1,
      exactText: quoteText,
      startOffset,
      endOffset,
      spanHashSha256: quoteHash,
    });
    // Create malicious verif record with spanId2 but reusing same ID
    context.verificationRecords.set(verifRecordId1, {
      id: verifRecordId1,
      spanId: spanId2,
      sourceId: sourceId1,
      status: 'EXACT_MATCH_VERIFIED',
      expectedHashSha256: quoteHash,
      verifiedAt: new Date().toISOString(),
      auditLog: 'Attempted reused record',
    });

    const citation2: CitationRecord = {
      id: '88888888-8888-4888-8888-888888888888',
      claimId,
      evidenceSpanId: spanId2,
      sourceId: sourceId1,
      verificationStatus: 'EXACT_MATCH_VERIFIED',
      verificationRecordId: verifRecordId1,
    };

    const res2 = verifierInstance.verifyCitation(citation2, context);
    expect(res2.isVerified).toBe(false);
    expect(res2.rejectionReason).toBe('RECORD_REUSED_ACROSS_SPANS');
  });

  it('rejects citation if underlying verification record status is failure', () => {
    const context = createValidContext();
    // Verification record has status OFFSET_MISMATCH
    if (context.verificationRecords.get(verifRecordId1)) {
      context.verificationRecords.get(verifRecordId1)!.status = 'OFFSET_MISMATCH';
    }

    const citation: CitationRecord = {
      id: citationId,
      claimId,
      evidenceSpanId: spanId1,
      sourceId: sourceId1,
      verificationStatus: 'EXACT_MATCH_VERIFIED',
      verificationRecordId: verifRecordId1,
    };

    const result = verifier.verifyCitation(citation, context);

    expect(result.isVerified).toBe(false);
    expect(result.rejectionReason).toBe('VERIFICATION_FAILED');
  });
});
