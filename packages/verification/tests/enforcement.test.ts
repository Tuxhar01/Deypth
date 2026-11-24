import { describe, expect, it } from 'vitest';
import {
  ClaimSourceComparisonSchema,
  type AtomicClaim,
  type ClaimSourceComparison,
  type EvidenceSource,
  type EvidenceSpan,
  type MissingContextGap,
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
  const sourceId2 = '22222222-2222-4222-8222-222222222223';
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
            calibrationStatus: 'EMPIRICALLY_CALIBRATED',
            auditRationale: 'Initial empirical judgment',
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

    it('withdraws unsupported factual and framing judgments to neutral status and uncalibrated confidence when evidence is fabricated', () => {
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

      // Verify that framing resets to neutral UNDETERMINED, factual resets to UNVERIFIABLE,
      // and calibratedBand is cleared (undefined) while calibrationStatus is UNCALIBRATED.
      expect(targetClaim.factualStatus).toBe('UNVERIFIABLE');
      expect(targetClaim.framingStatus).toBe('UNDETERMINED');
      expect(targetClaim.confidence?.calibratedBand).toBeUndefined();
      expect(targetClaim.confidence?.calibrationStatus).toBe('UNCALIBRATED');
      expect(targetClaim.confidence?.auditRationale).toContain('Judgments withdrawn');
    });

    it('rejects comparison containing cross-source evidence span even with identical text', () => {
      const context = createEnforcementContext();

      // Register second source with identical text
      context.sources.set(sourceId2, {
        id: sourceId2,
        url: 'https://mirror.sec.gov/sample',
        title: 'Mirror SEC Filings',
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: snapshotHash,
        trustTier: 'SECONDARY_REPORTING',
      });
      context.snapshots.set(sourceId2, snapshotContent);

      // Create span originating from sourceId2
      const crossSourceSpan: EvidenceSpan = {
        id: '88888888-8888-4888-8888-888888888888',
        sourceId: sourceId2, // Belongs to sourceId2!
        exactText: span1Text,
        startOffset: span1Start,
        endOffset: span1End,
        spanHashSha256: computeSha256(span1Text),
      };

      // Comparison is for sourceId, but includes span from sourceId2
      const comparison: ClaimSourceComparison = {
        id: comparisonId,
        claimId,
        sourceId,
        matchedSpans: [crossSourceSpan],
        omittedOriginalSpans: [],
        divergenceNotes: 'Testing cross-source span rejection.',
      };

      const result = comparisonEnforcer.enforceComparison(comparison, context);

      expect(result.isValid).toBe(false);
      expect(result.comparisonStatus).toBe('UNVERIFIABLE');
      expect(
        result.reasons.some((r) => r.includes('Cross-source evidence spans are rejected')),
      ).toBe(true);
      expect(result.withdrawnFramingJudgment).toBe(true);
    });

    it('rejects comparison when source snapshot hash does not match source recorded hash', () => {
      const context = createEnforcementContext();
      // Tamper with snapshot content
      context.snapshots.set(sourceId, 'Tampered snapshot content');

      const comparison: ClaimSourceComparison = {
        id: comparisonId,
        claimId,
        sourceId,
        matchedSpans: [context.evidenceSpans.get(spanId1)!],
        omittedOriginalSpans: [],
        divergenceNotes: 'Snapshot tampered.',
      };

      const result = comparisonEnforcer.enforceComparison(comparison, context);

      expect(result.isValid).toBe(false);
      expect(result.comparisonStatus).toBe('UNVERIFIABLE');
      expect(result.reasons.some((r) => r.includes('does not match source recorded hash'))).toBe(
        true,
      );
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
    function createValidGapContext() {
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
            comparisonStatus: 'VERIFIED',
          },
        ],
      ]);

      const gap: MissingContextGap = {
        id: gapId,
        claimId,
        comparisonId,
        category: 'MISSING_QUALIFIERS',
        gapDescription: 'Report omitted margin compression caveat from SEC filing.',
        presentedSpanRef: spanId1,
        presentedContext: span1Text,
        originalSourceContext: span2Text,
        originalEvidenceSpanId: spanId2,
        severity: 'HIGH',
      };

      return { context, comparisons, gap };
    }

    it('authorizes valid complete context gap passing enforcement', () => {
      const { context, comparisons, gap } = createValidGapContext();

      const result = gapEnforcer.enforceGap(gap, { ...context, comparisons });

      expect(result.isPublishableAsVerified).toBe(true);
      expect(gap.isVerified).toBe(true);
      expect(gap.enforcementReason).toContain('verified against source snapshot');
      expect(result.rejectionReasons).toHaveLength(0);
    });

    it('rejects context gap when presentedSpanRef is missing', () => {
      const { context, comparisons, gap } = createValidGapContext();
      delete gap.presentedSpanRef;

      const result = gapEnforcer.enforceGap(gap, { ...context, comparisons });

      expect(result.isPublishableAsVerified).toBe(false);
      expect(result.rejectionReasons.some((r) => r.includes('Missing presentedSpanRef'))).toBe(
        true,
      );
    });

    it('rejects context gap when presented span source is missing', () => {
      const { context, comparisons, gap } = createValidGapContext();
      // Remove source of presented span
      context.sources.delete(sourceId);

      const result = gapEnforcer.enforceGap(gap, { ...context, comparisons });

      expect(result.isPublishableAsVerified).toBe(false);
      expect(
        result.rejectionReasons.some((r) => r.includes('Source') && r.includes('does not exist')),
      ).toBe(true);
    });

    it('rejects context gap when presented snapshot is missing', () => {
      const { context, comparisons, gap } = createValidGapContext();
      // Remove snapshot of presented span
      context.snapshots.delete(sourceId);

      const result = gapEnforcer.enforceGap(gap, { ...context, comparisons });

      expect(result.isPublishableAsVerified).toBe(false);
      expect(result.rejectionReasons.some((r) => r.includes('Snapshot content missing'))).toBe(
        true,
      );
    });

    it('rejects context gap when comparison map is missing from context', () => {
      const { context, gap } = createValidGapContext();

      const result = gapEnforcer.enforceGap(gap, { ...context, comparisons: undefined });

      expect(result.isPublishableAsVerified).toBe(false);
      expect(result.rejectionReasons.some((r) => r.includes('Comparison map is missing'))).toBe(
        true,
      );
    });

    it('rejects context gap when comparison map is empty', () => {
      const { context, gap } = createValidGapContext();

      const result = gapEnforcer.enforceGap(gap, { ...context, comparisons: new Map() });

      expect(result.isPublishableAsVerified).toBe(false);
      expect(result.rejectionReasons.some((r) => r.includes('Comparison map is empty'))).toBe(true);
    });

    it('rejects context gap when comparisonId is missing from gap', () => {
      const { context, comparisons, gap } = createValidGapContext();
      delete gap.comparisonId;

      const result = gapEnforcer.enforceGap(gap, { ...context, comparisons });

      expect(result.isPublishableAsVerified).toBe(false);
      expect(result.rejectionReasons.some((r) => r.includes('Missing comparisonId'))).toBe(true);
    });

    it('rejects context gap when comparison is linked to wrong claim', () => {
      const { context, comparisons, gap } = createValidGapContext();
      // Alter comparison's claimId
      comparisons.get(comparisonId)!.claimId = '77777777-7777-4777-8777-777777777777';

      const result = gapEnforcer.enforceGap(gap, { ...context, comparisons });

      expect(result.isPublishableAsVerified).toBe(false);
      expect(
        result.rejectionReasons.some((r) => r.includes('is for claim') && r.includes('not claim')),
      ).toBe(true);
    });

    it('rejects context gap when comparison is linked to wrong source', () => {
      const { context, comparisons, gap } = createValidGapContext();
      // Alter comparison's sourceId
      comparisons.get(comparisonId)!.sourceId = sourceId2;

      const result = gapEnforcer.enforceGap(gap, { ...context, comparisons });

      expect(result.isPublishableAsVerified).toBe(false);
      expect(
        result.rejectionReasons.some((r) => r.includes('does not match original span source')),
      ).toBe(true);
    });

    it('rejects context gap when comparison has not passed verification', () => {
      const { context, comparisons, gap } = createValidGapContext();
      comparisons.get(comparisonId)!.comparisonStatus = 'UNVERIFIABLE';

      const result = gapEnforcer.enforceGap(gap, { ...context, comparisons });

      expect(result.isPublishableAsVerified).toBe(false);
      expect(result.rejectionReasons.some((r) => r.includes('has not passed verification'))).toBe(
        true,
      );
    });

    it('rejects publishing context gap when original evidence span fails verification', () => {
      const { context, comparisons } = createValidGapContext();

      const gap: MissingContextGap = {
        id: gapId,
        claimId,
        comparisonId,
        category: 'CHANGED_DENOMINATORS',
        gapDescription: 'Omitted denominator shift.',
        presentedSpanRef: spanId1,
        originalEvidenceSpanId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', // Missing span!
        severity: 'CRITICAL',
      };

      const result = gapEnforcer.enforceGap(gap, { ...context, comparisons });

      expect(result.isPublishableAsVerified).toBe(false);
      expect(gap.isVerified).toBe(false);
      expect(result.rejectionReasons[0]).toContain('does not exist in stored spans');
    });

    it('rejects context gap referencing non-existent claim', () => {
      const { context, comparisons } = createValidGapContext();
      const gap: MissingContextGap = {
        id: gapId,
        claimId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', // Missing claim
        comparisonId,
        category: 'OMITTED_TIME_PERIODS',
        gapDescription: 'Omitted period',
        presentedSpanRef: spanId1,
        originalEvidenceSpanId: spanId2,
        severity: 'MODERATE',
      };

      const result = gapEnforcer.enforceGap(gap, { ...context, comparisons });

      expect(result.isPublishableAsVerified).toBe(false);
      expect(result.rejectionReasons.some((r) => r.includes('does not exist'))).toBe(true);
    });

    it('rejects context gap when presented text span fails verification', () => {
      const { context, comparisons } = createValidGapContext();

      const gap: MissingContextGap = {
        id: gapId,
        claimId,
        comparisonId,
        category: 'SELECTIVE_CROPPING',
        gapDescription: 'Cropped chart header',
        presentedSpanRef: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', // Missing presented span
        originalEvidenceSpanId: spanId2,
        severity: 'HIGH',
      };

      const result = gapEnforcer.enforceGap(gap, { ...context, comparisons });

      expect(result.isPublishableAsVerified).toBe(false);
      expect(result.rejectionReasons.some((r) => r.includes('Presented text span'))).toBe(true);
    });
  });

  describe('Phase 2B.1: Semantic Stance Enforcement & Legacy Schema Defaults', () => {
    function createValidComparison() {
      const context = createEnforcementContext();
      const validComparison: ClaimSourceComparison = {
        id: comparisonId,
        claimId,
        sourceId,
        matchedSpans: [context.evidenceSpans.get(spanId1)!],
        omittedOriginalSpans: [context.evidenceSpans.get(spanId2)!],
        divergenceNotes: 'Revenues reported without accompanying margin compression.',
      };
      return { context, validComparison };
    }

    it('unconditionally resets semanticStance to INSUFFICIENT on snapshot hash mismatch even if previously SUPPORTS', () => {
      const { context, validComparison } = createValidComparison();
      validComparison.semanticStance = 'SUPPORTS';

      // Corrupt recorded snapshot hash
      const source = context.sources.get(sourceId)!;
      source.snapshotHashSha256 =
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

      const result = comparisonEnforcer.enforceComparison(validComparison, context);

      expect(result.isValid).toBe(false);
      expect(validComparison.comparisonStatus).toBe('UNVERIFIABLE');
      expect(validComparison.semanticStance).toBe('INSUFFICIENT');
    });

    it('unconditionally resets semanticStance to INSUFFICIENT on invalid span offsets even if previously CONTRADICTS', () => {
      const { context, validComparison } = createValidComparison();
      validComparison.semanticStance = 'CONTRADICTS';

      // Corrupt matched span offsets
      validComparison.matchedSpans[0]!.startOffset = 9999;
      validComparison.matchedSpans[0]!.endOffset = 10050;

      const result = comparisonEnforcer.enforceComparison(validComparison, context);

      expect(result.isValid).toBe(false);
      expect(validComparison.comparisonStatus).toBe('UNVERIFIABLE');
      expect(validComparison.semanticStance).toBe('INSUFFICIENT');
    });

    it('unconditionally sets semanticStance to INSUFFICIENT on missing source even when previously undefined (legacy)', () => {
      const { context, validComparison } = createValidComparison();
      // Simulating a legacy comparison without semanticStance
      delete (validComparison as Record<string, unknown>)['semanticStance'];
      expect(validComparison.semanticStance).toBeUndefined();

      // Point comparison to non-existent source
      validComparison.sourceId = '99999999-9999-4999-8999-999999999999';

      const result = comparisonEnforcer.enforceComparison(validComparison, context);

      expect(result.isValid).toBe(false);
      expect(validComparison.comparisonStatus).toBe('UNVERIFIABLE');
      expect(validComparison.semanticStance).toBe('INSUFFICIENT');
    });

    it('unconditionally sets semanticStance to INSUFFICIENT on zero evidence spans even when previously undefined', () => {
      const { context, validComparison } = createValidComparison();
      delete (validComparison as Record<string, unknown>)['semanticStance'];
      validComparison.matchedSpans = [];
      validComparison.omittedOriginalSpans = [];

      const result = comparisonEnforcer.enforceComparison(validComparison, context);

      expect(result.isValid).toBe(false);
      expect(validComparison.comparisonStatus).toBe('INSUFFICIENT_EVIDENCE');
      expect(validComparison.semanticStance).toBe('INSUFFICIENT');
    });

    it('normalizes legacy comparison with absent semanticStance to INSUFFICIENT during enforcement', () => {
      const rawLegacyComparison = {
        id: crypto.randomUUID(),
        claimId,
        sourceId,
        matchedSpans: [],
        omittedOriginalSpans: [],
        divergenceNotes: 'Legacy comparison record.',
      };

      const parsed = ClaimSourceComparisonSchema.parse(rawLegacyComparison);
      const { context } = createValidComparison();
      comparisonEnforcer.enforceComparison(parsed, context);
      expect(parsed.semanticStance).toBe('INSUFFICIENT');
    });

    it('defaults semanticStance to INSUFFICIENT on successful enforcement if semanticStance was undefined', () => {
      const { context, validComparison } = createValidComparison();
      delete (validComparison as Record<string, unknown>)['semanticStance'];

      const result = comparisonEnforcer.enforceComparison(validComparison, context);

      expect(result.isValid).toBe(true);
      expect(validComparison.comparisonStatus).toBe('VERIFIED');
      expect(validComparison.semanticStance).toBe('INSUFFICIENT');
    });
  });
});
