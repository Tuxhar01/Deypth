import { z } from 'zod';

/**
 * Calibrated confidence bands representing statistically calibrated uncertainty.
 * Distinct from raw model self-reported scores.
 */
export const CalibratedConfidenceBandSchema = z.enum([
  'VERY_LOW',
  'LOW',
  'MEDIUM',
  'HIGH',
  'VERY_HIGH',
]);

export type CalibratedConfidenceBand = z.infer<typeof CalibratedConfidenceBandSchema>;

/**
 * Explicit calibration lifecycle status.
 * Prevents treating uncalibrated or raw heuristic estimations as calibrated.
 */
export const CalibrationStatusSchema = z.enum([
  'UNCALIBRATED',
  'HEURISTICALLY_ESTIMATED',
  'EMPIRICALLY_CALIBRATED',
]);

export type CalibrationStatus = z.infer<typeof CalibrationStatusSchema>;

/**
 * Rigorous confidence assessment structure.
 * Isolates raw model scores (internal audit only) from calibrated confidence bands.
 */
export const ConfidenceAssessmentSchema = z.object({
  /**
   * Raw model score if reported (0.0 to 1.0).
   * STRICTLY for internal auditing and logging; must never be surfaced as calibrated confidence.
   */
  rawModelScore: z.number().min(0).max(1).optional(),

  /**
   * Objective evidence quality score (0.0 to 1.0) derived from source tier,
   * corroboration count, and verification status.
   */
  evidenceQualityScore: z.number().min(0).max(1).optional(),

  /**
   * Calibrated confidence band. Defaults to 'LOW' in uncalibrated states.
   */
  calibratedBand: CalibratedConfidenceBandSchema.default('LOW'),

  /**
   * Status of calibration. Defaults to 'UNCALIBRATED' until empirical validation occurs.
   */
  calibrationStatus: CalibrationStatusSchema.default('UNCALIBRATED'),

  /**
   * Audit log explaining the confidence rationale, limitations, and empirical basis.
   */
  auditRationale: z.string().min(1),
});

export type ConfidenceAssessment = z.infer<typeof ConfidenceAssessmentSchema>;
