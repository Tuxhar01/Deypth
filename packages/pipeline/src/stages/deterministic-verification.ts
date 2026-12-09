import {
  analyzeStatementNumbers,
  checkStatementNumericalIntegrity,
  extractFramingMetadata,
  DECREASE_REGEX,
  INCREASE_REGEX,
  type DirectionalAssertion,
  type AtomicClaim,
  type ClaimUncertaintyCode,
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
import {
  assessFactualEvidence,
  classifyEvidenceSource,
  isFramingEligibleSource,
  type EvidenceItem,
  type FactualEvidenceAssessment,
} from '../policy/evidence-policy';

/**
 * Records why a claim could not be concluded, on the claim itself. Reasons are never promoted
 * to investigation-level notes: they describe this claim only.
 */
function addUncertaintyReason(
  claim: AtomicClaim,
  code: ClaimUncertaintyCode,
  message: string,
): void {
  const reasons = claim.uncertaintyReasons ?? [];
  if (!reasons.some((r) => r.code === code && r.message === message)) {
    reasons.push({ code, message });
  }
  claim.uncertaintyReasons = reasons;
}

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
    const assessmentsByClaim = new Map<string, FactualEvidenceAssessment>();

    // Check statement-level numerical integrity (directional & percentage-point arithmetic)
    let statementDirectionalAssertion: DirectionalAssertion | undefined;
    let statementPpFindings: ReturnType<typeof analyzeStatementNumbers>['items'] = [];
    if (input.statement) {
      const stmtNumCheck = checkStatementNumericalIntegrity(input.statement);
      if (
        !stmtNumCheck.isInternallyConsistent &&
        stmtNumCheck.directionalAssertion &&
        !stmtNumCheck.directionalAssertion.isConsistent
      ) {
        statementDirectionalAssertion = stmtNumCheck.directionalAssertion;
      }
      statementPpFindings = analyzeStatementNumbers(input.statement).items.filter(
        (f) => f.category === 'PERCENTAGE_POINT_CONFUSION' && f.status === 'ESTABLISHED',
      );
    }

    for (const claim of input.claims) {
      // Always initialize confidence with UNCALIBRATED status; never invent empirical calibration
      claim.uncertaintyReasons = undefined;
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

      // Check percentage-point vs relative-percentage arithmetic contradiction (e.g. 10% to 8% called "20 percentage points")
      const claimPpFinding =
        analyzeStatementNumbers(claim.claimText).items.find(
          (f) => f.category === 'PERCENTAGE_POINT_CONFUSION' && f.status === 'ESTABLISHED',
        ) ??
        statementPpFindings.find((f) => {
          const phrase = f.span.text.trim().toLowerCase();
          return (
            phrase.length > 0 &&
            (claim.claimText.toLowerCase().includes(phrase) ||
              /\bpercentage[\s-]+points?\b/i.test(claim.claimText))
          );
        });
      if (claimPpFinding) {
        claim.factualStatus = 'FACTUALLY_INACCURATE';
        claim.framingStatus = 'UNDETERMINED';
        const ppMsg = `Internal numerical contradiction (computed from submitted figures assuming shared measurement scope; underlying figures not externally verified): ${claimPpFinding.explanation}`;
        claim.contextNotes = claim.contextNotes ? `${claim.contextNotes}; ${ppMsg}` : ppMsg;
        stageUncertaintyNotes.push(ppMsg);
        addUncertaintyReason(
          claim,
          'INSUFFICIENT_EVIDENCE',
          'Computed from submitted figures assuming both describe the same measure; external accuracy of the underlying figures was not verified.',
        );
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
          // Name the real cause: deadline reserve, provider failure, or request budget.
          let omittedCode: ClaimUncertaintyCode = 'EVIDENCE_NOT_EVALUATED_BUDGET';
          let omittedMsg =
            'Evaluation omitted: Candidate source comparisons were skipped due to provider request budget preservation before evidence could be evaluated.';
          if ((claimMetrics?.deadlineSkippedComparisons ?? 0) > 0) {
            omittedCode = 'EVIDENCE_NOT_EVALUATED_DEADLINE';
            omittedMsg =
              'Evaluation omitted: Candidate source comparisons were not run because the wall-clock time reserved for statement framing was reached before evidence could be evaluated.';
          } else if ((claimMetrics?.failedComparisons ?? 0) > 0) {
            omittedCode = 'EVIDENCE_NOT_EVALUATED_PROVIDER';
            omittedMsg =
              'Evaluation incomplete: Candidate source comparisons failed because the AI provider was unavailable or timed out before evidence could be evaluated.';
          }
          claim.contextNotes = claim.contextNotes
            ? `${claim.contextNotes}; ${omittedMsg}`
            : omittedMsg;
          stageUncertaintyNotes.push(omittedMsg);
          addUncertaintyReason(claim, omittedCode, omittedMsg);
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
            addUncertaintyReason(claim, 'EVIDENCE_TANGENTIAL', irrelevantMsg);
          } else if (isAmbiguous) {
            const ambiguousMsg = `Claim "${claim.claimText.slice(0, 60)}" is ambiguous or subjective and cannot be evaluated factually.`;
            stageUncertaintyNotes.push(ambiguousMsg);
            addUncertaintyReason(claim, 'AMBIGUOUS_CLAIM', ambiguousMsg);
          } else {
            addUncertaintyReason(
              claim,
              'INSUFFICIENT_EVIDENCE',
              'No verified comparison evidence was available for this claim.',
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
        addUncertaintyReason(claim, 'TEMPORAL_UNCERTAINTY', temporalMsg);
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
        addUncertaintyReason(claim, 'EVIDENCE_TANGENTIAL', irrelevantMsg);
        continue;
      }

      // Build evidence items for the centralized policy. One comparison per source, and the
      // verified quotation relied upon is attached so shared-origin signals can be checked.
      const evidenceItems: EvidenceItem[] = [];
      for (const comp of validComparisons) {
        const source = sourceMap.get(comp.sourceId);
        if (!source) continue;
        evidenceItems.push({
          stance: comp.semanticStance === 'SUPPORTS' ? 'SUPPORTS' : 'CONTRADICTS',
          context: {
            source,
            snapshot: snapshotMap.get(source.id),
            quote: comp.matchedSpans[0]?.exactText,
          },
        });
      }
      const assessment = assessFactualEvidence(evidenceItems);
      assessmentsByClaim.set(claim.id, assessment);
      const establishingIds = new Set(assessment.establishingSourceIds);
      const hasEstablishedContradiction =
        assessment.outcome === 'CONTRADICTED' && establishingIds.size > 0;

      // 4b. If claim is inherently ambiguous/subjective and not objectively refuted, it cannot be certified accurate
      if (isAmbiguous && !hasEstablishedContradiction) {
        claim.factualStatus = 'UNVERIFIABLE';
        claim.framingStatus = 'UNDETERMINED';
        const ambMsg = `Claim "${claim.claimText.slice(0, 60)}" is ambiguous or subjective and cannot be evaluated factually.`;
        if (!claim.contextNotes || !claim.contextNotes.includes(ambMsg)) {
          stageUncertaintyNotes.push(ambMsg);
        }
        addUncertaintyReason(claim, 'AMBIGUOUS_CLAIM', ambMsg);
        continue;
      }

      // 4c. Conflicting eligible evidence: a definitive conclusion is not drawn from a disputed record
      if (assessment.outcome === 'CONFLICTING') {
        claim.factualStatus = 'UNVERIFIABLE';
        claim.framingStatus = 'UNDETERMINED';
        const conflictMsg =
          'Conflicting credible evidence: eligible sources provide conflicting assertions on this claim; status is disputed and remains unverifiable. Eligibility does not imply the sources are editorially independent.';
        claim.contextNotes = claim.contextNotes
          ? `${claim.contextNotes}; ${conflictMsg}`
          : conflictMsg;
        stageUncertaintyNotes.push(conflictMsg);
        addUncertaintyReason(claim, 'CONFLICTING_EVIDENCE', conflictMsg);
      }
      // 4d. Evidence that cannot establish a definitive conclusion (symmetrical for support and contradiction)
      else if (assessment.outcome === 'INSUFFICIENT') {
        claim.factualStatus = 'UNVERIFIABLE';
        claim.framingStatus = 'UNDETERMINED';
        if (assessment.reason === 'UNCORROBORATED_SECONDARY_SOURCE') {
          const uncorroboratedMsg =
            assessment.blockedCorroborationSignals.length > 0
              ? 'Verified secondary sources were found, but meaningful independent corroboration could not be established (shared-origin signals were detected); insufficient for a definitive conclusion.'
              : 'Only a single verified secondary source addresses this claim; meaningful corroboration from a second verified source is required for a definitive conclusion.';
          claim.contextNotes = claim.contextNotes
            ? `${claim.contextNotes}; ${uncorroboratedMsg}`
            : uncorroboratedMsg;
          stageUncertaintyNotes.push(uncorroboratedMsg);
          addUncertaintyReason(claim, 'UNCORROBORATED_SECONDARY_SOURCE', uncorroboratedMsg);
        } else {
          const unverifiedMsg =
            'Evidence is solely from unverified, self-published, or third-party source(s) whose editorial oversight has not been established; insufficient to certify factual truth.';
          claim.contextNotes = claim.contextNotes
            ? `${claim.contextNotes}; ${unverifiedMsg}`
            : unverifiedMsg;
          stageUncertaintyNotes.push(unverifiedMsg);
          addUncertaintyReason(claim, 'INELIGIBLE_SOURCES_ONLY', unverifiedMsg);
        }
      }
      // 4e. Established support, or corroborated secondary support, with no eligible contradiction
      else if (assessment.outcome === 'SUPPORTED') {
        claim.factualStatus = 'FACTUALLY_ACCURATE';

        const isComparisonVerifiedMaterialOmission = (comp: ClaimSourceComparison): boolean => {
          if (comp.comparisonStatus !== 'VERIFIED' || comp.semanticStance !== 'SUPPORTS') {
            return false;
          }

          // Material omissions need framing-eligible evidence. This is stricter than factual
          // verdicts: a corroborated secondary source cannot substantiate an omission.
          if (!isFramingEligibleSource(sourceMap.get(comp.sourceId))) {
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

        const establishingSupport = validComparisons.filter(
          (c) => c.semanticStance === 'SUPPORTS' && establishingIds.has(c.sourceId),
        );
        const hasVerifiedMaterialOmission = establishingSupport.some(
          isComparisonVerifiedMaterialOmission,
        );

        if (hasVerifiedMaterialOmission) {
          claim.framingStatus = 'MISLEADING_OMISSION';
        } else {
          // Check if any establishing support explicitly confirms accurate framing or evaluated absence of omission
          const hasAffirmativeAccurateFraming = establishingSupport.some((comp) => {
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
      // 4f. Established contradiction, or corroborated secondary contradiction, with no eligible support
      else if (assessment.outcome === 'CONTRADICTED') {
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

    annotateCitationRoles(
      citations,
      enforcedComparisons,
      input.claims,
      sourceMap,
      assessmentsByClaim,
    );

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

/**
 * Records what each verified citation did for its claim's verdict, from the evidence policy's own
 * assessment. Nothing is removed: conflicting and ineligible quotations stay in the report with
 * their role, so a reader can see what established a verdict and what was excluded and why.
 */
export function annotateCitationRoles(
  citations: CitationRecord[],
  comparisons: ClaimSourceComparison[],
  claims: AtomicClaim[],
  sources: Map<string, EvidenceSource>,
  assessments: Map<string, FactualEvidenceAssessment>,
): void {
  const stanceOf = new Map<string, 'SUPPORTS' | 'CONTRADICTS'>();
  for (const c of comparisons) {
    if (c.semanticStance === 'SUPPORTS' || c.semanticStance === 'CONTRADICTS') {
      stanceOf.set(`${c.claimId}|${c.sourceId}`, c.semanticStance);
    }
  }
  const claimById = new Map(claims.map((c) => [c.id, c]));
  for (const cit of citations) {
    const source = sources.get(cit.sourceId);
    const evidenceClass = classifyEvidenceSource(source);
    const stance = stanceOf.get(`${cit.claimId}|${cit.sourceId}`);
    const claim = claimById.get(cit.claimId);
    const assessment = assessments.get(cit.claimId);
    cit.stance = stance;
    cit.evidenceClass = evidenceClass;
    cit.isContextualSource = Boolean(
      source?.isContextual && !(source.discoveredForClaimIds ?? []).includes(cit.claimId),
    );

    if (!assessment) {
      cit.verdictRole = 'VERDICT_NOT_FROM_SOURCES';
      continue;
    }
    const definitive =
      claim?.factualStatus === 'FACTUALLY_ACCURATE' ||
      claim?.factualStatus === 'FACTUALLY_INACCURATE';
    const verdictStance =
      assessment.outcome === 'SUPPORTED'
        ? 'SUPPORTS'
        : assessment.outcome === 'CONTRADICTED'
          ? 'CONTRADICTS'
          : undefined;
    if (evidenceClass === 'UNVERIFIED') {
      cit.verdictRole =
        definitive &&
        verdictStance !== undefined &&
        stance !== undefined &&
        stance !== verdictStance
          ? 'OPPOSED_TO_VERDICT_INELIGIBLE'
          : 'INELIGIBLE_SOURCE';
    } else if (definitive && assessment.establishingSourceIds.includes(cit.sourceId)) {
      cit.verdictRole = 'ESTABLISHED_VERDICT';
    } else if (assessment.outcome === 'CONFLICTING') {
      cit.verdictRole = 'CONFLICTING';
    } else {
      cit.verdictRole = 'ELIGIBLE_NOT_DECISIVE';
    }
  }
}
