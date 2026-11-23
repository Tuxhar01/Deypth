import type {
  AtomicClaim,
  ClaimSourceComparison,
  EvidenceSource,
  EvidenceSpan,
  MissingContextGap,
} from '@ghostwriter/core';
import { ContextGapCategorySchema } from '@ghostwriter/core';
import { DeterministicSpanVerifier } from './span-verifier';

export interface ContextGapEnforcementContext {
  claims: Map<string, AtomicClaim>;
  sources: Map<string, EvidenceSource>;
  snapshots: Map<string, string>; // sourceId -> rawContent
  evidenceSpans: Map<string, EvidenceSpan>;
  comparisons?: Map<string, ClaimSourceComparison>;
  spanVerifier?: DeterministicSpanVerifier;
}

export interface ContextGapEnforcementResult {
  gapId: string;
  claimId: string;
  isPublishableAsVerified: boolean;
  rejectionReasons: string[];
}

export class ContextGapEnforcementEngine {
  private verifier: DeterministicSpanVerifier;

  constructor(verifier?: DeterministicSpanVerifier) {
    this.verifier = verifier ?? new DeterministicSpanVerifier();
  }

  enforceGap(
    gap: MissingContextGap,
    context: ContextGapEnforcementContext,
  ): ContextGapEnforcementResult {
    const rejectionReasons: string[] = [];

    // 1. Valid Claim Reference
    const claim = context.claims.get(gap.claimId);
    if (!claim) {
      rejectionReasons.push(`Referenced claim ${gap.claimId} does not exist in state.`);
    }

    // 2. Supported Gap Category
    const categoryResult = ContextGapCategorySchema.safeParse(gap.category);
    if (!categoryResult.success) {
      rejectionReasons.push(`Unsupported or invalid context gap category: ${gap.category}.`);
    }

    // 3. Traceable Comparison Reference (if comparisons provided)
    if (context.comparisons && context.comparisons.size > 0) {
      if (gap.comparisonId) {
        const comp = context.comparisons.get(gap.comparisonId);
        if (!comp) {
          rejectionReasons.push(
            `Referenced comparison ${gap.comparisonId} does not exist in state.`,
          );
        } else if (comp.claimId !== gap.claimId) {
          rejectionReasons.push(
            `Referenced comparison ${gap.comparisonId} is for claim ${comp.claimId}, not ${gap.claimId}.`,
          );
        }
      } else {
        // Trace whether any comparison exists for this claim
        const hasTraceableComp = Array.from(context.comparisons.values()).some(
          (c) => c.claimId === gap.claimId,
        );
        if (!hasTraceableComp) {
          rejectionReasons.push(
            `No traceable claim-source comparison connects claim ${gap.claimId} to evidence.`,
          );
        }
      }
    }

    // 4. Verified Original-Source Span
    const originalSpanId = gap.originalEvidenceSpanId ?? gap.omittedEvidenceSpanId;
    if (!originalSpanId) {
      rejectionReasons.push(
        `Missing originalEvidenceSpanId. Context gaps must resolve to verified original source text.`,
      );
    } else {
      const origSpan = context.evidenceSpans.get(originalSpanId);
      if (!origSpan) {
        rejectionReasons.push(
          `Original evidence span ${originalSpanId} does not exist in stored spans.`,
        );
      } else {
        const source = context.sources.get(origSpan.sourceId);
        const snapshot = context.snapshots.get(origSpan.sourceId);

        if (!source || snapshot === undefined) {
          rejectionReasons.push(
            `Source or snapshot missing for original evidence span ${origSpan.id} (sourceId: ${origSpan.sourceId}).`,
          );
        } else {
          const verifResult = this.verifier.verifySpan(origSpan, snapshot, {
            expectedSnapshotHash: source.snapshotHashSha256,
          });

          const isSuccess =
            verifResult.status === 'EXACT_MATCH_VERIFIED' ||
            verifResult.status === 'NORMALIZED_MATCH_VERIFIED';

          if (!isSuccess) {
            rejectionReasons.push(
              `Original evidence span ${origSpan.id} failed deterministic verification (${verifResult.status}): ${verifResult.auditLog}`,
            );
          }
        }
      }
    }

    // 5. Verified Presented-Text Span
    if (gap.presentedSpanRef) {
      const presSpan = context.evidenceSpans.get(gap.presentedSpanRef);
      if (!presSpan) {
        rejectionReasons.push(
          `Presented text span ${gap.presentedSpanRef} does not exist in stored spans.`,
        );
      } else {
        const presSnapshot = context.snapshots.get(presSpan.sourceId);
        const presSource = context.sources.get(presSpan.sourceId);
        if (presSnapshot && presSource) {
          const presResult = this.verifier.verifySpan(presSpan, presSnapshot, {
            expectedSnapshotHash: presSource.snapshotHashSha256,
          });
          const isPresSuccess =
            presResult.status === 'EXACT_MATCH_VERIFIED' ||
            presResult.status === 'NORMALIZED_MATCH_VERIFIED';
          if (!isPresSuccess) {
            rejectionReasons.push(
              `Presented text span ${presSpan.id} failed verification (${presResult.status}): ${presResult.auditLog}`,
            );
          }
        }
      }
    }

    // 6. Final Evaluation
    const isPublishable = rejectionReasons.length === 0;
    gap.isVerified = isPublishable;
    gap.enforcementReason = isPublishable
      ? 'Context gap verified against source snapshot and circulating claim.'
      : rejectionReasons.join('; ');

    return {
      gapId: gap.id,
      claimId: gap.claimId,
      isPublishableAsVerified: isPublishable,
      rejectionReasons,
    };
  }
}
