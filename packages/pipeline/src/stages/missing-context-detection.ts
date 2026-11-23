import type {
  AtomicClaim,
  EvidenceSource,
  EvidenceSpan,
  IMissingContextDetector,
  MissingContextDetectionInput,
  MissingContextDetectionOutput,
  MissingContextGap,
} from '@ghostwriter/core';

export class MissingContextDetectionStage implements IMissingContextDetector {
  async executeStage(input: MissingContextDetectionInput): Promise<MissingContextDetectionOutput> {
    const contextGaps: MissingContextGap[] = [];

    for (const comp of input.comparisons) {
      if (comp.omittedOriginalSpans.length > 0 && comp.matchedSpans.length > 0) {
        const presentedSpan = comp.matchedSpans[0]!;
        const originalSpan = comp.omittedOriginalSpans[0]!;

        const gap: MissingContextGap = {
          id: crypto.randomUUID(),
          claimId: comp.claimId,
          comparisonId: comp.id,
          category: 'MISSING_QUALIFIERS',
          gapDescription: comp.divergenceNotes,
          presentedSpanRef: presentedSpan.id,
          originalEvidenceSpanId: originalSpan.id,
          presentedContext: presentedSpan.exactText,
          originalSourceContext: originalSpan.exactText,
          severity: 'HIGH',
          isVerified: false, // Remains false until certified through context gap enforcer
          origin: 'MODEL_GENERATED',
        };

        contextGaps.push(gap);
      }
    }

    return { contextGaps };
  }

  async detectGaps(
    _claim: AtomicClaim,
    _sources: EvidenceSource[],
    _spans: EvidenceSpan[],
  ): Promise<MissingContextGap[]> {
    return [];
  }
}
