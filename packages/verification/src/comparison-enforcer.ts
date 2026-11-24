import type { AtomicClaim, ClaimSourceComparison, EvidenceSource } from '@ghostwriter/core';
import { computeSha256, DeterministicSpanVerifier } from './span-verifier';

export interface ComparisonEnforcementContext {
  claims: Map<string, AtomicClaim>;
  sources: Map<string, EvidenceSource>;
  snapshots: Map<string, string>; // sourceId -> rawContent
  spanVerifier?: DeterministicSpanVerifier;
}

export interface ComparisonEnforcementResult {
  comparisonId: string;
  claimId: string;
  isValid: boolean;
  withdrawnFactualJudgment: boolean;
  withdrawnFramingJudgment: boolean;
  comparisonStatus: 'VERIFIED' | 'UNVERIFIABLE' | 'INSUFFICIENT_EVIDENCE' | 'REJECTED';
  reasons: string[];
}

export class ComparisonEnforcementEngine {
  private verifier: DeterministicSpanVerifier;

  constructor(verifier?: DeterministicSpanVerifier) {
    this.verifier = verifier ?? new DeterministicSpanVerifier();
  }

  enforceComparison(
    comparison: ClaimSourceComparison,
    context: ComparisonEnforcementContext,
  ): ComparisonEnforcementResult {
    const reasons: string[] = [];
    let withdrawnFactual = false;
    let withdrawnFraming = false;

    // 1. Resolve Claim
    const claim = context.claims.get(comparison.claimId);
    if (!claim) {
      comparison.isEnforced = true;
      comparison.comparisonStatus = 'REJECTED';
      if (comparison.semanticStance) comparison.semanticStance = 'INSUFFICIENT';
      comparison.enforcementReason = `Referenced claim ${comparison.claimId} not found in state.`;
      return {
        comparisonId: comparison.id,
        claimId: comparison.claimId,
        isValid: false,
        withdrawnFactualJudgment: false,
        withdrawnFramingJudgment: false,
        comparisonStatus: 'REJECTED',
        reasons: [comparison.enforcementReason],
      };
    }

    // 2. Resolve Source
    const source = context.sources.get(comparison.sourceId);
    if (!source) {
      reasons.push(`Referenced source ${comparison.sourceId} does not exist.`);
      this.withdrawJudgments(claim, 'Referenced source missing.');
      comparison.isEnforced = true;
      comparison.comparisonStatus = 'UNVERIFIABLE';
      if (comparison.semanticStance) comparison.semanticStance = 'INSUFFICIENT';
      comparison.enforcementReason = reasons.join(' ');
      return {
        comparisonId: comparison.id,
        claimId: comparison.claimId,
        isValid: false,
        withdrawnFactualJudgment: true,
        withdrawnFramingJudgment: true,
        comparisonStatus: 'UNVERIFIABLE',
        reasons,
      };
    }

    // 3. Resolve Snapshot and verify content hash
    const snapshot = context.snapshots.get(comparison.sourceId);
    if (snapshot === undefined) {
      reasons.push(`Stored snapshot content missing for source ${comparison.sourceId}.`);
      this.withdrawJudgments(claim, 'Source snapshot missing.');
      comparison.isEnforced = true;
      comparison.comparisonStatus = 'UNVERIFIABLE';
      if (comparison.semanticStance) comparison.semanticStance = 'INSUFFICIENT';
      comparison.enforcementReason = reasons.join(' ');
      return {
        comparisonId: comparison.id,
        claimId: comparison.claimId,
        isValid: false,
        withdrawnFactualJudgment: true,
        withdrawnFramingJudgment: true,
        comparisonStatus: 'UNVERIFIABLE',
        reasons,
      };
    }

    const calculatedSnapshotHash = computeSha256(snapshot);
    if (calculatedSnapshotHash.toLowerCase() !== source.snapshotHashSha256.toLowerCase()) {
      reasons.push(
        `Stored snapshot content hash ${calculatedSnapshotHash} does not match source recorded hash ${source.snapshotHashSha256}.`,
      );
      this.withdrawJudgments(claim, 'Source snapshot hash mismatch.');
      comparison.isEnforced = true;
      comparison.comparisonStatus = 'UNVERIFIABLE';
      if (comparison.semanticStance) comparison.semanticStance = 'INSUFFICIENT';
      comparison.enforcementReason = reasons.join(' ');
      return {
        comparisonId: comparison.id,
        claimId: comparison.claimId,
        isValid: false,
        withdrawnFactualJudgment: true,
        withdrawnFramingJudgment: true,
        comparisonStatus: 'UNVERIFIABLE',
        reasons,
      };
    }

    // 4. Verify that evidence spans exist
    const allSpans = [...comparison.matchedSpans, ...comparison.omittedOriginalSpans];
    if (allSpans.length === 0) {
      reasons.push(
        `Comparison provides no evidence spans (both matchedSpans and omittedOriginalSpans are empty).`,
      );
      this.withdrawJudgments(claim, 'Comparison contains zero evidence spans.');
      comparison.isEnforced = true;
      comparison.comparisonStatus = 'INSUFFICIENT_EVIDENCE';
      if (comparison.semanticStance) comparison.semanticStance = 'INSUFFICIENT';
      comparison.enforcementReason = reasons.join(' ');
      return {
        comparisonId: comparison.id,
        claimId: comparison.claimId,
        isValid: false,
        withdrawnFactualJudgment: true,
        withdrawnFramingJudgment: true,
        comparisonStatus: 'INSUFFICIENT_EVIDENCE',
        reasons,
      };
    }

    // 5. Verify every span against the source snapshot
    let hasFailedSpan = false;
    for (const span of allSpans) {
      // Invariant: Evidence span must bind strictly to the comparison sourceId
      if (span.sourceId !== comparison.sourceId) {
        hasFailedSpan = true;
        reasons.push(
          `Span ${span.id} sourceId (${span.sourceId}) does not match comparison sourceId (${comparison.sourceId}). Cross-source evidence spans are rejected.`,
        );
        continue;
      }

      const verifResult = this.verifier.verifySpan(span, snapshot, {
        expectedSnapshotHash: source.snapshotHashSha256,
      });

      const isSuccess =
        verifResult.status === 'EXACT_MATCH_VERIFIED' ||
        verifResult.status === 'NORMALIZED_MATCH_VERIFIED';

      if (!isSuccess) {
        hasFailedSpan = true;
        reasons.push(
          `Span ${span.id} failed deterministic verification (${verifResult.status}): ${verifResult.auditLog}`,
        );
      }
    }

    if (hasFailedSpan) {
      const reasonText = reasons.join('; ');
      const withdrawn = this.withdrawJudgments(claim, reasonText);
      withdrawnFactual = withdrawn.factualWithdrawn;
      withdrawnFraming = withdrawn.framingWithdrawn;

      comparison.isEnforced = true;
      comparison.comparisonStatus = 'UNVERIFIABLE';
      if (comparison.semanticStance) comparison.semanticStance = 'INSUFFICIENT';
      comparison.enforcementReason = reasonText;

      return {
        comparisonId: comparison.id,
        claimId: comparison.claimId,
        isValid: false,
        withdrawnFactualJudgment: withdrawnFactual,
        withdrawnFramingJudgment: withdrawnFraming,
        comparisonStatus: 'UNVERIFIABLE',
        reasons,
      };
    }

    // All evidence spans successfully verified
    comparison.isEnforced = true;
    comparison.comparisonStatus = 'VERIFIED';
    comparison.enforcementReason = `All ${allSpans.length} evidence spans verified against source snapshot. Structural integrity confirmed; semantic assessment remains separate responsibility.`;

    return {
      comparisonId: comparison.id,
      claimId: comparison.claimId,
      isValid: true,
      withdrawnFactualJudgment: false,
      withdrawnFramingJudgment: false,
      comparisonStatus: 'VERIFIED',
      reasons: [],
    };
  }

  private withdrawJudgments(
    claim: AtomicClaim,
    reason: string,
  ): { factualWithdrawn: boolean; framingWithdrawn: boolean } {
    let factualWithdrawn = false;
    let framingWithdrawn = false;

    if (claim.factualStatus !== 'UNVERIFIABLE') {
      claim.factualStatus = 'UNVERIFIABLE';
      factualWithdrawn = true;
    }

    if (claim.framingStatus !== 'UNDETERMINED') {
      claim.framingStatus = 'UNDETERMINED';
      framingWithdrawn = true;
    }

    if (claim.confidence) {
      claim.confidence.calibratedBand = undefined;
      claim.confidence.calibrationStatus = 'UNCALIBRATED';
      claim.confidence.auditRationale = `Judgments withdrawn due to unverified evidence: ${reason}`;
    }

    return { factualWithdrawn, framingWithdrawn };
  }
}
