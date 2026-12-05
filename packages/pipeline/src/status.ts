import type { ClaimUncertaintyCode, TechnicalNotice } from '@ghostwriter/core';
import { hasStatusDrivingNotice } from './technical-notices';

export type InvestigationOutcomeStatus =
  'COMPLETED' | 'INSUFFICIENT_EVIDENCE' | 'EVALUATION_INCOMPLETE' | 'PARTIAL_FAILURE' | 'FAILED';

export interface InvestigationStatusInput {
  pipelineHasFailed: boolean;
  failedComparisons: number;
  successfulComparisons: number;
  /** Completed comparisons, or evaluated source count when metrics are unavailable. */
  completedComparisons: number;
  sourceCount: number;
  hasSufficientEvidence: boolean;
  verifiedCitationCount: number;
  technicalNotices: TechnicalNotice[];
  /**
   * Claims whose evidence was not evaluated for an internal or technical reason (request budget,
   * time reserve, provider). See countUnevaluatedClaims. Defaults to 0 for older callers.
   */
  unevaluatedClaimCount?: number;
}

/**
 * Claim-level reasons that mean the claim's available evidence was never evaluated. They are not
 * the same as evidence that was evaluated and found insufficient, tangential or conflicting.
 */
export const UNEVALUATED_CLAIM_REASON_CODES: ReadonlySet<ClaimUncertaintyCode> = new Set([
  'EVIDENCE_NOT_EVALUATED_BUDGET',
  'EVIDENCE_NOT_EVALUATED_DEADLINE',
  'EVIDENCE_NOT_EVALUATED_PROVIDER',
]);

export function countUnevaluatedClaims(
  claims: ReadonlyArray<{ uncertaintyReasons?: ReadonlyArray<{ code: ClaimUncertaintyCode }> }>,
): number {
  return claims.filter((c) =>
    (c.uncertaintyReasons ?? []).some((r) => UNEVALUATED_CLAIM_REASON_CODES.has(r.code)),
  ).length;
}

/**
 * Single derivation of the overall status. The web API and telemetry both use it so the final
 * status cannot disagree between them.
 */
export function deriveInvestigationStatus(
  input: InvestigationStatusInput,
): InvestigationOutcomeStatus {
  if (input.pipelineHasFailed) return 'FAILED';
  if (input.failedComparisons > 0 && input.successfulComparisons > 0) return 'PARTIAL_FAILURE';
  if (input.completedComparisons === 0 && input.sourceCount > 0) return 'EVALUATION_INCOMPLETE';
  if (!input.hasSufficientEvidence || input.verifiedCitationCount === 0) {
    return 'INSUFFICIENT_EVIDENCE';
  }
  // A technically incomplete run is never presented as a clean, exhaustive completion.
  if (hasStatusDrivingNotice(input.technicalNotices)) return 'PARTIAL_FAILURE';
  // Reservation skips are informational notices, but they can leave a claim with no evaluated
  // evidence at all. A run in which some claim was never evaluated is not a clean completion.
  if ((input.unevaluatedClaimCount ?? 0) > 0) return 'EVALUATION_INCOMPLETE';
  return 'COMPLETED';
}
