import { createHash } from 'node:crypto';
import type {
  DeterministicVerificationRecord,
  EvidenceSpan,
  IDeterministicVerifier,
} from '@ghostwriter/core';
import {
  findAllExactOccurrences,
  findAllNormalizedOccurrences,
  isAtWordBoundaries,
} from './text-matcher';

export function computeSha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export interface SpanVerificationOptions {
  expectedSnapshotHash?: string;
  requireWordBoundary?: boolean;
  allowNormalizedFallback?: boolean;
}

export class DeterministicSpanVerifier implements IDeterministicVerifier {
  verifySpan(
    span: EvidenceSpan,
    sourceRawContent: string,
    options: SpanVerificationOptions = {},
  ): DeterministicVerificationRecord {
    const verifiedAt = new Date().toISOString();
    const verificationRecordId = crypto.randomUUID();
    const allowNormalized = options.allowNormalizedFallback ?? true;

    // 1. Snapshot integrity check (if expected snapshot hash supplied)
    let snapshotHash: string | undefined;
    if (options.expectedSnapshotHash) {
      snapshotHash = computeSha256(sourceRawContent);
      if (snapshotHash.toLowerCase() !== options.expectedSnapshotHash.toLowerCase()) {
        return {
          id: verificationRecordId,
          spanId: span.id,
          sourceId: span.sourceId,
          snapshotHashSha256: snapshotHash,
          status: 'SOURCE_SNAPSHOT_MISMATCH',
          matchType: 'NONE',
          expectedHashSha256: span.spanHashSha256,
          verifiedAt,
          auditLog: `Snapshot content hash ${snapshotHash} does not match expected snapshot hash ${options.expectedSnapshotHash}.`,
        };
      }
    }

    // 2. Bounds check (UTF-16 code unit offset validation)
    if (
      span.startOffset < 0 ||
      span.endOffset > sourceRawContent.length ||
      span.startOffset >= span.endOffset
    ) {
      return {
        id: verificationRecordId,
        spanId: span.id,
        sourceId: span.sourceId,
        snapshotHashSha256: snapshotHash,
        status: 'OFFSET_MISMATCH',
        matchType: 'NONE',
        expectedHashSha256: span.spanHashSha256,
        verifiedAt,
        auditLog: `Offset range [${span.startOffset}, ${span.endOffset}] exceeds content length ${sourceRawContent.length} or has startOffset >= endOffset.`,
      };
    }

    const extractedSlice = sourceRawContent.slice(span.startOffset, span.endOffset);
    const calculatedHash = computeSha256(extractedSlice);

    // 3. Exact match verification
    if (extractedSlice === span.exactText) {
      // Cryptographic hash validation
      if (calculatedHash.toLowerCase() !== span.spanHashSha256.toLowerCase()) {
        return {
          id: verificationRecordId,
          spanId: span.id,
          sourceId: span.sourceId,
          snapshotHashSha256: snapshotHash,
          status: 'HASH_MISMATCH',
          matchType: 'NONE',
          calculatedHashSha256: calculatedHash,
          expectedHashSha256: span.spanHashSha256,
          verifiedAt,
          auditLog: `Calculated hash ${calculatedHash} does not match expected ${span.spanHashSha256}.`,
        };
      }

      // Word boundary check
      if (
        options.requireWordBoundary &&
        !isAtWordBoundaries(sourceRawContent, span.startOffset, span.endOffset)
      ) {
        return {
          id: verificationRecordId,
          spanId: span.id,
          sourceId: span.sourceId,
          snapshotHashSha256: snapshotHash,
          status: 'PARTIAL_WORD_MATCH',
          matchType: 'NONE',
          calculatedHashSha256: calculatedHash,
          expectedHashSha256: span.spanHashSha256,
          verifiedAt,
          auditLog: `Exact text matches offsets [${span.startOffset}, ${span.endOffset}] but does not align with word boundaries.`,
        };
      }

      // Exact match verified successfully
      return {
        id: verificationRecordId,
        spanId: span.id,
        sourceId: span.sourceId,
        snapshotHashSha256: snapshotHash,
        status: 'EXACT_MATCH_VERIFIED',
        matchType: 'EXACT',
        calculatedHashSha256: calculatedHash,
        expectedHashSha256: span.spanHashSha256,
        verifiedAt,
        auditLog: `Span cryptographically and positionally verified against original source text (UTF-16 exact match).`,
      };
    }

    // 4. Exact slice failed — evaluate candidate occurrences and normalized matches
    const exactOccurrences = findAllExactOccurrences(sourceRawContent, span.exactText);
    if (exactOccurrences.length > 1) {
      return {
        id: verificationRecordId,
        spanId: span.id,
        sourceId: span.sourceId,
        snapshotHashSha256: snapshotHash,
        status: 'AMBIGUOUS_MATCH',
        matchType: 'NONE',
        calculatedHashSha256: calculatedHash,
        expectedHashSha256: span.spanHashSha256,
        verifiedAt,
        auditLog: `Provided offsets [${span.startOffset}, ${span.endOffset}] do not match text. Exact text occurs ${exactOccurrences.length} times in source; ambiguous match cannot be arbitrarily resolved.`,
      };
    }

    if (exactOccurrences.length === 1) {
      const match = exactOccurrences[0]!;
      return {
        id: verificationRecordId,
        spanId: span.id,
        sourceId: span.sourceId,
        snapshotHashSha256: snapshotHash,
        status: 'OFFSET_MISMATCH',
        matchType: 'NONE',
        calculatedHashSha256: calculatedHash,
        expectedHashSha256: span.spanHashSha256,
        verifiedAt,
        auditLog: `Provided offsets [${span.startOffset}, ${span.endOffset}] do not match text. Single exact occurrence located at [${match.startOffset}, ${match.endOffset}].`,
      };
    }

    // 5. Evaluate normalized match if enabled
    if (allowNormalized) {
      const normalizedOccurrences = findAllNormalizedOccurrences(sourceRawContent, span.exactText);

      // Check if normalized text matches at the exact specified offsets
      const directNormMatch = normalizedOccurrences.find(
        (o) => o.startOffset === span.startOffset && o.endOffset === span.endOffset,
      );

      if (directNormMatch) {
        return {
          id: verificationRecordId,
          spanId: span.id,
          sourceId: span.sourceId,
          snapshotHashSha256: snapshotHash,
          status: 'NORMALIZED_MATCH_VERIFIED',
          matchType: 'NORMALIZED',
          calculatedHashSha256: calculatedHash,
          expectedHashSha256: span.spanHashSha256,
          verifiedAt,
          auditLog: `Normalized matching verified at [${span.startOffset}, ${span.endOffset}]. Differs from exact text in Unicode formatting, smart punctuation, or whitespace collapsing; NOT certified as byte-for-byte quotation.`,
        };
      }

      if (normalizedOccurrences.length > 1) {
        return {
          id: verificationRecordId,
          spanId: span.id,
          sourceId: span.sourceId,
          snapshotHashSha256: snapshotHash,
          status: 'AMBIGUOUS_MATCH',
          matchType: 'NONE',
          calculatedHashSha256: calculatedHash,
          expectedHashSha256: span.spanHashSha256,
          verifiedAt,
          auditLog: `Text does not match provided offsets. Under Unicode/whitespace normalization, text occurs ${normalizedOccurrences.length} times in source; ambiguous match cannot be arbitrarily resolved.`,
        };
      }

      if (normalizedOccurrences.length === 1) {
        const norm = normalizedOccurrences[0]!;
        return {
          id: verificationRecordId,
          spanId: span.id,
          sourceId: span.sourceId,
          snapshotHashSha256: snapshotHash,
          status: 'OFFSET_MISMATCH',
          matchType: 'NONE',
          calculatedHashSha256: calculatedHash,
          expectedHashSha256: span.spanHashSha256,
          verifiedAt,
          auditLog: `Provided offsets [${span.startOffset}, ${span.endOffset}] do not match text. Normalized match located at [${norm.startOffset}, ${norm.endOffset}].`,
        };
      }
    }

    // 6. Complete mismatch
    return {
      id: verificationRecordId,
      spanId: span.id,
      sourceId: span.sourceId,
      snapshotHashSha256: snapshotHash,
      status: 'OFFSET_MISMATCH',
      matchType: 'NONE',
      calculatedHashSha256: calculatedHash,
      expectedHashSha256: span.spanHashSha256,
      verifiedAt,
      auditLog: `Text at offsets [${span.startOffset}, ${span.endOffset}] ("${extractedSlice}") does not match span.exactText ("${span.exactText}").`,
    };
  }
}
