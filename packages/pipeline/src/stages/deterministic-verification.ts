import {
  checkStatementNumericalIntegrity,
  extractFramingMetadata,
  DECREASE_REGEX,
  INCREASE_REGEX,
  type DirectionalAssertion,
  type AtomicClaim,
  type CitationRecord,
  type ClaimSourceComparison,
  type ClaimSourceComparisonMetrics,
  type DeterministicVerificationInput,
  type DeterministicVerificationOutput,
  type DeterministicVerificationRecord,
  type EvidenceSource,
  type EvidenceSpan,
  type IDeterministicVerifier,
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
  comparisonMetrics?: ClaimSourceComparisonMetrics;
  statement?: string;
}

export interface ExtendedVerificationOutput extends DeterministicVerificationOutput {
  enforcedComparisons: ClaimSourceComparison[];
  updatedClaims: AtomicClaim[];
  uncertaintyNotes?: string[];
}

function isAuthoritativeSource(source?: EvidenceSource): boolean {
  if (!source) return false;
  const tier = source.trustTier;
  if (
    tier === 'PRIMARY_OFFICIAL' ||
    tier === 'PEER_REVIEWED_ACADEMIC' ||
    tier === 'ESTABLISHED_RESEARCH_ORGANIZATION' ||
    tier === 'REPUTABLE_NEWS_AGENCY'
  ) {
    return true;
  }
  if (
    tier === 'SECONDARY_REPORTING' &&
    source.quality?.hasEditorialProcess === true &&
    source.quality?.domainVerification === 'VERIFIED_OUTLET'
  ) {
    return true;
  }
  return false;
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
    for (const [sId, raw] of Object.entries(input.snapshotsBySourceId || {})) {
      snapshotMap.set(sId, raw);
    }

    // 1. Deterministically verify all evidence spans against their snapshot
    for (const span of input.spans) {
      spanMap.set(span.id, span);
      const snapshot = input.snapshotsBySourceId?.[span.sourceId];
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

    // 2. Enforce comparisons via ComparisonEnforcementEngine FIRST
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

    // 3. Build citations for verified spans linked to successfully enforced comparisons
    for (const comparison of enforcedComparisons) {
      // Invariant: Citations must link to comparisons that substantiate a stance (SUPPORTS or CONTRADICTS)
      // Never build citations from comparisons that are INSUFFICIENT, unverified, or tangential/irrelevant
      if (
        comparison.comparisonStatus !== 'VERIFIED' ||
        (comparison.semanticStance !== 'SUPPORTS' && comparison.semanticStance !== 'CONTRADICTS') ||
        comparison.divergenceNotes.includes('[INSUFFICIENT]') ||
        comparison.divergenceNotes.includes('[Evaluation: Quotation is tangential/irrelevant')
      ) {
        continue;
      }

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

    // 4. Update claim factual and framing status based on enforced comparisons and source tiers
    const stageUncertaintyNotes: string[] = [];

    // Check statement-level numerical integrity if statement is provided
    let statementDirectionalAssertion: DirectionalAssertion | undefined;
    if (input.statement) {
      const stmtNumCheck = checkStatementNumericalIntegrity(input.statement);
      if (
        !stmtNumCheck.isInternallyConsistent &&
        stmtNumCheck.directionalAssertion &&
        !stmtNumCheck.directionalAssertion.isConsistent
      ) {
        statementDirectionalAssertion = stmtNumCheck.directionalAssertion;
      }
    }

    for (const claim of input.claims) {
      // Always initialize confidence with UNCALIBRATED status; never invent empirical calibration
      claim.confidence = {
        calibrationStatus: 'UNCALIBRATED',
        auditRationale:
          'Statistical confidence calibration has not been performed on live evidence.',
      };

      // 4a. Check if the claim was flagged as inherently ambiguous or subjective
      const isAmbiguous = Boolean(
        claim.contextNotes?.toLowerCase().startsWith('ambiguous claim:') ||
        claim.contextNotes?.toLowerCase().includes('subjective'),
      );

      // Check for internal numerical contradiction in claim text or overall statement
      const claimNumCheck = checkStatementNumericalIntegrity(claim.claimText);
      const isClaimDirectlyContradictory =
        !claimNumCheck.isInternallyConsistent &&
        claimNumCheck.directionalAssertion &&
        !claimNumCheck.directionalAssertion.isConsistent;

      const isStatementDirectionalConclusion =
        Boolean(statementDirectionalAssertion) &&
        (DECREASE_REGEX.test(claim.claimText) || INCREASE_REGEX.test(claim.claimText)) &&
        !claimNumCheck.directionalAssertion;

      if (isClaimDirectlyContradictory || isStatementDirectionalConclusion) {
        claim.factualStatus = 'FACTUALLY_INACCURATE';
        claim.framingStatus = 'UNDETERMINED';
        const explanation =
          claimNumCheck.directionalAssertion?.inconsistencyExplanation ||
          statementDirectionalAssertion?.inconsistencyExplanation;
        const numErrMsg = `Internal numerical contradiction: ${explanation}`;
        claim.contextNotes = claim.contextNotes ? `${claim.contextNotes}; ${numErrMsg}` : numErrMsg;
        stageUncertaintyNotes.push(numErrMsg);
        continue;
      }

      const allClaimComparisons = enforcedComparisons.filter((c) => c.claimId === claim.id);
      const claimComparisons = allClaimComparisons.filter((c) => c.comparisonStatus === 'VERIFIED');

      if (claimComparisons.length === 0) {
        claim.factualStatus = 'UNVERIFIABLE';
        claim.framingStatus = 'UNDETERMINED';

        const claimMetrics = input.comparisonMetrics?.perClaimMetrics?.[claim.id];
        const isBudgetOmitted =
          allClaimComparisons.length === 0 &&
          ((claimMetrics &&
            claimMetrics.completedComparisons === 0 &&
            (claimMetrics.eligibleCandidates ?? 0) > 0) ||
            claimMetrics?.hasEvaluatedEvidence === false);

        if (isBudgetOmitted) {
          const omittedMsg =
            'Evaluation omitted: Candidate source comparisons were skipped due to provider request budget preservation before evidence could be evaluated.';
          claim.contextNotes = claim.contextNotes
            ? `${claim.contextNotes}; ${omittedMsg}`
            : omittedMsg;
          stageUncertaintyNotes.push(omittedMsg);
        } else {
          const hasTangential = allClaimComparisons.some(
            (c) =>
              c.semanticStance === 'INSUFFICIENT' ||
              c.divergenceNotes.toLowerCase().includes('tangential') ||
              c.divergenceNotes.toLowerCase().includes('irrelevant') ||
              c.divergenceNotes.toLowerCase().includes('evaluation:'),
          );
          if (hasTangential) {
            const irrelevantMsg =
              'Retrieved quotations are tangential, irrelevant, or do not substantiate the claim.';
            if (!claim.contextNotes || !claim.contextNotes.includes('tangential')) {
              claim.contextNotes = claim.contextNotes
                ? `${claim.contextNotes}; ${irrelevantMsg}`
                : irrelevantMsg;
            }
            stageUncertaintyNotes.push(irrelevantMsg);
          } else if (isAmbiguous) {
            stageUncertaintyNotes.push(
              `Claim "${claim.claimText.slice(0, 60)}" is ambiguous or subjective and cannot be evaluated factually.`,
            );
          }
        }
        continue;
      }

      // Check temporal uncertainty: do any associated sources lack publishedAt?
      let hasUndatedSource = false;
      for (const comp of claimComparisons) {
        const src = sourceMap.get(comp.sourceId);
        if (src && (src.publishedAt === null || src.publishedAt === undefined)) {
          hasUndatedSource = true;
        }
      }

      if (hasUndatedSource) {
        const temporalMsg =
          'Temporal uncertainty: One or more evidence sources lack a documented publication date; assertions may be outdated or superseded.';
        if (!claim.contextNotes || !claim.contextNotes.includes('Temporal uncertainty')) {
          claim.contextNotes = claim.contextNotes
            ? `${claim.contextNotes}; ${temporalMsg}`
            : temporalMsg;
        }
        stageUncertaintyNotes.push(temporalMsg);
      }

      // Separate valid comparisons from tangential / insufficient quotations
      const validComparisons = claimComparisons.filter((c) => {
        return c.semanticStance === 'SUPPORTS' || c.semanticStance === 'CONTRADICTS';
      });

      if (validComparisons.length === 0) {
        claim.factualStatus = 'UNVERIFIABLE';
        claim.framingStatus = 'UNDETERMINED';
        const irrelevantMsg =
          'Retrieved quotations are tangential, irrelevant, or do not substantiate the claim.';
        if (!claim.contextNotes || !claim.contextNotes.includes('tangential')) {
          claim.contextNotes = claim.contextNotes
            ? `${claim.contextNotes}; ${irrelevantMsg}`
            : irrelevantMsg;
        }
        stageUncertaintyNotes.push(irrelevantMsg);
        continue;
      }

      // Categorize valid comparisons by stance and source trustworthiness
      const authoritativeSupport: ClaimSourceComparison[] = [];
      const authoritativeContradict: ClaimSourceComparison[] = [];
      const unverifiedSupport: ClaimSourceComparison[] = [];
      const unverifiedContradict: ClaimSourceComparison[] = [];

      for (const comp of validComparisons) {
        const source = sourceMap.get(comp.sourceId);
        const isAuthoritative = isAuthoritativeSource(source);
        const isSupport = comp.semanticStance === 'SUPPORTS';
        const isContradict = comp.semanticStance === 'CONTRADICTS';

        if (isSupport) {
          if (isAuthoritative) {
            authoritativeSupport.push(comp);
          } else {
            unverifiedSupport.push(comp);
          }
        } else if (isContradict) {
          if (isAuthoritative) {
            authoritativeContradict.push(comp);
          } else {
            unverifiedContradict.push(comp);
          }
        }
      }

      // 4b. If claim is inherently ambiguous/subjective and not objectively refuted, it cannot be certified accurate
      if (isAmbiguous && authoritativeContradict.length === 0) {
        claim.factualStatus = 'UNVERIFIABLE';
        claim.framingStatus = 'UNDETERMINED';
        const ambMsg = `Claim "${claim.claimText.slice(0, 60)}" is ambiguous or subjective and cannot be evaluated factually.`;
        if (!claim.contextNotes || !claim.contextNotes.includes(ambMsg)) {
          stageUncertaintyNotes.push(ambMsg);
        }
        continue;
      }

      // 4c. Conflicting credible evidence: both authoritative support and authoritative contradiction exist
      if (authoritativeSupport.length > 0 && authoritativeContradict.length > 0) {
        claim.factualStatus = 'UNVERIFIABLE';
        claim.framingStatus = 'UNDETERMINED';
        const conflictMsg =
          'Conflicting credible evidence: independent authoritative sources provide conflicting assertions on this claim; status is disputed and remains unverifiable.';
        claim.contextNotes = claim.contextNotes
          ? `${claim.contextNotes}; ${conflictMsg}`
          : conflictMsg;
        stageUncertaintyNotes.push(conflictMsg);
      }
      // 4d. Solely unverified/unreliable sources (reject unilateral factual verdicts from untrusted sources)
      else if (
        authoritativeSupport.length === 0 &&
        authoritativeContradict.length === 0 &&
        (unverifiedSupport.length > 0 || unverifiedContradict.length > 0)
      ) {
        claim.factualStatus = 'UNVERIFIABLE';
        claim.framingStatus = 'UNDETERMINED';
        const unverifiedMsg =
          'Evidence is solely from unverified, self-published, or third-party source(s) without editorial oversight; insufficient to certify factual truth.';
        claim.contextNotes = claim.contextNotes
          ? `${claim.contextNotes}; ${unverifiedMsg}`
          : unverifiedMsg;
        stageUncertaintyNotes.push(unverifiedMsg);
      }
      // 4e. Authoritative support with no authoritative contradiction
      else if (authoritativeSupport.length > 0 && authoritativeContradict.length === 0) {
        claim.factualStatus = 'FACTUALLY_ACCURATE';

        const isComparisonVerifiedMaterialOmission = (comp: ClaimSourceComparison): boolean => {
          if (comp.comparisonStatus !== 'VERIFIED' || comp.semanticStance !== 'SUPPORTS') {
            return false;
          }

          const framing = comp.framingMetadata ?? extractFramingMetadata(comp);
          if (!framing) {
            return false;
          }

          if (
            !framing.hasMaterialOmission ||
            !framing.isVerified ||
            framing.verificationOutcome !== 'VERIFIED_MATERIAL_OMISSION'
          ) {
            return false;
          }

          // Invariant: Omission cannot be accurately framed
          if (framing.proposedFraming === 'ACCURATELY_FRAMED') {
            return false;
          }

          // Invariant: Must strictly bind to comparison sourceId
          if (framing.sourceId !== comp.sourceId) {
            return false;
          }

          // Must have at least one omitted span verified in verificationMap
          const spanToCheck =
            framing.verifiedSpan ??
            comp.omittedOriginalSpans.find((s) => s.id === framing.verifiedSpanId) ??
            comp.omittedOriginalSpans[0];

          if (!spanToCheck) {
            return false;
          }

          if (spanToCheck.sourceId !== comp.sourceId) {
            return false;
          }

          const verifRec = verificationMap.get(spanToCheck.id);
          if (
            !verifRec ||
            (verifRec.status !== 'EXACT_MATCH_VERIFIED' &&
              verifRec.status !== 'NORMALIZED_MATCH_VERIFIED')
          ) {
            return false;
          }

          return true;
        };

        const hasVerifiedMaterialOmission = authoritativeSupport.some(
          isComparisonVerifiedMaterialOmission,
        );

        if (hasVerifiedMaterialOmission) {
          claim.framingStatus = 'MISLEADING_OMISSION';
        } else {
          // Check if any authoritative support explicitly confirms accurate framing or evaluated absence of omission
          const hasAffirmativeAccurateFraming = authoritativeSupport.some((comp) => {
            const framing = comp.framingMetadata ?? extractFramingMetadata(comp);
            if (!framing) return false;
            return (
              (framing.proposedFraming === 'ACCURATELY_FRAMED' ||
                framing.verificationOutcome === 'ACCURATELY_FRAMED' ||
                (!framing.hasMaterialOmission && framing.verificationOutcome !== 'UNDETERMINED')) &&
              !comp.divergenceNotes.includes('[FRAMING:MISLEADING_OMISSION]')
            );
          });

          // Invariant: Do not silently convert missing framing metadata into ACCURATELY_FRAMED
          claim.framingStatus = hasAffirmativeAccurateFraming
            ? 'ACCURATELY_FRAMED'
            : 'UNDETERMINED';
        }
      }
      // 4f. Authoritative contradiction with no authoritative support
      else if (authoritativeContradict.length > 0 && authoritativeSupport.length === 0) {
        claim.factualStatus = 'FACTUALLY_INACCURATE';
        // Invariant: An inaccurate claim is NOT a misleading omission.
        claim.framingStatus = 'UNDETERMINED';
      }
      // 4g. Fallback for insufficient evidence or unevaluated claims
      else {
        claim.factualStatus = 'UNVERIFIABLE';
        claim.framingStatus = 'UNDETERMINED';
        const claimComparisons = input.comparisons.filter((c) => c.claimId === claim.id);
        if (claimComparisons.length === 0 && !claim.contextNotes) {
          claim.contextNotes =
            'Evaluation omitted: Candidate source comparisons were skipped due to provider request budget preservation before evidence could be evaluated.';
        }
      }
    }

    return {
      verifications,
      citations,
      enforcedComparisons,
      updatedClaims: input.claims,
      uncertaintyNotes: Array.from(new Set(stageUncertaintyNotes)),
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
