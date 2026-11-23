import type {
  AtomicClaim,
  ClaimSourceComparison,
  EvidenceSource,
  EvidenceSpan,
  MissingContextGap,
} from '@ghostwriter/core';
import { ContextGapCategorySchema } from '@ghostwriter/core';
import { computeSha256, DeterministicSpanVerifier } from './span-verifier';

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

    // 3. Original Span Resolution and Verification
    const originalSpanId = gap.originalEvidenceSpanId ?? gap.omittedEvidenceSpanId;
    let origSpan: EvidenceSpan | undefined;
    if (!originalSpanId) {
      rejectionReasons.push(
        'Missing original evidence span reference. Context gaps must resolve to verified original source text.',
      );
    } else {
      origSpan = context.evidenceSpans.get(originalSpanId);
      if (!origSpan) {
        rejectionReasons.push(
          `Original evidence span ${originalSpanId} does not exist in stored spans.`,
        );
      } else {
        const source = context.sources.get(origSpan.sourceId);
        if (!source) {
          rejectionReasons.push(
            `Source ${origSpan.sourceId} does not exist for original evidence span ${origSpan.id}.`,
          );
        }

        const snapshot = context.snapshots.get(origSpan.sourceId);
        if (snapshot === undefined) {
          rejectionReasons.push(
            `Snapshot content missing for original evidence span ${origSpan.id} (sourceId: ${origSpan.sourceId}).`,
          );
        }

        if (source && snapshot !== undefined) {
          const calculatedSnapshotHash = computeSha256(snapshot);
          if (calculatedSnapshotHash.toLowerCase() !== source.snapshotHashSha256.toLowerCase()) {
            rejectionReasons.push(
              `Stored snapshot content hash ${calculatedSnapshotHash} does not match source recorded hash ${source.snapshotHashSha256} for original source ${source.id}.`,
            );
          }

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

    // 4. Presented Span Resolution and Verification (Mandatory for verified publication)
    if (!gap.presentedSpanRef) {
      rejectionReasons.push(
        'Missing presentedSpanRef. Context gaps must reference a verified presented-text span.',
      );
    } else {
      const presSpan = context.evidenceSpans.get(gap.presentedSpanRef);
      if (!presSpan) {
        rejectionReasons.push(
          `Presented text span ${gap.presentedSpanRef} does not exist in stored spans.`,
        );
      } else {
        const presSource = context.sources.get(presSpan.sourceId);
        if (!presSource) {
          rejectionReasons.push(
            `Source ${presSpan.sourceId} does not exist for presented evidence span ${presSpan.id}.`,
          );
        }

        const presSnapshot = context.snapshots.get(presSpan.sourceId);
        if (presSnapshot === undefined) {
          rejectionReasons.push(
            `Snapshot content missing for presented evidence span ${presSpan.id} (sourceId: ${presSpan.sourceId}).`,
          );
        }

        if (presSource && presSnapshot !== undefined) {
          const calculatedPresHash = computeSha256(presSnapshot);
          if (calculatedPresHash.toLowerCase() !== presSource.snapshotHashSha256.toLowerCase()) {
            rejectionReasons.push(
              `Stored snapshot content hash ${calculatedPresHash} does not match source recorded hash ${presSource.snapshotHashSha256} for presented source ${presSource.id}.`,
            );
          }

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

    // 5. Explicit Comparison Linkage and Verification
    if (!gap.comparisonId) {
      rejectionReasons.push(
        'Missing comparisonId. Context gaps must link to an explicit verified claim-source comparison.',
      );
    } else if (!context.comparisons) {
      rejectionReasons.push(
        'Comparison map is missing from context. Context gaps require an explicit comparison map.',
      );
    } else if (context.comparisons.size === 0) {
      rejectionReasons.push(
        'Comparison map is empty. Context gaps require an explicit comparison in state.',
      );
    } else {
      const comp = context.comparisons.get(gap.comparisonId);
      if (!comp) {
        rejectionReasons.push(`Referenced comparison ${gap.comparisonId} does not exist in state.`);
      } else {
        // Comparison must belong to the exact same claim
        if (comp.claimId !== gap.claimId) {
          rejectionReasons.push(
            `Referenced comparison ${gap.comparisonId} is for claim ${comp.claimId}, not claim ${gap.claimId}.`,
          );
        }

        // Comparison must associate with the appropriate original source
        if (origSpan && comp.sourceId !== origSpan.sourceId) {
          rejectionReasons.push(
            `Referenced comparison ${gap.comparisonId} source (${comp.sourceId}) does not match original span source (${origSpan.sourceId}).`,
          );
        }

        // Comparison must have passed its required verification checks
        if (comp.comparisonStatus !== 'VERIFIED') {
          rejectionReasons.push(
            `Referenced comparison ${gap.comparisonId} has not passed verification (status: ${comp.comparisonStatus ?? 'UNVERIFIED'}).`,
          );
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
