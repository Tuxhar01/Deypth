import {
  PipelineRunSchema,
  StageExecutionRecordSchema,
  type PipelineRun,
  type PipelineStageName,
  type StageExecutionRecord,
} from '@ghostwriter/core';
import type { IDatabaseSession } from '../client';
import type { IPipelineRunRepository } from './interfaces';

interface PipelineRunDbRow {
  id: string;
  investigation_id: string;
  current_stage: string;
  is_completed: boolean;
  has_failed: boolean;
  error_details: unknown;
  created_at: string;
  updated_at: string;
}

interface PipelineStageDbRow {
  stage_name: string;
  status: string;
  started_at: string | null;
  completed_at: string | null;
  error_message: string | null;
  stage_metadata: unknown;
}

export class PgPipelineRunRepository implements IPipelineRunRepository {
  private session: IDatabaseSession;

  constructor(session: IDatabaseSession) {
    this.session = session;
  }

  async createRun(run: PipelineRun): Promise<void> {
    const validated = PipelineRunSchema.parse(run);
    await this.session.query(
      `INSERT INTO pipeline_runs (
         id, investigation_id, current_stage, is_completed, has_failed,
         error_details, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO UPDATE SET
         current_stage = EXCLUDED.current_stage,
         is_completed = EXCLUDED.is_completed,
         has_failed = EXCLUDED.has_failed,
         error_details = EXCLUDED.error_details,
         updated_at = NOW();`,
      [
        validated.id,
        validated.investigationId,
        validated.currentStage ?? 'INPUT_INGESTION',
        validated.isCompleted ?? false,
        validated.hasFailed ?? false,
        validated.fatalError ? JSON.stringify(validated.fatalError) : null,
        new Date(validated.createdAt).toISOString(),
        new Date(validated.updatedAt).toISOString(),
      ],
    );

    // Persist any initial stage history
    if (validated.stageHistory && validated.stageHistory.length > 0) {
      for (const stage of validated.stageHistory) {
        await this.recordStageExecution(validated.id, stage);
      }
    }
  }

  async findRunById(id: string): Promise<PipelineRun | null> {
    const res = await this.session.query<PipelineRunDbRow>(
      `SELECT id, investigation_id, current_stage, is_completed, has_failed,
              error_details, created_at, updated_at
       FROM pipeline_runs WHERE id = $1;`,
      [id],
    );

    const row = res.rows[0];
    if (!row) return null;

    const stageHistory = await this.getStageHistory(id);

    const fatalErr =
      row.error_details && typeof row.error_details === 'string'
        ? JSON.parse(row.error_details)
        : (row.error_details ?? undefined);

    return PipelineRunSchema.parse({
      id: row.id,
      investigationId: row.investigation_id,
      currentStage: row.current_stage as PipelineStageName,
      stageHistory,
      isCompleted: row.is_completed,
      hasFailed: row.has_failed,
      fatalError: fatalErr,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    });
  }

  async findRunsByInvestigationId(investigationId: string): Promise<PipelineRun[]> {
    const res = await this.session.query<PipelineRunDbRow>(
      `SELECT id, investigation_id, current_stage, is_completed, has_failed,
              error_details, created_at, updated_at
       FROM pipeline_runs WHERE investigation_id = $1 ORDER BY created_at DESC;`,
      [investigationId],
    );

    const runs: PipelineRun[] = [];
    for (const row of res.rows) {
      const stageHistory = await this.getStageHistory(row.id);
      const fatalErr =
        row.error_details && typeof row.error_details === 'string'
          ? JSON.parse(row.error_details)
          : (row.error_details ?? undefined);

      runs.push(
        PipelineRunSchema.parse({
          id: row.id,
          investigationId: row.investigation_id,
          currentStage: row.current_stage as PipelineStageName,
          stageHistory,
          isCompleted: row.is_completed,
          hasFailed: row.has_failed,
          fatalError: fatalErr,
          createdAt: new Date(row.created_at).toISOString(),
          updatedAt: new Date(row.updated_at).toISOString(),
        }),
      );
    }

    return runs;
  }

  async updateRunStage(
    runId: string,
    currentStage: PipelineStageName,
    isCompleted = false,
    hasFailed = false,
    errorDetails?: unknown,
  ): Promise<void> {
    await this.session.query(
      `UPDATE pipeline_runs
       SET current_stage = $2,
           is_completed = $3,
           has_failed = $4,
           error_details = $5,
           updated_at = NOW()
       WHERE id = $1;`,
      [
        runId,
        currentStage,
        isCompleted,
        hasFailed,
        errorDetails ? JSON.stringify(errorDetails) : null,
      ],
    );
  }

  async recordStageExecution(runId: string, stage: StageExecutionRecord): Promise<void> {
    const validated = StageExecutionRecordSchema.parse(stage);
    const stageId = crypto.randomUUID();

    await this.session.query(
      `INSERT INTO pipeline_stages (
         id, pipeline_run_id, stage_name, status, started_at, completed_at, error_message, stage_metadata
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (pipeline_run_id, stage_name) DO UPDATE SET
         status = EXCLUDED.status,
         started_at = COALESCE(pipeline_stages.started_at, EXCLUDED.started_at),
         completed_at = EXCLUDED.completed_at,
         error_message = EXCLUDED.error_message,
         stage_metadata = EXCLUDED.stage_metadata;`,
      [
        stageId,
        runId,
        validated.stage,
        validated.status,
        validated.startedAt
          ? new Date(validated.startedAt).toISOString()
          : new Date().toISOString(),
        validated.completedAt ? new Date(validated.completedAt).toISOString() : null,
        validated.error?.errorMessage ?? null,
        JSON.stringify({
          error: validated.error ?? null,
          outputRef: validated.outputRef ?? null,
        }),
      ],
    );
  }

  async getStageHistory(runId: string): Promise<StageExecutionRecord[]> {
    const res = await this.session.query<PipelineStageDbRow>(
      `SELECT stage_name, status, started_at, completed_at, error_message, stage_metadata
       FROM pipeline_stages WHERE pipeline_run_id = $1 ORDER BY started_at ASC;`,
      [runId],
    );

    return res.rows.map((row) => {
      const meta =
        row.stage_metadata && typeof row.stage_metadata === 'string'
          ? JSON.parse(row.stage_metadata)
          : (row.stage_metadata ?? {});

      const stageObj: Record<string, unknown> = {
        stage: row.stage_name,
        status: row.status,
        startedAt: row.started_at ? new Date(row.started_at).toISOString() : undefined,
        completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : undefined,
      };

      if (meta.error) {
        stageObj['error'] = meta.error;
      } else if (row.error_message) {
        stageObj['error'] = {
          stage: row.stage_name,
          errorCode: 'STAGE_EXECUTION_FAILED',
          errorMessage: row.error_message,
          isRetryable: true,
          occurredAt: new Date().toISOString(),
        };
      }

      if (meta.outputRef) {
        stageObj['outputRef'] = meta.outputRef;
      }

      return StageExecutionRecordSchema.parse(stageObj);
    });
  }
}
