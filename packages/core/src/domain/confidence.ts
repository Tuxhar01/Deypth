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
 * Calibrated confidence is unavailable when the assessment is uncalibrated.
 */
export const ConfidenceAssessmentSchema = z
  .object({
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
     * Calibrated confidence band.
     * Unavailable (undefined/null) when calibrationStatus is UNCALIBRATED.
     * May only be populated when calibrationStatus is EMPIRICALLY_CALIBRATED.
     */
    calibratedBand: CalibratedConfidenceBandSchema.nullable().optional(),

    /**
     * Status of calibration. Defaults to 'UNCALIBRATED' until empirical validation occurs.
     */
    calibrationStatus: CalibrationStatusSchema.default('UNCALIBRATED'),

    /**
     * Audit log explaining the confidence rationale, limitations, and empirical basis.
     */
    auditRationale: z.string().min(1),
  })
  .refine(
    (conf) => {
      // Calibrated band may ONLY be populated if empirical calibration is established
      if (conf.calibratedBand !== undefined && conf.calibratedBand !== null) {
        return conf.calibrationStatus === 'EMPIRICALLY_CALIBRATED';
      }
      return true;
    },
    {
      message:
        'calibratedBand may only be populated when calibrationStatus is EMPIRICALLY_CALIBRATED. Uncalibrated or heuristic assessments cannot assert a calibrated band.',
    },
  );

export type ConfidenceAssessment = z.infer<typeof ConfidenceAssessmentSchema>;
