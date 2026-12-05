import type { TechnicalNotice } from '@ghostwriter/core';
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
  return 'COMPLETED';
}
