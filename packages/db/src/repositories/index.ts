import type { IDatabaseSession } from '../client';
import { PgDocumentClaimRepository, PgInvestigationRepository } from './pg-investigation-repo';
import { PgEvidenceRepository } from './pg-evidence-repo';
import { PgComparisonGapRepository, PgVerificationRepository } from './pg-verification-repo';
import { PgPipelineRunRepository } from './pg-pipeline-repo';
import { PgReportRepository } from './pg-report-repo';

export * from './interfaces';
export * from './errors';
export * from './pg-investigation-repo';
export * from './pg-evidence-repo';
export * from './pg-verification-repo';
export * from './pg-pipeline-repo';
export * from './pg-report-repo';
export * from './pg-job-repo';
export * from './pg-workspace-repo';
export * from './pg-library-repo';

export interface Repositories {
  investigations: PgInvestigationRepository;
  documentsAndClaims: PgDocumentClaimRepository;
  evidence: PgEvidenceRepository;
  verifications: PgVerificationRepository;
  comparisonsAndGaps: PgComparisonGapRepository;
  pipelineRuns: PgPipelineRunRepository;
  reports: PgReportRepository;
}

export function createRepositories(session: IDatabaseSession): Repositories {
  return {
    investigations: new PgInvestigationRepository(session),
    documentsAndClaims: new PgDocumentClaimRepository(session),
    evidence: new PgEvidenceRepository(session),
    verifications: new PgVerificationRepository(session),
    comparisonsAndGaps: new PgComparisonGapRepository(session),
    pipelineRuns: new PgPipelineRunRepository(session),
    reports: new PgReportRepository(session),
  };
}
