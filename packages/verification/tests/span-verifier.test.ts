import { describe, expect, it } from 'vitest';
import type { EvidenceSpan } from '@ghostwriter/core';
import { computeSha256, DeterministicSpanVerifier } from '../src/index';

describe('DeterministicSpanVerifier', () => {
  const verifier = new DeterministicSpanVerifier();
  const sourceText =
    'The labor statistics agency reported that while headline employment remained flat, seasonal agricultural worker compensation dropped by 14% between June and August 2024.';

  it('verifies an exact matching span with valid offsets and SHA-256', () => {
    const targetSubstring = 'seasonal agricultural worker compensation dropped by 14%';
    const startOffset = sourceText.indexOf(targetSubstring);
    const endOffset = startOffset + targetSubstring.length;
    const spanHashSha256 = computeSha256(targetSubstring);

    const span: EvidenceSpan = {
      id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
      sourceId: 'b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
      exactText: targetSubstring,
      startOffset,
      endOffset,
      spanHashSha256,
    };

    const record = verifier.verifySpan(span, sourceText);

    expect(record.status).toBe('EXACT_MATCH_VERIFIED');
    expect(record.matchType).toBe('EXACT');
    expect(record.calculatedHashSha256).toBe(spanHashSha256);
    expect(record.expectedHashSha256).toBe(spanHashSha256);
  });

  it('rejects span with mismatched offsets', () => {
    const targetSubstring = 'seasonal agricultural worker compensation dropped by 14%';
    const spanHashSha256 = computeSha256(targetSubstring);

    const span: EvidenceSpan = {
      id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
      sourceId: 'b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
      exactText: targetSubstring,
      startOffset: 0, // incorrect offset
      endOffset: targetSubstring.length,
      spanHashSha256,
    };

    const record = verifier.verifySpan(span, sourceText);
    expect(record.status).toBe('OFFSET_MISMATCH');
    expect(record.auditLog).toContain('Single exact occurrence located at');
  });

  it('rejects span with tampered hash', () => {
    const targetSubstring = 'seasonal agricultural worker compensation dropped by 14%';
    const startOffset = sourceText.indexOf(targetSubstring);
    const endOffset = startOffset + targetSubstring.length;
    const fakeHash = '0'.repeat(64);

    const span: EvidenceSpan = {
      id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
      sourceId: 'b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
      exactText: targetSubstring,
      startOffset,
      endOffset,
      spanHashSha256: fakeHash,
    };

    const record = verifier.verifySpan(span, sourceText);
    expect(record.status).toBe('HASH_MISMATCH');
  });

  it('handles out of bounds offsets safely', () => {
    const span: EvidenceSpan = {
      id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
      sourceId: 'b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
      exactText: 'not here',
      startOffset: 5000,
      endOffset: 5010,
      spanHashSha256: computeSha256('not here'),
    };

    const record = verifier.verifySpan(span, sourceText);
    expect(record.status).toBe('OFFSET_MISMATCH');
  });

  it('detects tampered snapshot content via snapshot hash verification', () => {
    const targetSubstring = 'headline employment remained flat';
    const startOffset = sourceText.indexOf(targetSubstring);
    const endOffset = startOffset + targetSubstring.length;
    const expectedSnapshotHash = computeSha256(sourceText);

    const span: EvidenceSpan = {
      id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
      sourceId: 'b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
      exactText: targetSubstring,
      startOffset,
      endOffset,
      spanHashSha256: computeSha256(targetSubstring),
    };

    // Altered snapshot text
    const tamperedSnapshot = sourceText.replace('remained flat', 'skyrocketed');
    const record = verifier.verifySpan(span, tamperedSnapshot, { expectedSnapshotHash });

    expect(record.status).toBe('SOURCE_SNAPSHOT_MISMATCH');
    expect(record.auditLog).toContain('does not match expected snapshot hash');
  });

  it('handles Unicode normalization (smart quotes and non-breaking spaces) and distinguishes from exact byte-for-byte match', () => {
    const unicodeSource = 'The ministry noted: “Trade deficit narrowed by 4.2%” in Q3\u00A02024.';
    const targetSubstring = '“Trade deficit narrowed by 4.2%”';
    const startOffset = unicodeSource.indexOf(targetSubstring);
    const endOffset = startOffset + targetSubstring.length;

    // Normal quotation with straight quotes instead of smart quotes
    const normalizedTarget = '"Trade deficit narrowed by 4.2%"';

    const span: EvidenceSpan = {
      id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
      sourceId: 'b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
      exactText: normalizedTarget,
      startOffset,
      endOffset,
      spanHashSha256: computeSha256(normalizedTarget),
    };

    const record = verifier.verifySpan(span, unicodeSource);

    expect(record.status).toBe('NORMALIZED_MATCH_VERIFIED');
    expect(record.matchType).toBe('NORMALIZED');
    expect(record.auditLog).toContain('NOT certified as byte-for-byte quotation');
  });

  it('handles non-BMP characters and emoji surrogate pairs under UTF-16 offset indexing', () => {
    const emojiSource =
      'Economic confidence index surged to 112 📈 signaling recovery ⚠️ risk remains.';
    // 📈 is a 2 code-unit surrogate pair (\uD83D\uDCC8)
    const targetSubstring = '112 📈 signaling recovery ⚠️';
    const startOffset = emojiSource.indexOf(targetSubstring);
    const endOffset = startOffset + targetSubstring.length;
    const spanHashSha256 = computeSha256(targetSubstring);

    const span: EvidenceSpan = {
      id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
      sourceId: 'b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
      exactText: targetSubstring,
      startOffset,
      endOffset,
      spanHashSha256,
    };

    const record = verifier.verifySpan(span, emojiSource);

    expect(record.status).toBe('EXACT_MATCH_VERIFIED');
    expect(record.matchType).toBe('EXACT');
  });

  it('rejects ambiguous matches when repeated quotation occurs multiple times and offsets are incorrect', () => {
    const repeatedSource =
      'In 2021, inflation rose by 5%. Later in 2023, inflation rose by 5% again.';
    const target = 'inflation rose by 5%';

    const span: EvidenceSpan = {
      id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
      sourceId: 'b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
      exactText: target,
      startOffset: 0, // incorrect offset (neither occurrence is at 0)
      endOffset: target.length,
      spanHashSha256: computeSha256(target),
    };

    const record = verifier.verifySpan(span, repeatedSource);

    expect(record.status).toBe('AMBIGUOUS_MATCH');
    expect(record.auditLog).toContain('ambiguous match cannot be arbitrarily resolved');
  });

  it('rejects partial word matches when word boundary alignment is enforced', () => {
    const wordSource = 'The department issued a statement regarding housing.';
    const partialWord = 'part';
    const startOffset = wordSource.indexOf(partialWord);
    const endOffset = startOffset + partialWord.length;

    const span: EvidenceSpan = {
      id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
      sourceId: 'b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
      exactText: partialWord,
      startOffset,
      endOffset,
      spanHashSha256: computeSha256(partialWord),
    };

    const record = verifier.verifySpan(span, wordSource, { requireWordBoundary: true });

    expect(record.status).toBe('PARTIAL_WORD_MATCH');
    expect(record.auditLog).toContain('does not align with word boundaries');
  });
});
