import { describe, expect, it } from 'vitest';
import { computeSha256 } from '@ghostwriter/verification';
import { checkBlockText, checkDocument } from '../src/lib/review-service';

describe('Phase 13B review check document & context preservation', () => {
  it('preserves surrounding numerical context for percentage-point fragments without splitting blocks', async () => {
    const draftText =
      "The city's unemployment rate fell from 10% in 2022 to 8% in 2023, representing a 20-percentage-point reduction.";
    const quote = 'representing a 20-percentage-point reduction';
    const start = draftText.indexOf(quote);
    const claim = {
      id: 'claim-1',
      segmentIndex: 0,
      text: quote,
      span: {
        scopeStart: start,
        scopeEnd: start + quote.length,
        quote,
        quoteSha256: computeSha256(quote),
      },
      regions: [{ blockId: 'b1', heading: false }],
      modality: 'FACTUAL',
      priority: { score: 4, reasons: ['STATISTIC' as const] },
      selectable: true,
      suggestedForCheck: true,
    };

    const blockText = checkBlockText(claim, draftText);
    expect(blockText).toContain('[Draft context:');
    expect(blockText).toContain('from 10% in 2022 to 8% in 2023');

    const doc = await checkDocument([claim], draftText);
    expect(doc).not.toBeNull();
    expect(doc?.document.blocks).toHaveLength(1);
    expect(doc?.blockClaims[doc.document.blocks[0]!.id]).toBe('claim-1');
  });
});
