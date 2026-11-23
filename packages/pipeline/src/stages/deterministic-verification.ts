import type {
  AtomicClaim,
  CitationRecord,
  ClaimSourceComparison,
  DeterministicVerificationInput,
  DeterministicVerificationOutput,
  DeterministicVerificationRecord,
  EvidenceSource,
  EvidenceSpan,
  IDeterministicVerifier,
} from '@ghostwriter/core';
import {
  CitationVerifier,
  ComparisonEnforcementEngine,
  DeterministicSpanVerifier,
} from '@ghostwriter/verification';

export interface ExtendedVerificationInput extends DeterministicVerificationInput {
  comparisons: ClaimSourceComparison[];
  claims: AtomicClaim[];
  sources: EvidenceSource[];
}

export interface ExtendedVerificationOutput extends DeterministicVerificationOutput {
  enforcedComparisons: ClaimSourceComparison[];
  updatedClaims: AtomicClaim[];
}

export class DeterministicVerificationStage implements IDeterministicVerifier {
  private spanVerifier = new DeterministicSpanVerifier();
  private comparisonEnforcer = new ComparisonEnforcementEngine(this.spanVerifier);
  private citationVerifier = new CitationVerifier();

  verifySpan(span: EvidenceSpan, sourceRawContent: string): DeterministicVerificationRecord {
    return this.spanVerifier.verifySpan(span, sourceRawContent);
  }

  async executeExtendedStage(
    input: ExtendedVerificationInput,
  ): Promise<ExtendedVerificationOutput> {
    const verifications: DeterministicVerificationRecord[] = [];
    const citations: CitationRecord[] = [];
    const verificationMap = new Map<string, DeterministicVerificationRecord>(); // spanId -> record
    const spanMap = new Map<string, EvidenceSpan>();
    const claimMap = new Map<string, AtomicClaim>();
    const sourceMap = new Map<string, EvidenceSource>();
    const snapshotMap = new Map<string, string>();

    for (const claim of input.claims) claimMap.set(claim.id, claim);
    for (const source of input.sources) sourceMap.set(source.id, source);
    for (const [sId, raw] of Object.entries(input.snapshotsBySourceId)) {
      snapshotMap.set(sId, raw);
    }

    // 1. Deterministically verify all evidence spans against their snapshot
    for (const span of input.spans) {
      spanMap.set(span.id, span);
      const snapshot = input.snapshotsBySourceId[span.sourceId];
      if (!snapshot) {
        const failedRec: DeterministicVerificationRecord = {
          id: crypto.randomUUID(),
          spanId: span.id,
          sourceId: span.sourceId,
          status: 'SOURCE_UNREACHABLE',
          matchType: 'NONE',
          expectedHashSha256: span.spanHashSha256,
          verifiedAt: new Date().toISOString(),
          auditLog: `Snapshot content missing for source ${span.sourceId}`,
        };
        verifications.push(failedRec);
        verificationMap.set(span.id, failedRec);
        continue;
      }

      const rec = this.spanVerifier.verifySpan(span, snapshot, {
        allowNormalizedFallback: true,
      });
      verifications.push(rec);
      verificationMap.set(span.id, rec);
    }

    // 2. Build citations for verified spans linked to comparisons
    for (const comparison of input.comparisons) {
      for (const span of comparison.matchedSpans) {
        const verifRec = verificationMap.get(span.id);
        if (
          verifRec &&
          (verifRec.status === 'EXACT_MATCH_VERIFIED' ||
            verifRec.status === 'NORMALIZED_MATCH_VERIFIED')
        ) {
          const citation: CitationRecord = {
            id: crypto.randomUUID(),
            claimId: comparison.claimId,
            evidenceSpanId: span.id,
            sourceId: span.sourceId,
            verificationStatus: verifRec.status,
            verificationRecordId: verifRec.id,
            origin: 'MODEL_GENERATED',
          };

          // Cryptographically double-check citation with CitationVerifier
          const citationResult = this.citationVerifier.verifyCitation(citation, {
            sources: sourceMap,
            snapshots: snapshotMap,
            evidenceSpans: spanMap,
            verificationRecords: new Map(verifications.map((v) => [v.id, v])),
          });

          if (citationResult.isVerified) {
            citations.push(citation);
          }
        }
      }
    }

    // 3. Enforce comparisons via ComparisonEnforcementEngine
    const enforcedComparisons: ClaimSourceComparison[] = [];
    for (const comparison of input.comparisons) {
      this.comparisonEnforcer.enforceComparison(comparison, {
        claims: claimMap,
        sources: sourceMap,
        snapshots: snapshotMap,
        spanVerifier: this.spanVerifier,
      });
      enforcedComparisons.push(comparison);
    }

    // 4. Update claim factual and framing status based on enforced comparisons
    for (const claim of input.claims) {
      const claimComparisons = enforcedComparisons.filter(
        (c) => c.claimId === claim.id && c.comparisonStatus === 'VERIFIED',
      );

      if (claimComparisons.length === 0) {
        claim.factualStatus = 'UNVERIFIABLE';
        claim.framingStatus = 'UNDETERMINED';
      } else {
        // Check if any verified comparison identifies contradiction
        const hasContradiction = claimComparisons.some(
          (c) =>
            c.divergenceNotes.toLowerCase().includes('contradict') ||
            c.divergenceNotes.toLowerCase().includes('false') ||
            c.divergenceNotes.toLowerCase().includes('inaccurate'),
        );

        const hasSupport = claimComparisons.some(
          (c) =>
            c.divergenceNotes.toLowerCase().includes('support') ||
            c.divergenceNotes.toLowerCase().includes('accurate') ||
            c.divergenceNotes.toLowerCase().includes('confirms'),
        );

        if (hasContradiction && !hasSupport) {
          claim.factualStatus = 'FACTUALLY_INACCURATE';
        } else if (hasSupport && !hasContradiction) {
          claim.factualStatus = 'FACTUALLY_ACCURATE';
        } else if (hasSupport && hasContradiction) {
          claim.factualStatus = 'PARTIALLY_ACCURATE';
        } else {
          claim.factualStatus = 'UNVERIFIABLE';
        }

        // Check if omitted context exists
        const hasOmittedContext = claimComparisons.some((c) => c.omittedOriginalSpans.length > 0);
        if (hasOmittedContext) {
          claim.framingStatus = 'MISLEADING_OMISSION';
        } else {
          claim.framingStatus =
            claim.factualStatus === 'FACTUALLY_ACCURATE' ? 'ACCURATELY_FRAMED' : 'UNDETERMINED';
        }
      }
    }

    return {
      verifications,
      citations,
      enforcedComparisons,
      updatedClaims: input.claims,
    };
  }

  async executeStage(
    input: DeterministicVerificationInput,
  ): Promise<DeterministicVerificationOutput> {
    const res = await this.executeExtendedStage({
      ...input,
      comparisons: [],
      claims: [],
      sources: [],
    });
    return {
      verifications: res.verifications,
      citations: res.citations,
    };
  }
}
