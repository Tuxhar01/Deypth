import {
  extractFramingMetadata,
  type AtomicClaim,
  type EvidenceSource,
  type EvidenceSpan,
  type IMissingContextDetector,
  type MissingContextDetectionInput,
  type MissingContextDetectionOutput,
  type MissingContextGap,
} from '@ghostwriter/core';

export class MissingContextDetectionStage implements IMissingContextDetector {
  async executeStage(input: MissingContextDetectionInput): Promise<MissingContextDetectionOutput> {
    const contextGaps: MissingContextGap[] = [];

    for (const comp of input.comparisons) {
      if (comp.omittedOriginalSpans.length > 0 && comp.matchedSpans.length > 0) {
        const presentedSpan = comp.matchedSpans[0]!;
        const originalSpan = comp.omittedOriginalSpans[0]!;

        // Resolve typed framing metadata (falling back safely to legacy extraction)
        const framing = comp.framingMetadata ?? extractFramingMetadata(comp);

        // Only create a missing context gap if a material omission was indicated
        if (framing && !framing.hasMaterialOmission) {
          continue;
        }

        let category: MissingContextGap['category'] = 'MISSING_QUALIFIERS';
        const proposed = framing?.proposedFraming;

        if (
          proposed === 'OMITTED_TIME_PERIODS' ||
          comp.divergenceNotes.includes('[FRAMING:OMITTED_TIME_PERIODS]')
        ) {
          category = 'OMITTED_TIME_PERIODS';
        } else if (
          proposed === 'CHANGED_DENOMINATORS' ||
          proposed === 'DISTORTED_DENOMINATOR' ||
          comp.divergenceNotes.includes('[FRAMING:CHANGED_DENOMINATORS]') ||
          comp.divergenceNotes.includes('[FRAMING:DISTORTED_DENOMINATOR]')
        ) {
          category = 'CHANGED_DENOMINATORS';
        } else if (
          proposed === 'SELECTIVE_CROPPING' ||
          comp.divergenceNotes.includes('[FRAMING:SELECTIVE_CROPPING]')
        ) {
          category = 'SELECTIVE_CROPPING';
        } else if (
          proposed === 'DECONTEXTUALIZED' ||
          proposed === 'MISSING_SURROUNDING_TEXT' ||
          comp.divergenceNotes.includes('[FRAMING:DECONTEXTUALIZED]') ||
          comp.divergenceNotes.includes('[FRAMING:MISSING_SURROUNDING_TEXT]')
        ) {
          category = 'MISSING_SURROUNDING_TEXT';
        }

        // Extract clean material omission explanation from typed metadata, falling back to regex or notes
        let gapDescription = framing?.omissionExplanation;
        if (!gapDescription) {
          const materialMatch = comp.divergenceNotes.match(/\[MATERIAL_OMISSION:\s*([^\]]+)\]/);
          if (materialMatch && materialMatch[1]) {
            gapDescription = materialMatch[1].trim();
          } else {
            gapDescription = comp.divergenceNotes;
          }
        }

        const gap: MissingContextGap = {
          id: crypto.randomUUID(),
          claimId: comp.claimId,
          comparisonId: comp.id,
          category,
          gapDescription,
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
