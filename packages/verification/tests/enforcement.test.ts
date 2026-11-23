import { describe, expect, it } from 'vitest';
import type {
  AtomicClaim,
  ClaimSourceComparison,
  EvidenceSource,
  EvidenceSpan,
  MissingContextGap,
} from '@ghostwriter/core';
import {
  ComparisonEnforcementEngine,
  computeSha256,
  ContextGapEnforcementEngine,
  DeterministicSpanVerifier,
} from '../src/index';

describe('Comparison & Context-Gap Enforcement Engines', () => {
  const spanVerifier = new DeterministicSpanVerifier();
  const comparisonEnforcer = new ComparisonEnforcementEngine(spanVerifier);
  const gapEnforcer = new ContextGapEnforcementEngine(spanVerifier);

  const claimId = '11111111-1111-4111-8111-111111111111';
  const sourceId = '22222222-2222-4222-8222-222222222222';
  const comparisonId = '33333333-3333-4333-8333-333333333333';
  const spanId1 = '44444444-4444-4444-8444-444444444444';
  const spanId2 = '55555555-5555-4555-8555-555555555555';
  const gapId = '66666666-6666-4666-8666-666666666666';

  const snapshotContent =
    'According to quarterly SEC filings, aggregate corporate revenues surged 28% year-over-year while operating margins declined by 4% due to energy inputs.';
  const snapshotHash = computeSha256(snapshotContent);

  const span1Text = 'aggregate corporate revenues surged 28% year-over-year';
  const span1Start = snapshotContent.indexOf(span1Text);
  const span1End = span1Start + span1Text.length;

  const span2Text = 'operating margins declined by 4% due to energy inputs';
  const span2Start = snapshotContent.indexOf(span2Text);
  const span2End = span2Start + span2Text.length;

  function createEnforcementContext() {
    const claims = new Map<string, AtomicClaim>([
      [
        claimId,
        {
          id: claimId,
          claimText: 'Corporate revenues surged 28%.',
          factualStatus: 'FACTUALLY_ACCURATE',
          framingStatus: 'MISLEADING_OMISSION',
          confidence: {
            calibratedBand: 'HIGH',
            calibrationStatus: 'HEURISTICALLY_ESTIMATED',
            auditRationale: 'Initial model judgment',
          },
        },
      ],
    ]);

    const sources = new Map<string, EvidenceSource>([
      [
        sourceId,
        {
          id: sourceId,
          url: 'https://sec.gov/edgar/sample',
          title: 'Quarterly SEC Filings Summary',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: snapshotHash,
          trustTier: 'PRIMARY_OFFICIAL',
        },
      ],
    ]);

    const snapshots = new Map<string, string>([[sourceId, snapshotContent]]);

    const evidenceSpans = new Map<string, EvidenceSpan>([
      [
        spanId1,
        {
          id: spanId1,
          sourceId,
          exactText: span1Text,
          startOffset: span1Start,
          endOffset: span1End,
          spanHashSha256: computeSha256(span1Text),
        },
      ],
      [
        spanId2,
        {
          id: spanId2,
          sourceId,
          exactText: span2Text,
          startOffset: span2Start,
          endOffset: span2End,
          spanHashSha256: computeSha256(span2Text),
        },
      ],
    ]);

    return { claims, sources, snapshots, evidenceSpans };
  }

  describe('ComparisonEnforcementEngine', () => {
    it('validates comparison with verified evidence spans', () => {
      const context = createEnforcementContext();
      const comparison: ClaimSourceComparison = {
        id: comparisonId,
        claimId,
        sourceId,
        matchedSpans: [context.evidenceSpans.get(spanId1)!],
        omittedOriginalSpans: [context.evidenceSpans.get(spanId2)!],
        divergenceNotes: 'Revenues reported without accompanying margin compression.',
      };

      const result = comparisonEnforcer.enforceComparison(comparison, context);

      expect(result.isValid).toBe(true);
      expect(result.comparisonStatus).toBe('VERIFIED');
      expect(result.withdrawnFactualJudgment).toBe(false);
      expect(result.withdrawnFramingJudgment).toBe(false);
      expect(comparison.comparisonStatus).toBe('VERIFIED');
    });

    it('withdraws unsupported factual and framing judgments when comparison evidence is fabricated', () => {
      const context = createEnforcementContext();

      // Fabricated evidence span
      const fabricatedSpan: EvidenceSpan = {
        id: '99999999-9999-4999-8999-999999999999',
        sourceId,
        exactText: 'Fabricated statement that does not exist in SEC filing.',
        startOffset: 0,
        endOffset: 50,
        spanHashSha256: computeSha256('Fabricated statement that does not exist in SEC filing.'),
      };

      const comparison: ClaimSourceComparison = {
        id: comparisonId,
        claimId,
        sourceId,
        matchedSpans: [fabricatedSpan],
        omittedOriginalSpans: [],
        divergenceNotes: 'Relying on fabricated evidence.',
      };

      const targetClaim = context.claims.get(claimId)!;
      expect(targetClaim.factualStatus).toBe('FACTUALLY_ACCURATE');
      expect(targetClaim.framingStatus).toBe('MISLEADING_OMISSION');

      const result = comparisonEnforcer.enforceComparison(comparison, context);

      expect(result.isValid).toBe(false);
      expect(result.comparisonStatus).toBe('UNVERIFIABLE');
      expect(result.withdrawnFactualJudgment).toBe(true);
      expect(result.withdrawnFramingJudgment).toBe(true);

      // Verify that claim judgments were withdrawn to prevent presenting unverified claims as verified
      expect(targetClaim.factualStatus).toBe('UNVERIFIABLE');
      expect(targetClaim.framingStatus).toBe('DECONTEXTUALIZED');
      expect(targetClaim.confidence?.calibratedBand).toBe('VERY_LOW');
      expect(targetClaim.confidence?.auditRationale).toContain('Judgments withdrawn');
    });

    it('withdraws judgments when comparison provides zero evidence spans', () => {
      const context = createEnforcementContext();
      const comparison: ClaimSourceComparison = {
        id: comparisonId,
        claimId,
        sourceId,
        matchedSpans: [],
        omittedOriginalSpans: [],
        divergenceNotes: 'Zero evidence spans provided.',
      };

      const result = comparisonEnforcer.enforceComparison(comparison, context);

      expect(result.isValid).toBe(false);
      expect(result.comparisonStatus).toBe('INSUFFICIENT_EVIDENCE');
      expect(result.withdrawnFactualJudgment).toBe(true);
      expect(result.reasons[0]).toContain('no evidence spans');
    });
  });

  describe('ContextGapEnforcementEngine', () => {
    it('authorizes context gap when original source span is deterministically verified', () => {
      const context = createEnforcementContext();
      const comparisons = new Map<string, ClaimSourceComparison>([
        [
          comparisonId,
          {
            id: comparisonId,
            claimId,
            sourceId,
            matchedSpans: [context.evidenceSpans.get(spanId1)!],
            omittedOriginalSpans: [context.evidenceSpans.get(spanId2)!],
            divergenceNotes: 'Divergence',
          },
        ],
      ]);

      const gap: MissingContextGap = {
        id: gapId,
        claimId,
        comparisonId,
        category: 'MISSING_QUALIFIERS',
        gapDescription: 'Report omitted margin compression caveat from SEC filing.',
        presentedContext: span1Text,
        originalSourceContext: span2Text,
        originalEvidenceSpanId: spanId2,
        severity: 'HIGH',
      };

      const result = gapEnforcer.enforceGap(gap, { ...context, comparisons });

      expect(result.isPublishableAsVerified).toBe(true);
      expect(gap.isVerified).toBe(true);
      expect(gap.enforcementReason).toContain('verified against source snapshot');
    });

    it('rejects publishing context gap when original evidence span fails verification', () => {
      const context = createEnforcementContext();

      // Put an invalid evidence span ID
      const gap: MissingContextGap = {
        id: gapId,
        claimId,
        category: 'CHANGED_DENOMINATORS',
        gapDescription: 'Omitted denominator shift.',
        originalEvidenceSpanId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', // Missing span!
        severity: 'CRITICAL',
      };

      const result = gapEnforcer.enforceGap(gap, context);

      expect(result.isPublishableAsVerified).toBe(false);
      expect(gap.isVerified).toBe(false);
      expect(result.rejectionReasons[0]).toContain('does not exist in stored spans');
    });

    it('rejects context gap referencing non-existent claim', () => {
      const context = createEnforcementContext();
      const gap: MissingContextGap = {
        id: gapId,
        claimId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', // Missing claim
        category: 'OMITTED_TIME_PERIODS',
        gapDescription: 'Omitted period',
        originalEvidenceSpanId: spanId2,
        severity: 'MODERATE',
      };

      const result = gapEnforcer.enforceGap(gap, context);

      expect(result.isPublishableAsVerified).toBe(false);
      expect(result.rejectionReasons.some((r) => r.includes('does not exist'))).toBe(true);
    });

    it('rejects context gap when presented text span fails verification', () => {
      const context = createEnforcementContext();

      // Presented span pointing to nonexistent span
      const gap: MissingContextGap = {
        id: gapId,
        claimId,
        category: 'SELECTIVE_CROPPING',
        gapDescription: 'Cropped chart header',
        presentedSpanRef: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', // Missing presented span
        originalEvidenceSpanId: spanId2,
        severity: 'HIGH',
      };

      const result = gapEnforcer.enforceGap(gap, context);

      expect(result.isPublishableAsVerified).toBe(false);
      expect(result.rejectionReasons.some((r) => r.includes('Presented text span'))).toBe(true);
    });
  });
});
