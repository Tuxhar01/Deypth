import { createHash } from 'node:crypto';
import type {
  DeterministicVerificationRecord,
  EvidenceSpan,
  IDeterministicVerifier,
} from '@ghostwriter/core';

export function computeSha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export class DeterministicSpanVerifier implements IDeterministicVerifier {
  verifySpan(span: EvidenceSpan, sourceRawContent: string): DeterministicVerificationRecord {
    const verifiedAt = new Date().toISOString();
    const verificationRecordId = crypto.randomUUID();

    // 1. Check bounds
    if (
      span.startOffset < 0 ||
      span.endOffset > sourceRawContent.length ||
      span.startOffset >= span.endOffset
    ) {
      return {
        id: verificationRecordId,
        spanId: span.id,
        status: 'OFFSET_MISMATCH',
        expectedHashSha256: span.spanHashSha256,
        verifiedAt,
        auditLog: `Offset range [${span.startOffset}, ${span.endOffset}] exceeds content length ${sourceRawContent.length}.`,
      };
    }

    // 2. Extract slice from source
    const extractedSlice = sourceRawContent.slice(span.startOffset, span.endOffset);

    // 3. Check exact substring match
    if (extractedSlice !== span.exactText) {
      return {
        id: verificationRecordId,
        spanId: span.id,
        status: 'OFFSET_MISMATCH',
        expectedHashSha256: span.spanHashSha256,
        verifiedAt,
        auditLog: `Text at offsets [${span.startOffset}, ${span.endOffset}] does not match span.exactText.`,
      };
    }

    // 4. Compute cryptographic hash
    const calculatedHash = computeSha256(extractedSlice);
    if (calculatedHash.toLowerCase() !== span.spanHashSha256.toLowerCase()) {
      return {
        id: verificationRecordId,
        spanId: span.id,
        status: 'HASH_MISMATCH',
        calculatedHashSha256: calculatedHash,
        expectedHashSha256: span.spanHashSha256,
        verifiedAt,
        auditLog: `Calculated hash ${calculatedHash} does not match expected ${span.spanHashSha256}.`,
      };
    }

    // 5. Verification succeeded
    return {
      id: verificationRecordId,
      spanId: span.id,
      status: 'EXACT_MATCH_VERIFIED',
      calculatedHashSha256: calculatedHash,
      expectedHashSha256: span.spanHashSha256,
      verifiedAt,
      auditLog: `Span cryptographically and positionally verified against original source text.`,
    };
  }
}
