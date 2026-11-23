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
  });

  it('rejects span with tampered hash', () => {
    const targetSubstring = 'seasonal agricultural worker compensation dropped by 14%';
    const startOffset = sourceText.indexOf(targetSubstring);
    const endOffset = startOffset + targetSubstring.length;
    const fakeHash = '0000000000000000000000000000000000000000000000000000000000000000';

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
});
