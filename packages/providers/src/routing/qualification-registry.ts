import { z } from 'zod';
import { LlmTaskClassSchema, type LlmTaskClass } from '../routing-contracts';

/**
 * Prompt versions of the prompts that consume or produce evidence. A qualification applies to one
 * model and one prompt version. Changing prompt text in a stage requires bumping its version here,
 * which resets qualification for every model except by a new record.
 */
export const PROMPT_VERSIONS = {
  CLAIM_EXTRACTION: 'claim-extraction/v1',
  CLAIM_RELATIONSHIPS: 'claim-relationships/v1',
  QUERY_GENERATION: 'query-generation/v1',
  CONTEXTUAL_QUERY_GENERATION: 'contextual-query-generation/v1',
  COMPARISON: 'comparison/v1',
  FRAMING: 'framing/v1',
  /**
   * Phase 8 Challenge: alternative-explanation hypotheses used only as search prompts. Not in the
   * incumbent baseline and unqualified. Disabled by default; even when enabled it runs only through
   * a provider with a QUALIFIED route (`providerHasQualifiedRoute`), never through a direct
   * provider. Hypotheses are labelled MODEL_INFERRED and never become evidence.
   */
  CHALLENGE_HYPOTHESES: 'challenge-hypotheses/v1',
  /**
   * Phase 9 Compare: semantic adjudication of a bounded candidate pair of claims from two
   * submitted documents. Evidence-bearing for the comparison, unqualified, not in the incumbent
   * baseline and not exercised by the behaviour-contract canary, so it has no fingerprint and no
   * route may serve it. It runs only through `providerHasQualifiedRoute`, never through a direct
   * provider. Its output is validated deterministically and labelled MODEL_INFERRED.
   */
  COMPARE_ADJUDICATION: 'compare-adjudication/v1',
} as const;

/**
 * Prompt versions the incumbent model served before routing existed. Only these may carry an
 * INCUMBENT_BASELINE record. Any newer prompt (for example CHALLENGE_HYPOTHESES) needs a QUALIFIED
 * record from a completed evaluation; configuration cannot declare it baseline.
 */
export const INCUMBENT_PROMPT_VERSIONS: ReadonlySet<string> = new Set([
  PROMPT_VERSIONS.CLAIM_EXTRACTION,
  PROMPT_VERSIONS.CLAIM_RELATIONSHIPS,
  PROMPT_VERSIONS.QUERY_GENERATION,
  PROMPT_VERSIONS.CONTEXTUAL_QUERY_GENERATION,
  PROMPT_VERSIONS.COMPARISON,
  PROMPT_VERSIONS.FRAMING,
]);

export const QualificationRecordStatusSchema = z.enum([
  /** The model that production used before the router existed. Not a semantic qualification. */
  'INCUMBENT_BASELINE',
  /** Passed the qualification stages for this exact model, task and prompt version. */
  'QUALIFIED',
  /** Evaluated and failed. Never activated. */
  'REJECTED',
]);
export type QualificationRecordStatus = z.infer<typeof QualificationRecordStatusSchema>;

export const QualificationRecordSchema = z.object({
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  task: LlmTaskClassSchema,
  promptVersion: z.string().min(1),
  status: QualificationRecordStatusSchema,
  /** Evaluation dataset version and date. Required for QUALIFIED. */
  datasetVersion: z.string().optional(),
  evaluatedOn: z.string().optional(),
  /**
   * Fingerprint of the behavior contract that was evaluated (prompt content, output schema and
   * passage-selection configuration). Required for QUALIFIED. The record is valid only while the
   * current contract has the same fingerprint.
   */
  behaviorFingerprint: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  /** Stage reached: 1 compatibility, 2 screening, 3 full evaluation, 4 operational. */
  stagesPassed: z.number().int().min(0).max(4).optional(),
  notes: z.string().optional(),
});
export type QualificationRecord = z.infer<typeof QualificationRecordSchema>;

export const QualificationFileSchema = z.object({
  schemaVersion: z.literal(1),
  records: z.array(QualificationRecordSchema),
});

const keyOf = (providerId: string, modelId: string, task: LlmTaskClass, promptVersion: string) =>
  `${providerId}|${modelId}|${task}|${promptVersion}`;

/**
 * Registry of qualification records. Exact match on provider, model, task and prompt version:
 * there is no wildcard, so a changed model or prompt is unqualified until a new record exists.
 * A QUALIFIED record needs evidence of a completed evaluation (dataset version, date, stage 3+).
 */
export class QualificationRegistry {
  private records = new Map<string, QualificationRecord>();

  add(record: QualificationRecord): void {
    const parsed = QualificationRecordSchema.parse(record);
    if (
      parsed.status === 'QUALIFIED' &&
      (!parsed.datasetVersion ||
        !parsed.evaluatedOn ||
        !parsed.behaviorFingerprint ||
        (parsed.stagesPassed ?? 0) < 3)
    ) {
      throw new Error(
        'A QUALIFIED record requires datasetVersion, evaluatedOn, behaviorFingerprint and at least stage 3 passed.',
      );
    }
    if (
      parsed.status === 'INCUMBENT_BASELINE' &&
      !INCUMBENT_PROMPT_VERSIONS.has(parsed.promptVersion)
    ) {
      throw new Error(
        'An INCUMBENT_BASELINE record is only valid for a prompt version the incumbent served before routing.',
      );
    }
    this.records.set(
      keyOf(parsed.providerId, parsed.modelId, parsed.task, parsed.promptVersion),
      parsed,
    );
  }

  get(
    providerId: string,
    modelId: string,
    task: LlmTaskClass,
    promptVersion: string,
  ): QualificationRecord | undefined {
    return this.records.get(keyOf(providerId, modelId, task, promptVersion));
  }

  /**
   * Whether the exact model and prompt version may serve the task. A QUALIFIED record is valid
   * only while currentFingerprint equals the fingerprint it was evaluated under. When the current
   * contract is unknown the record is not valid. The incumbent baseline is not a semantic
   * qualification and carries no fingerprint.
   */
  isQualified(
    providerId: string,
    modelId: string,
    task: LlmTaskClass,
    promptVersion: string,
    currentFingerprint?: string,
  ): boolean {
    const record = this.get(providerId, modelId, task, promptVersion);
    if (record?.status === 'INCUMBENT_BASELINE') return true;
    if (record?.status === 'QUALIFIED') {
      return currentFingerprint !== undefined && record.behaviorFingerprint === currentFingerprint;
    }
    return false;
  }

  /** Records whose fingerprint no longer matches the current contract. For reporting. */
  findStale(
    current: (task: LlmTaskClass, promptVersion: string) => string | undefined,
  ): QualificationRecord[] {
    return this.all().filter(
      (r) => r.status === 'QUALIFIED' && current(r.task, r.promptVersion) !== r.behaviorFingerprint,
    );
  }

  all(): QualificationRecord[] {
    return [...this.records.values()];
  }

  /** Loads records from a validated JSON document. Invalid input throws and loads nothing. */
  static fromJSON(json: unknown, base?: QualificationRegistry): QualificationRegistry {
    const file = QualificationFileSchema.parse(json);
    // The incumbent baseline is constructed in code (`withIncumbentBaseline`). A file may add
    // QUALIFIED or REJECTED records only, so configuration cannot grant baseline status.
    if (file.records.some((r) => r.status === 'INCUMBENT_BASELINE')) {
      throw new Error('A qualification file may not declare INCUMBENT_BASELINE records.');
    }
    const registry = base ?? new QualificationRegistry();
    for (const record of file.records) registry.add(record);
    return registry;
  }

  /**
   * The registry production starts with: only the incumbent Gemini baseline, for the prompt
   * versions currently in use. Every other model is unqualified until a record is added.
   */
  static withIncumbentBaseline(
    geminiModelId: string,
    providerId: string = 'gemini',
  ): QualificationRegistry {
    const registry = new QualificationRegistry();
    const incumbent: Array<[LlmTaskClass, string]> = [
      ['CLAIM_EXTRACTION', PROMPT_VERSIONS.CLAIM_EXTRACTION],
      ['CLAIM_EXTRACTION', PROMPT_VERSIONS.CLAIM_RELATIONSHIPS],
      ['QUERY_GENERATION', PROMPT_VERSIONS.QUERY_GENERATION],
      ['QUERY_GENERATION', PROMPT_VERSIONS.CONTEXTUAL_QUERY_GENERATION],
      ['COMPARISON', PROMPT_VERSIONS.COMPARISON],
      ['FRAMING', PROMPT_VERSIONS.FRAMING],
    ];
    for (const [task, promptVersion] of incumbent) {
      registry.add({
        providerId,
        modelId: geminiModelId,
        task,
        promptVersion,
        status: 'INCUMBENT_BASELINE',
        notes: 'Model in production before routing. Not a semantic qualification.',
      });
    }
    return registry;
  }
}
