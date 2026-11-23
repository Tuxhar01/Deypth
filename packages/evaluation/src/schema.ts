import { z } from 'zod';
import { ContextGapCategorySchema } from '@ghostwriter/core';

export const EvaluationBenchmarkCaseSchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1),
  circulatingContent: z.string().min(1),
  originalSourceContent: z.string().min(1),
  sourceUrl: z.string().url(),
  expectedCategories: z.array(ContextGapCategorySchema).min(1),
  groundTruthMissingContext: z.string().min(1),
  expectedEvidenceSpans: z.array(
    z.object({
      exactText: z.string().min(1),
      startOffset: z.number().int().nonnegative(),
      endOffset: z.number().int().positive(),
    }),
  ),
  notes: z.string().optional(),
});

export type EvaluationBenchmarkCase = z.infer<typeof EvaluationBenchmarkCaseSchema>;

export interface IEvaluationHarnessMetrics {
  totalCases: number;
  gapDetectionPrecision: number;
  gapDetectionRecall: number;
  exactSpanVerificationRate: number;
  falsePositiveRate: number;
}
