import { z } from 'zod';

/**
 * The 10 canonical stages of the Ghostwriter investigation pipeline.
 */
export const PipelineStageNameSchema = z.enum([
  'INPUT_INGESTION',
  'CLAIM_EXTRACTION',
  'CLAIM_RELATIONSHIP_ANALYSIS',
  'SOURCE_DISCOVERY',
  'EVIDENCE_COLLECTION',
  'SOURCE_QUALITY_ANALYSIS',
  'CLAIM_SOURCE_COMPARISON',
  'MISSING_CONTEXT_DETECTION',
  'DETERMINISTIC_VERIFICATION',
  'STATEMENT_FRAMING_SYNTHESIS',
  'REPORT_RECONSTRUCTION',
]);

export type PipelineStageName = z.infer<typeof PipelineStageNameSchema>;

/**
 * Execution status for individual pipeline stages and overall runs.
 */
export const StageStatusSchema = z.enum(['PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'SKIPPED']);

export type StageStatus = z.infer<typeof StageStatusSchema>;

/**
 * Structured failure reporting for resumable and fault-tolerant pipeline execution.
 */
export const PipelineErrorSchema = z.object({
  stage: PipelineStageNameSchema,
  errorCode: z.string().min(1),
  errorMessage: z.string().min(1),
  isRetryable: z.boolean(),
  occurredAt: z.string().datetime(),
  contextDetails: z.record(z.string(), z.unknown()).optional(),
});

export type PipelineError = z.infer<typeof PipelineErrorSchema>;

/**
 * Execution record for a single pipeline stage.
 */
export const StageExecutionRecordSchema = z.object({
  stage: PipelineStageNameSchema,
  status: StageStatusSchema,
  startedAt: z.string().datetime().optional(),
  completedAt: z.string().datetime().optional(),
  error: PipelineErrorSchema.optional(),
  outputRef: z.string().optional(),
});

export type StageExecutionRecord = z.infer<typeof StageExecutionRecordSchema>;

/**
 * Top-level execution state of an investigation pipeline run.
 */
export const PipelineRunSchema = z.object({
  id: z.string().uuid(),
  investigationId: z.string().uuid(),
  currentStage: PipelineStageNameSchema.optional(),
  stageHistory: z.array(StageExecutionRecordSchema).default([]),
  isCompleted: z.boolean().default(false),
  hasFailed: z.boolean().default(false),
  fatalError: PipelineErrorSchema.optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type PipelineRun = z.infer<typeof PipelineRunSchema>;
