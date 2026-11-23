import type {
  CitationRecord,
  DeterministicVerificationRecord,
  EvidenceSource,
  EvidenceSpan,
  VerificationStatus,
} from '@ghostwriter/core';
import { computeSha256, DeterministicSpanVerifier } from './span-verifier';

export type CitationRejectionReason =
  | 'SOURCE_NOT_FOUND'
  | 'SNAPSHOT_NOT_FOUND'
  | 'SNAPSHOT_HASH_MISMATCH'
  | 'SPAN_NOT_FOUND'
  | 'SPAN_SOURCE_MISMATCH'
  | 'SPAN_OUT_OF_BOUNDS'
  | 'TEXT_MISMATCH'
  | 'VERIFICATION_RECORD_MISSING'
  | 'VERIFICATION_RECORD_SPAN_MISMATCH'
  | 'VERIFICATION_RECORD_SOURCE_MISMATCH'
  | 'VERIFICATION_RECORD_SOURCE_MISSING'
  | 'VERIFICATION_RECORD_SNAPSHOT_MISMATCH'
  | 'VERIFICATION_RECORD_SNAPSHOT_MISSING'
  | 'VERIFICATION_RECORD_INCONSISTENT'
  | 'VERIFICATION_RECORD_FORGED'
  | 'VERIFICATION_FAILED'
  | 'RECORD_REUSED_ACROSS_SPANS';

export interface CitationVerificationContext {
  sources: Map<string, EvidenceSource>;
  snapshots: Map<string, string>; // sourceId -> rawContent
  evidenceSpans: Map<string, EvidenceSpan>;
  verificationRecords: Map<string, DeterministicVerificationRecord>;
  recordUsageTracker?: Map<string, string>; // verifRecordId -> spanId
  spanVerifier?: DeterministicSpanVerifier;
}

export interface CitationVerificationResult {
  isVerified: boolean;
  citationId: string;
  claimId: string;
  sourceId: string;
  evidenceSpanId: string;
  verificationStatus: VerificationStatus;
  rejectionReason?: CitationRejectionReason;
  auditDetails: string;
}

export class CitationVerifier {
  private globalUsageTracker = new Map<string, string>(); // verifRecordId -> spanId
  private defaultSpanVerifier = new DeterministicSpanVerifier();

  verifyCitation(
    citation: CitationRecord,
    context: CitationVerificationContext,
  ): CitationVerificationResult {
    const usageTracker = context.recordUsageTracker ?? this.globalUsageTracker;
    const spanVerifier = context.spanVerifier ?? this.defaultSpanVerifier;

    // 1. Source existence check
    const source = context.sources.get(citation.sourceId);
    if (!source) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: 'SOURCE_UNREACHABLE',
        rejectionReason: 'SOURCE_NOT_FOUND',
        auditDetails: `Source ${citation.sourceId} does not exist in stored evidence sources.`,
      };
    }

    // 2. Snapshot existence and SHA-256 integrity
    const snapshot = context.snapshots.get(citation.sourceId);
    if (snapshot === undefined) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: 'SOURCE_UNREACHABLE',
        rejectionReason: 'SNAPSHOT_NOT_FOUND',
        auditDetails: `Stored snapshot content is missing for source ${citation.sourceId}.`,
      };
    }

    const calculatedSnapshotHash = computeSha256(snapshot);
    if (calculatedSnapshotHash.toLowerCase() !== source.snapshotHashSha256.toLowerCase()) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: 'SOURCE_SNAPSHOT_MISMATCH',
        rejectionReason: 'SNAPSHOT_HASH_MISMATCH',
        auditDetails: `Snapshot content hash (${calculatedSnapshotHash}) does not match recorded source hash (${source.snapshotHashSha256}).`,
      };
    }

    // 3. Evidence span existence
    const span = context.evidenceSpans.get(citation.evidenceSpanId);
    if (!span) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: 'UNVERIFIED',
        rejectionReason: 'SPAN_NOT_FOUND',
        auditDetails: `Referenced evidence span ${citation.evidenceSpanId} does not exist.`,
      };
    }

    // 4. Evidence span source linkage
    if (span.sourceId !== citation.sourceId) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: 'UNVERIFIED',
        rejectionReason: 'SPAN_SOURCE_MISMATCH',
        auditDetails: `Span source (${span.sourceId}) does not match citation source (${citation.sourceId}).`,
      };
    }

    // 5. Evidence span bounds check
    if (
      span.startOffset < 0 ||
      span.endOffset > snapshot.length ||
      span.startOffset >= span.endOffset
    ) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: 'OFFSET_MISMATCH',
        rejectionReason: 'SPAN_OUT_OF_BOUNDS',
        auditDetails: `Span offsets [${span.startOffset}, ${span.endOffset}] exceed snapshot length (${snapshot.length}) or are inverted.`,
      };
    }

    // 6. Quoted text exact match in snapshot
    const extractedSlice = snapshot.slice(span.startOffset, span.endOffset);
    if (extractedSlice !== span.exactText) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: 'OFFSET_MISMATCH',
        rejectionReason: 'TEXT_MISMATCH',
        auditDetails: `Snapshot text at [${span.startOffset}, ${span.endOffset}] ("${extractedSlice}") does not match quoted text ("${span.exactText}").`,
      };
    }

    // 7. Verification record association
    if (!citation.verificationRecordId) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: 'UNVERIFIED',
        rejectionReason: 'VERIFICATION_RECORD_MISSING',
        auditDetails: `Citation claims verification but specifies no verificationRecordId.`,
      };
    }

    const verifRecord = context.verificationRecords.get(citation.verificationRecordId);
    if (!verifRecord) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: 'UNVERIFIED',
        rejectionReason: 'VERIFICATION_RECORD_MISSING',
        auditDetails: `Verification record ${citation.verificationRecordId} does not exist.`,
      };
    }

    // 8. Invariant: verification record must refer to the EXACT span
    if (verifRecord.spanId !== citation.evidenceSpanId) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: 'UNVERIFIED',
        rejectionReason: 'VERIFICATION_RECORD_SPAN_MISMATCH',
        auditDetails: `Verification record ${verifRecord.id} was issued for span ${verifRecord.spanId}, but citation cites span ${citation.evidenceSpanId}. Cross-span authorization is prohibited.`,
      };
    }

    // 9. Invariant: sourceId binding required and must match citation source
    if (!verifRecord.sourceId) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: 'UNVERIFIED',
        rejectionReason: 'VERIFICATION_RECORD_SOURCE_MISSING',
        auditDetails: `Verification record ${verifRecord.id} lacks required sourceId binding.`,
      };
    }

    if (verifRecord.sourceId !== citation.sourceId) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: 'UNVERIFIED',
        rejectionReason: 'VERIFICATION_RECORD_SOURCE_MISMATCH',
        auditDetails: `Verification record source (${verifRecord.sourceId}) does not match citation source (${citation.sourceId}).`,
      };
    }

    // 10. Invariant: snapshotHashSha256 binding required and must match source hash
    if (!verifRecord.snapshotHashSha256) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: 'UNVERIFIED',
        rejectionReason: 'VERIFICATION_RECORD_SNAPSHOT_MISSING',
        auditDetails: `Verification record ${verifRecord.id} lacks required snapshotHashSha256 binding.`,
      };
    }

    if (verifRecord.snapshotHashSha256.toLowerCase() !== source.snapshotHashSha256.toLowerCase()) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: 'SOURCE_SNAPSHOT_MISMATCH',
        rejectionReason: 'VERIFICATION_RECORD_SNAPSHOT_MISMATCH',
        auditDetails: `Verification record snapshot hash does not match current source snapshot hash.`,
      };
    }

    // 11. Verification status check
    const isSuccessStatus =
      verifRecord.status === 'EXACT_MATCH_VERIFIED' ||
      verifRecord.status === 'NORMALIZED_MATCH_VERIFIED';

    if (!isSuccessStatus) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: verifRecord.status,
        rejectionReason: 'VERIFICATION_FAILED',
        auditDetails: `Underlying verification record status is ${verifRecord.status}: ${verifRecord.auditLog}.`,
      };
    }

    // 12. Invariant: record consistency between status, matchType, and spanHash
    if (
      (verifRecord.status === 'EXACT_MATCH_VERIFIED' && verifRecord.matchType !== 'EXACT') ||
      (verifRecord.status === 'NORMALIZED_MATCH_VERIFIED' && verifRecord.matchType !== 'NORMALIZED')
    ) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: 'UNVERIFIED',
        rejectionReason: 'VERIFICATION_RECORD_INCONSISTENT',
        auditDetails: `Verification record status (${verifRecord.status}) is inconsistent with matchType (${verifRecord.matchType}).`,
      };
    }

    if (verifRecord.expectedHashSha256.toLowerCase() !== span.spanHashSha256.toLowerCase()) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: 'HASH_MISMATCH',
        rejectionReason: 'VERIFICATION_RECORD_INCONSISTENT',
        auditDetails: `Verification record expected hash (${verifRecord.expectedHashSha256}) does not match evidence span hash (${span.spanHashSha256}).`,
      };
    }

    // 13. Independent Revalidation of Evidence (Anti-forgery invariant)
    const independentResult = spanVerifier.verifySpan(span, snapshot, {
      expectedSnapshotHash: source.snapshotHashSha256,
    });

    const isIndepSuccess =
      independentResult.status === 'EXACT_MATCH_VERIFIED' ||
      independentResult.status === 'NORMALIZED_MATCH_VERIFIED';

    if (!isIndepSuccess || independentResult.status !== verifRecord.status) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: independentResult.status,
        rejectionReason: 'VERIFICATION_RECORD_FORGED',
        auditDetails: `Independent revalidation failed. Claimed status was ${verifRecord.status}, but independent verification yielded ${independentResult.status}: ${independentResult.auditLog}`,
      };
    }

    // 14. Reused verification record check across distinct spans
    const previousSpanId = usageTracker.get(verifRecord.id);
    if (previousSpanId && previousSpanId !== span.id) {
      return {
        isVerified: false,
        citationId: citation.id,
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        evidenceSpanId: citation.evidenceSpanId,
        verificationStatus: 'UNVERIFIED',
        rejectionReason: 'RECORD_REUSED_ACROSS_SPANS',
        auditDetails: `Verification record ${verifRecord.id} was previously claimed by span ${previousSpanId}. Reusing records across different spans is prohibited.`,
      };
    }
    usageTracker.set(verifRecord.id, span.id);

    // Citation is fully verified!
    return {
      isVerified: true,
      citationId: citation.id,
      claimId: citation.claimId,
      sourceId: citation.sourceId,
      evidenceSpanId: citation.evidenceSpanId,
      verificationStatus: verifRecord.status,
      auditDetails: `Citation verified against source ${source.id} snapshot and verification record ${verifRecord.id} (${verifRecord.status}).`,
    };
  }
}
