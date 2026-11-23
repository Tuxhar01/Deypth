import type {
  ClaimRelationship,
  DeterministicVerificationRecord,
  EvidenceSource,
  EvidenceSpan,
  ExtractedClaim,
  InvestigationInput,
  InvestigationReport,
  MissingContextGap,
} from '../domain/investigation';
import type {
  ClaimExtractionInput,
  ClaimExtractionOutput,
  ClaimRelationshipAnalysisInput,
  ClaimRelationshipAnalysisOutput,
  ClaimSourceComparisonInput,
  ClaimSourceComparisonOutput,
  DeterministicVerificationInput,
  DeterministicVerificationOutput,
  EvidenceCollectionInput,
  EvidenceCollectionOutput,
  InputIngestionInput,
  InputIngestionOutput,
  MissingContextDetectionInput,
  MissingContextDetectionOutput,
  ReportReconstructionInput,
  ReportReconstructionOutput,
  SourceDiscoveryInput,
  SourceDiscoveryOutput,
  SourceQualityAnalysisInput,
  SourceQualityAnalysisOutput,
} from './stage-contracts';

export * from './stage-contracts';

/**
 * Pipeline step contracts for Ghostwriter v2.
 * Implementations are decoupled from definitions and adhere to explicit stage schemas.
 */

export interface IInputIngestionStage {
  execute(input: InputIngestionInput): Promise<InputIngestionOutput>;
}

export interface IClaimExtractor {
  extractClaims(input: InvestigationInput): Promise<ExtractedClaim[]>;
  executeStage?(input: ClaimExtractionInput): Promise<ClaimExtractionOutput>;
}

export interface IClaimRelationshipAnalyzer {
  analyzeRelationships(claims: ExtractedClaim[]): Promise<ClaimRelationship[]>;
  executeStage?(input: ClaimRelationshipAnalysisInput): Promise<ClaimRelationshipAnalysisOutput>;
}

export interface ISourceDiscoverer {
  discoverSources(claims: ExtractedClaim[]): Promise<string[]>;
  executeStage?(input: SourceDiscoveryInput): Promise<SourceDiscoveryOutput>;
}

export interface IEvidenceCollector {
  collectEvidence(urls: string[]): Promise<EvidenceSource[]>;
  executeStage?(input: EvidenceCollectionInput): Promise<EvidenceCollectionOutput>;
}

export interface ISourceQualityAnalyzer {
  analyzeLineageAndQuality(sources: EvidenceSource[]): Promise<EvidenceSource[]>;
  executeStage?(input: SourceQualityAnalysisInput): Promise<SourceQualityAnalysisOutput>;
}

export interface IClaimSourceComparator {
  compareClaimToSources(
    claim: ExtractedClaim,
    sources: EvidenceSource[],
  ): Promise<{
    matchedSpans: EvidenceSpan[];
    divergences: string[];
  }>;
  executeStage?(input: ClaimSourceComparisonInput): Promise<ClaimSourceComparisonOutput>;
}

export interface IMissingContextDetector {
  detectGaps(
    claim: ExtractedClaim,
    sources: EvidenceSource[],
    spans: EvidenceSpan[],
  ): Promise<MissingContextGap[]>;
  executeStage?(input: MissingContextDetectionInput): Promise<MissingContextDetectionOutput>;
}

export interface IDeterministicVerifier {
  verifySpan(span: EvidenceSpan, sourceRawContent: string): DeterministicVerificationRecord;
  executeStage?(input: DeterministicVerificationInput): Promise<DeterministicVerificationOutput>;
}

export interface IReportGenerator {
  generateReport(params: {
    input: InvestigationInput;
    claims: ExtractedClaim[];
    relationships: ClaimRelationship[];
    sources: EvidenceSource[];
    spans: EvidenceSpan[];
    gaps: MissingContextGap[];
    verifications: DeterministicVerificationRecord[];
  }): Promise<InvestigationReport>;
  executeStage?(input: ReportReconstructionInput): Promise<ReportReconstructionOutput>;
}
