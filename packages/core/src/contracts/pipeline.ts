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

/**
 * Pipeline step contracts for Ghostwriter v2.
 * Implementations are decoupled from definitions.
 */

export interface IClaimExtractor {
  extractClaims(input: InvestigationInput): Promise<ExtractedClaim[]>;
}

export interface IClaimRelationshipAnalyzer {
  analyzeRelationships(claims: ExtractedClaim[]): Promise<ClaimRelationship[]>;
}

export interface ISourceDiscoverer {
  discoverSources(claims: ExtractedClaim[]): Promise<string[]>;
}

export interface IEvidenceCollector {
  collectEvidence(urls: string[]): Promise<EvidenceSource[]>;
}

export interface ISourceQualityAnalyzer {
  analyzeLineageAndQuality(sources: EvidenceSource[]): Promise<EvidenceSource[]>;
}

export interface IClaimSourceComparator {
  compareClaimToSources(
    claim: ExtractedClaim,
    sources: EvidenceSource[],
  ): Promise<{
    matchedSpans: EvidenceSpan[];
    divergences: string[];
  }>;
}

export interface IMissingContextDetector {
  detectGaps(
    claim: ExtractedClaim,
    sources: EvidenceSource[],
    spans: EvidenceSpan[],
  ): Promise<MissingContextGap[]>;
}

export interface IDeterministicVerifier {
  verifySpan(span: EvidenceSpan, sourceRawContent: string): DeterministicVerificationRecord;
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
}
