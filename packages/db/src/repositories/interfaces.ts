import type {
  AtomicClaim,
  CitationRecord,
  ClaimRelationship,
  ClaimSourceComparison,
  DeterministicVerificationRecord,
  DocumentRecord,
  EvidenceSource,
  EvidenceSpan,
  MissingContextGap,
  PipelineRun,
  PipelineStageName,
  StageExecutionRecord,
  StatementFramingAssessment,
} from '@ghostwriter/core';

export interface InvestigationEntity {
  id: string;
  targetClaimOrEvent: string;
  /**
   * Coarse row status. INCOMPLETE covers EVALUATION_INCOMPLETE and PARTIAL_FAILURE reports; the
   * exact derived status is in the report record and metadata.reportStatus.
   */
  status: 'CREATED' | 'IN_PROGRESS' | 'COMPLETED' | 'INCOMPLETE' | 'FAILED' | 'ARCHIVED';
  metadata: Record<string, unknown>;
  statementFraming?: StatementFramingAssessment | null;
  /** Owning user for OWNER records. Null for LEGACY_TOKEN (anonymous demo-mode) records. */
  ownerId?: string | null;
  accessMode?: 'OWNER' | 'LEGACY_TOKEN';
  createdAt: string;
  updatedAt: string;
}

export interface IInvestigationRepository {
  createInvestigation(
    investigation: Omit<InvestigationEntity, 'createdAt' | 'updatedAt'>,
  ): Promise<InvestigationEntity>;
  findInvestigationById(id: string): Promise<InvestigationEntity | null>;
  updateInvestigationStatus(
    id: string,
    status: InvestigationEntity['status'],
    metadata?: Record<string, unknown>,
  ): Promise<void>;
  /**
   * Unscoped listing for operator tooling only. Request handlers must use the owner-scoped
   * workspace repository instead.
   */
  listInvestigations(limit?: number): Promise<InvestigationEntity[]>;
}

export interface IDocumentClaimRepository {
  saveDocument(doc: DocumentRecord, investigationId: string): Promise<void>;
  findDocumentById(id: string): Promise<DocumentRecord | null>;
  findDocumentsByInvestigationId(investigationId: string): Promise<DocumentRecord[]>;

  saveClaims(claims: AtomicClaim[], investigationId: string): Promise<void>;
  findClaimsByInvestigationId(investigationId: string): Promise<AtomicClaim[]>;

  saveClaimRelationships(
    relationships: ClaimRelationship[],
    investigationId: string,
  ): Promise<void>;
  findRelationshipsByInvestigationId(investigationId: string): Promise<ClaimRelationship[]>;
}

export interface IEvidenceRepository {
  saveSource(source: EvidenceSource, investigationId: string): Promise<void>;
  findSourceById(id: string): Promise<EvidenceSource | null>;
  findSourcesByInvestigationId(investigationId: string): Promise<EvidenceSource[]>;

  saveSnapshot(sourceId: string, rawContent: string, contentHashSha256: string): Promise<void>;
  findSnapshotBySourceId(
    sourceId: string,
  ): Promise<{ rawContent: string; contentHashSha256: string } | null>;

  saveEvidenceSpans(spans: EvidenceSpan[]): Promise<void>;
  findEvidenceSpansBySourceId(sourceId: string): Promise<EvidenceSpan[]>;
  findEvidenceSpanById(id: string): Promise<EvidenceSpan | null>;
}

export interface IVerificationRepository {
  saveVerificationRecords(records: DeterministicVerificationRecord[]): Promise<void>;
  findVerificationRecordById(id: string): Promise<DeterministicVerificationRecord | null>;

  saveCitations(citations: CitationRecord[], investigationId: string): Promise<void>;
  findCitationsByInvestigationId(investigationId: string): Promise<CitationRecord[]>;
}

export interface IComparisonGapRepository {
  saveComparisons(comparisons: ClaimSourceComparison[], investigationId: string): Promise<void>;
  findComparisonsByInvestigationId(investigationId: string): Promise<ClaimSourceComparison[]>;

  saveContextGaps(gaps: MissingContextGap[], investigationId: string): Promise<void>;
  findContextGapsByInvestigationId(investigationId: string): Promise<MissingContextGap[]>;
}

export interface IPipelineRunRepository {
  createRun(run: PipelineRun): Promise<void>;
  findRunById(id: string): Promise<PipelineRun | null>;
  findRunsByInvestigationId(investigationId: string): Promise<PipelineRun[]>;
  updateRunStage(
    runId: string,
    currentStage: PipelineStageName,
    isCompleted?: boolean,
    hasFailed?: boolean,
    errorDetails?: unknown,
  ): Promise<void>;
  recordStageExecution(runId: string, stage: StageExecutionRecord): Promise<void>;
  getStageHistory(runId: string): Promise<StageExecutionRecord[]>;
}
