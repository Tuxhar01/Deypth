'use client';

import { CITATION_ROLE_META, citationStanceLabel } from '../lib/citation-roles';
import React, { useState } from 'react';
import type { LensAnalysis } from '@ghostwriter/core';
import type { InvestigationResponse } from '../lib/api-types';
import { claimRegionLabel, inputDocumentLines } from '../lib/input-document-format';
import { lensLines, lineageLines } from '../lib/analysis-format';
import {
  INVESTIGATION_STATUS_META,
  FACTUAL_STATUS_META,
  FRAMING_STATUS_META,
  PERSISTENCE_STATUS_LABEL,
  STATEMENT_FRAMING_OUTCOME_META,
  humanizeEnumCode,
} from '../lib/status-labels';
import { ClaimAssessmentCard } from './ClaimAssessmentCard';
import { EvidenceCitationCard } from './EvidenceCitationCard';
import { SourceCard } from './SourceCard';

export interface InvestigationSummaryProps {
  response: InvestigationResponse;
  onReset: () => void;
  lens?: LensAnalysis | null;
  lensCounts?: { findings: number; questions: number; computations: number };
  challengesCount?: number;
  canChallenge?: boolean;
  onOpenClaims?: () => void;
  onOpenLens?: () => void;
  onOpenChallenge?: (claimId?: string) => void;
  onOpenTrace?: (refId: string) => void;
}

/** Labels for evidence-linked narrative sentences. Shared by the UI and the clipboard text. */
export const NARRATIVE_KIND_LABEL: Record<
  'VERIFIED_CONTEXT' | 'INTERPRETATION' | 'CALCULATION' | 'UNVERIFIED',
  string
> = {
  VERIFIED_CONTEXT: '[Verified context]',
  INTERPRETATION: '[Model interpretation]',
  CALCULATION: '[Deterministic calculation]',
  UNVERIFIED: '[Removed: unsupported]',
};

/**
 * The models that produced this report. When routing used any model besides the primary, every
 * provider and model that served a call is listed, so a fallback is never shown as the primary.
 */
export function modelProvenanceLabel(p: InvestigationResponse['modelProvenance']): string {
  const used = p.providersUsed ?? [];
  const onlyPrimary =
    used.length === 0 || (used.length === 1 && used[0]!.endsWith(`:${p.actualModel}`));
  return onlyPrimary ? p.actualModel : `${used.join(', ')} (fallback routing used)`;
}

/**
 * Formats an investigation result into a canonical clipboard summary string,
 * ensuring claim indices match the 1-based numbering rendered in the UI.
 */
export function formatInvestigationSummaryText(response: InvestigationResponse): string {
  const durationSec = (response.durationMs / 1000).toFixed(1);
  const primaryClaim = response.claims[0];
  const accurateCount = response.claims.filter(
    (c) => c.factualStatus === 'FACTUALLY_ACCURATE',
  ).length;
  const inaccurateCount = response.claims.filter(
    (c) => c.factualStatus === 'FACTUALLY_INACCURATE',
  ).length;
  const unverifiableCount = response.claims.filter(
    (c) => c.factualStatus === 'UNVERIFIABLE',
  ).length;

  return [
    `DEYPTH INVESTIGATION REPORT`,
    `Generated: ${response.generatedAt}`,
    `Submitted Statement: "${response.submittedText}"`,
    `Status: ${response.status}`,
    `Extracted Claims: ${response.claims.length}`,
    response.claims.length > 1
      ? `Claim Findings: ${accurateCount} accurate, ${inaccurateCount} inaccurate, ${unverifiableCount} unverifiable`
      : `Claim Finding: ${primaryClaim?.factualStatus ?? 'N/A'}`,
    `Sources Retrieved: ${response.sources.length}`,
    response.evidenceCoverage
      ? `Evidence Coverage: ${response.evidenceCoverage.evaluatedSources}/${response.evidenceCoverage.atomicSourcesCount ?? response.evidenceCoverage.totalDiscoveredSources} atomic sources evaluated (${response.evidenceCoverage.skippedComparisons} comparisons omitted; ${response.sources.length} total retrieved)`
      : `Evidence Coverage: ${response.sources.length}/${response.sources.length} sources evaluated`,
    `Verified Citations: ${response.citations.length}`,
    `Evidence Sufficient: ${response.hasSufficientEvidence ? (response.evidenceCoverage?.isBudgetExhausted ? 'Yes (Partial Coverage — Budget Capped)' : 'Yes') : 'No'}`,
    `Duration: ${durationSec}s`,
    `Model: ${modelProvenanceLabel(response.modelProvenance)}`,
    `Summary: ${response.summary}`,
    response.statementFraming
      ? `Statement Framing: ${response.statementFraming.framingClassification} (Evidence Outcome: ${response.statementFraming.evidenceOutcome} — ${
          response.statementFraming.evidenceOutcome === 'NO_OMISSION_OBSERVED'
            ? 'No material omission or framing distortion was observed within the evaluated sample of contextual evidence (sample observation; not an exhaustive guarantee of complete framing)'
            : response.statementFraming.evidenceOutcome === 'CRYPTOGRAPHICALLY_VERIFIED'
              ? `${response.statementFraming.explanation} [Quotation verified against captured snapshot text; proves snapshot containment, not semantic truth]`
              : response.statementFraming.explanation
        })${
          response.statementFraming.proposedFraming !==
          response.statementFraming.framingClassification
            ? ` [Proposed Category: ${response.statementFraming.proposedFraming} — unconfirmed]`
            : ''
        }`
      : '',
    response.statementFraming?.missingContext
      ? response.statementFraming.isVerified &&
        response.statementFraming.semanticSupportVerified &&
        response.statementFraming.framingClassification !== 'UNDETERMINED'
        ? `Substantiated Missing Context: ${response.statementFraming.missingContext}`
        : `Proposed Missing Context (Unsubstantiated): ${response.statementFraming.missingContext} [Not substantiated by eligible evidence]`
      : '',
    ...(response.statementFraming?.narrativeSegments ?? [])
      .filter((s) => s.kind !== 'UNVERIFIED')
      .map((s) => `Framing Narrative ${NARRATIVE_KIND_LABEL[s.kind]}: ${s.text}`),
    (response.statementFraming?.unsupportedAssertionsRemoved ?? 0) > 0
      ? `Framing Narrative: ${response.statementFraming!.unsupportedAssertionsRemoved} unsupported sentence(s) removed`
      : '',
    ...response.claims.flatMap((c, idx) =>
      c.contextNotes?.toLowerCase().includes('internal numerical contradiction')
        ? [
            `Claim Contradiction Note: Claim #${idx + 1} (${c.claimText.slice(0, 50)}...): Evaluated via internal mathematical reasoning (no external citations required)`,
          ]
        : [],
    ),
    ...response.citations.map((cit, idx) => {
      const claimIdx = response.claims.findIndex((c) => c.id === cit.claimId);
      const role = cit.verdictRole
        ? CITATION_ROLE_META[cit.verdictRole].label
        : 'Role not recorded';
      return `Citation #${idx + 1} (claim #${claimIdx + 1}): ${citationStanceLabel(cit)}; ${role}`;
    }),
    response.uncertaintyNotes ? `Uncertainty Notes: ${response.uncertaintyNotes}` : '',
    ...response.claims.flatMap((c, idx) =>
      (c.uncertaintyReasons ?? []).map(
        (r) => `Claim #${idx + 1} Uncertainty (${r.code}): ${r.message}`,
      ),
    ),
    response.evidenceCoverage?.isComplete === false
      ? 'Investigation Completeness: Incomplete (findings reflect only the evidence that could be evaluated)'
      : '',
    ...(response.technicalNotices ?? []).map((n) => `Technical Notice (${n.code}): ${n.message}`),
    ...(response.inputDocument
      ? inputDocumentLines(response.inputDocument).map(
          (l) => `Submitted Document ${l.label}: ${l.value}`,
        )
      : []),
    ...response.claims.flatMap((c, idx) => {
      const where = claimRegionLabel(c);
      return where ? [`Claim #${idx + 1} Location in Submitted Document: ${where}`] : [];
    }),
    ...(response.lens ? lensLines(response.lens) : []),
    ...(response.sourceLineage
      ? lineageLines(
          response.sourceLineage,
          (id) => response.sources.find((s) => s.id === id)?.title ?? id,
        )
      : []),
  ]
    .filter(Boolean)
    .join('\n');
}

export function InvestigationSummary({
  response,
  onReset,
  lens,
  lensCounts,
  challengesCount = 0,
  canChallenge = false,
  onOpenClaims,
  onOpenLens,
  onOpenChallenge,
  onOpenTrace,
}: InvestigationSummaryProps) {
  const [copied, setCopied] = useState(false);

  const technicalNotices = response.technicalNotices ?? [];
  // Legacy responses carry no notices and are treated as provider incidents.
  const isProviderIncident =
    technicalNotices.length === 0 ||
    technicalNotices.some(
      (n) =>
        n.code === 'PROVIDER_UNAVAILABLE' ||
        n.code === 'PROVIDER_RATE_LIMITED' ||
        n.code === 'REQUEST_TIMEOUT',
    );

  const statusMeta = INVESTIGATION_STATUS_META[response.status] ?? {
    label: response.status,
    description: 'Outcome reported by investigation pipeline.',
    variant: 'info' as const,
  };

  const durationSec = (response.durationMs / 1000).toFixed(1);
  const primaryClaim = response.claims[0];
  const factualMeta = primaryClaim ? FACTUAL_STATUS_META[primaryClaim.factualStatus] : undefined;

  const accurateCount = response.claims.filter(
    (c) => c.factualStatus === 'FACTUALLY_ACCURATE',
  ).length;
  const inaccurateCount = response.claims.filter(
    (c) => c.factualStatus === 'FACTUALLY_INACCURATE',
  ).length;
  const unverifiableCount = response.claims.filter(
    (c) => c.factualStatus === 'UNVERIFIABLE',
  ).length;
  const partiallyAccurateCount = response.claims.filter(
    (c) => c.factualStatus === 'PARTIALLY_ACCURATE',
  ).length;

  const hasMixedFactualOutcomes =
    response.claims.length > 1 &&
    [accurateCount, inaccurateCount, unverifiableCount, partiallyAccurateCount].filter(
      (cnt) => cnt > 0,
    ).length > 1;

  const hasInaccurateClaim = inaccurateCount > 0;

  // Canonical statement-level framing takes precedence over individual atomic claim framing
  const canonicalFraming = response.statementFraming
    ? response.statementFraming.framingClassification
    : primaryClaim?.framingStatus;
  const canonicalFramingMeta = canonicalFraming
    ? FRAMING_STATUS_META[canonicalFraming as keyof typeof FRAMING_STATUS_META]
    : undefined;

  const handleCopySummary = async () => {
    try {
      const textToCopy = formatInvestigationSummaryText(response);

      await navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // clipboard might not be available
    }
  };

  return (
    <section aria-labelledby="investigation-result-heading" className="investigation-results-wrap">
      {response.isDemoExample && (
        <div className="demo-provenance-banner" role="status">
          <span className="demo-pill">
            {response.demoProvenanceType === 'DIAGNOSTIC_OFFLINE_FIXTURE'
              ? 'DIAGNOSTIC FIXTURE'
              : 'OFFLINE FIXTURE'}
          </span>
          <div className="demo-provenance-content">
            <span className="demo-provenance-text">
              {response.provenance ?? 'Pre-computed authentic investigation for offline review.'}
            </span>
            {response.demoDisclaimer && (
              <p className="demo-provenance-disclaimer">{response.demoDisclaimer}</p>
            )}
          </div>
        </div>
      )}

      {/* Top Banner / Status Overview */}
      <div className={`status-banner banner-${statusMeta.variant}`}>
        <div className="banner-header">
          <div className="banner-title-group">
            <span className={`status-indicator-dot dot-${statusMeta.variant}`} aria-hidden="true" />
            <h2 id="investigation-result-heading" className="banner-status-title">
              {statusMeta.label}
            </h2>
          </div>
          <span className="banner-timestamp">
            {new Date(response.generatedAt).toLocaleString()}
          </span>
        </div>
        <p className="banner-description">{statusMeta.description}</p>

        {response.status === 'PARTIAL_FAILURE' && (
          <div className="partial-failure-warning-box" role="alert">
            <p className="warning-title">
              {isProviderIncident
                ? 'Partial Upstream Provider Incident:'
                : 'Incomplete Investigation:'}
            </p>
            <p className="warning-text">
              {isProviderIncident
                ? 'One or more external candidate sources could not be processed due to transient upstream AI provider errors (e.g. temporary service demand spikes). The report below reflects verified evidence successfully recovered from remaining verified sources.'
                : 'Some work was stopped early to stay within the investigation time or request limits. The report below reflects only the evidence that could be evaluated, and is not an exhaustive review.'}
            </p>
          </div>
        )}

        {technicalNotices.length > 0 && (
          <div className="budget-coverage-warning-box" role="status">
            <p className="warning-title">Technical Notices:</p>
            <ul className="warning-text">
              {technicalNotices.map((notice) => (
                <li key={`${notice.code}-${notice.message}`}>{notice.message}</li>
              ))}
            </ul>
          </div>
        )}

        {response.status === 'INSUFFICIENT_EVIDENCE' && (
          <div className="insufficient-evidence-box">
            <p className="insufficient-title">Evidence Notice:</p>
            <p className="insufficient-text">
              The search and retrieval pipeline did not identify verifiable quotations with
              sufficient certainty to corroborate or refute the claim. <strong>Note:</strong> Lack
              of evidence is not proof that the statement is false.
            </p>
          </div>
        )}

        {response.status === 'EVALUATION_INCOMPLETE' && (
          <div className="budget-coverage-warning-box" role="alert">
            <p className="warning-title">Evaluation Incomplete Notice:</p>
            <p className="warning-text">
              {`The investigation discovered ${response.claims.length} claim(s) and retrieved ${response.sources.length} source(s), but evidence comparison could not be completed within the allocated provider quota. Claims remain unverified. No ungrounded conclusions were synthesized.`}
            </p>
          </div>
        )}

        {response.evidenceCoverage?.isBudgetExhausted && (
          <div className="budget-coverage-warning-box" role="status">
            <p className="warning-title">Partial Evidence Coverage (Budget Limit):</p>
            <p className="warning-text">
              {`The evidence comparison budget was reached (${response.evidenceCoverage.evaluatedSources} of ${response.evidenceCoverage.totalDiscoveredSources} sources evaluated; ${response.evidenceCoverage.skippedComparisons} comparison(s) omitted). Execution completed successfully, but some secondary sources were not evaluated. Findings reflect evaluated sources only.`}
            </p>
          </div>
        )}
      </div>

      {response.inputDocument && (
        <section aria-labelledby="input-document-heading" className="executive-summary-card">
          <h3 id="input-document-heading" className="section-title">
            Submitted document
          </h3>
          <dl>
            {inputDocumentLines(response.inputDocument).map((l) => (
              <React.Fragment key={l.label}>
                <dt>{l.label}</dt>
                <dd style={{ overflowWrap: 'anywhere' }}>{l.value}</dd>
              </React.Fragment>
            ))}
          </dl>
          {response.inputDocument.warnings.length > 0 && (
            <ul aria-label="Extraction warnings">
              {response.inputDocument.warnings.slice(0, 10).map((w, i) => (
                <li key={`${w.code}-${i}`}>
                  {w.page ? `Page ${w.page}: ` : ''}
                  {w.message}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Main 2-Column Responsive Workspace Grid */}
      <div className="workspace-results-grid">
        {/* Left Primary Column: Findings, Claims, Verified Citations */}
        <div className="results-main-col">
          {/* Executive Summary Card */}
          <div className="executive-summary-card">
            <div className="card-header-clean">
              <p className="report-question-eyebrow">1. What did Deypth find?</p>
              <h3 className="section-title">Investigation Summary</h3>
            </div>

            {/* Assessment Hierarchy Highlights */}
            <div className="assessment-hierarchy-strip">
              <div className="hierarchy-claim-preview">
                <span className="hierarchy-label">Investigated Statement:</span>
                <p className="hierarchy-claim-text">&ldquo;{response.submittedText}&rdquo;</p>
              </div>
              <div className="hierarchy-verdict-badges">
                <div className="hierarchy-badge-item">
                  <span className="hierarchy-sublabel">Extracted Claims:</span>
                  <span className="badge-status badge-info">
                    {`${response.claims.length} Claim${response.claims.length === 1 ? '' : 's'}`}
                  </span>
                </div>
                {primaryClaim && (
                  <div className="hierarchy-badge-item">
                    <span className="hierarchy-sublabel">
                      {hasMixedFactualOutcomes
                        ? 'Claim Factual Outcomes:'
                        : 'Primary Claim Status:'}
                    </span>
                    <span
                      className={`badge-status badge-${
                        hasMixedFactualOutcomes
                          ? hasInaccurateClaim
                            ? 'danger'
                            : 'warning'
                          : (factualMeta?.variant ?? 'neutral')
                      }`}
                    >
                      {hasMixedFactualOutcomes
                        ? hasInaccurateClaim
                          ? `Mixed Outcomes (${inaccurateCount} Inaccurate, ${accurateCount} Accurate${unverifiableCount > 0 ? `, ${unverifiableCount} Unverifiable` : ''})`
                          : `Mixed Outcomes (${accurateCount} Accurate, ${unverifiableCount} Unverifiable)`
                        : (factualMeta?.label ?? primaryClaim.factualStatus)}
                    </span>
                  </div>
                )}
                <div className="hierarchy-badge-item">
                  <span className="hierarchy-sublabel">Evidence Verified:</span>
                  <span className="badge-status badge-info">
                    {response.evidenceCoverage
                      ? `${response.citations.length} Citations / ${response.evidenceCoverage.evaluatedSources} of ${response.evidenceCoverage.atomicSourcesCount ?? response.evidenceCoverage.totalDiscoveredSources} Atomic Sources Evaluated`
                      : `${response.citations.length} Citations / ${response.sources.length} Sources`}
                  </span>
                </div>
              </div>
            </div>

            <p className="summary-paragraph">{response.summary}</p>

            {(onOpenLens || onOpenChallenge || onOpenTrace || onOpenClaims) && (
              <div
                className="discovery-box"
                role="region"
                aria-label="Contextual intelligence and next steps"
              >
                <p className="discovery-title">
                  Explore evidence and context (uses stored data; no new search unless you start a
                  Challenge)
                </p>
                <div className="discovery-actions">
                  {onOpenClaims && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={onOpenClaims}
                    >
                      Inspect claims ({response.claims.length})
                    </button>
                  )}
                  {onOpenLens && (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={onOpenLens}>
                      {lensCounts && (lensCounts.findings > 0 || lensCounts.computations > 0)
                        ? `Missing context & math in Lens (${lensCounts.findings} finding(s), ${lensCounts.computations} calc(s))`
                        : `Context & calculations in Lens (${lens?.findings.length ?? 0} item(s))`}
                    </button>
                  )}
                  {onOpenChallenge && canChallenge && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() =>
                        onOpenChallenge(
                          response.claims.find((c) => c.factualStatus === 'UNVERIFIABLE')?.id ??
                            response.claims[0]?.id,
                        )
                      }
                    >
                      Test counterevidence in Challenge ({challengesCount})
                    </button>
                  )}
                  {onOpenTrace && response.claims[0] && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => onOpenTrace(response.claims[0]!.id)}
                    >
                      Explore graph in Trace
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Overall Statement Framing Section */}
          {response.statementFraming && (
            <div className="statement-framing-card" data-testid="statement-framing-section">
              <div className="card-header-clean">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <span className="eyebrow-mini">DOCUMENT-LEVEL FRAMING SYNTHESIS</span>
                  <span
                    className="badge-status badge-neutral"
                    style={{
                      fontSize: '0.68rem',
                      padding: '0.1rem 0.45rem',
                      textTransform: 'uppercase',
                    }}
                  >
                    Experimental / Beta
                  </span>
                </div>
                <h3 className="section-title">Overall Statement Framing</h3>
              </div>

              <div className="statement-framing-body">
                <div className="statement-framing-badge-row">
                  <span className="hierarchy-sublabel">Framing Verdict:</span>
                  <span
                    className={`badge-status badge-framing-${response.statementFraming.framingClassification.toLowerCase()}`}
                  >
                    {canonicalFramingMeta?.label ??
                      humanizeEnumCode(response.statementFraming.framingClassification)}
                  </span>
                  <span
                    className="badge-status badge-info"
                    title={
                      STATEMENT_FRAMING_OUTCOME_META[response.statementFraming.evidenceOutcome]
                        ?.description ?? response.statementFraming.evidenceOutcome
                    }
                  >
                    {STATEMENT_FRAMING_OUTCOME_META[response.statementFraming.evidenceOutcome]
                      ?.label ?? response.statementFraming.evidenceOutcome.replace(/_/g, ' ')}
                  </span>
                  {response.statementFraming.isVerified && (
                    <span
                      className="badge-status badge-success"
                      title={
                        response.isDemoExample
                          ? 'Passage verified within deterministic offline fixture'
                          : 'Quotation verified deterministically against captured source snapshot using SHA-256 (proves snapshot text containment, not semantic truth)'
                      }
                    >
                      {response.isDemoExample &&
                      response.demoProvenanceType !== 'AUTHENTIC_LIVE_RUN'
                        ? 'Deterministic Offline Fixture'
                        : 'Quotation verified against captured source'}
                    </span>
                  )}
                </div>

                <div className="statement-framing-block">
                  <span className="hierarchy-sublabel">Original Statement Implication:</span>
                  <p className="statement-framing-implication">
                    {response.statementFraming.materialImplication}
                  </p>
                </div>

                <div className="statement-framing-block">
                  <span className="hierarchy-sublabel">Framing Assessment &amp; Explanation:</span>
                  <p className="statement-framing-explanation">
                    {response.statementFraming.explanation}
                    {response.statementFraming.evidenceOutcome === 'NO_OMISSION_OBSERVED' &&
                      !response.statementFraming.explanation
                        .toLowerCase()
                        .includes('not an exhaustive') &&
                      !response.statementFraming.explanation
                        .toLowerCase()
                        .includes('does not guarantee') &&
                      ' (Limited observation over evaluated sample; does not guarantee exhaustive or complete framing accuracy.)'}
                  </p>
                </div>

                {response.statementFraming.missingContext && (
                  <div
                    className={`statement-framing-omission-box ${
                      response.statementFraming.isVerified &&
                      response.statementFraming.semanticSupportVerified &&
                      response.statementFraming.framingClassification !== 'UNDETERMINED'
                        ? 'substantiated'
                        : 'unverified'
                    }`}
                  >
                    <span className="omission-box-label">
                      {response.statementFraming.isVerified &&
                      response.statementFraming.semanticSupportVerified &&
                      response.statementFraming.framingClassification !== 'UNDETERMINED'
                        ? 'Substantiated Missing Context / Baseline:'
                        : 'Proposed Missing Context (Unsubstantiated / Unverified):'}
                    </span>
                    <p className="omission-box-text">{response.statementFraming.missingContext}</p>
                    {(!response.statementFraming.isVerified ||
                      !response.statementFraming.semanticSupportVerified ||
                      response.statementFraming.framingClassification === 'UNDETERMINED') && (
                      <p className="omission-unverified-notice">
                        Notice: This omission was hypothesized during preliminary analysis but
                        lacked verified, eligible evidence. It is not an established finding.
                      </p>
                    )}
                  </div>
                )}

                {response.statementFraming.narrativeSegments &&
                  response.statementFraming.narrativeSegments.length > 0 && (
                    <div className="statement-framing-segments">
                      <span className="hierarchy-sublabel">Evidence-linked explanation:</span>
                      <ul className="narrative-segment-list">
                        {response.statementFraming.narrativeSegments
                          .filter((s) => s.kind !== 'UNVERIFIED')
                          .map((s, i) => (
                            <li key={`${s.field}-${i}`} data-segment-kind={s.kind}>
                              <span className="narrative-segment-kind">
                                {NARRATIVE_KIND_LABEL[s.kind]}
                              </span>{' '}
                              {s.text}
                            </li>
                          ))}
                      </ul>
                      {(response.statementFraming.unsupportedAssertionsRemoved ?? 0) > 0 && (
                        <p className="narrative-removed-notice">
                          {response.statementFraming.unsupportedAssertionsRemoved} generated
                          sentence(s) were removed because no verified evidence supports them.
                        </p>
                      )}
                    </div>
                  )}

                {response.statementFraming.verifiedSpans &&
                  response.statementFraming.verifiedSpans.length > 0 && (
                    <div className="statement-framing-spans">
                      <span className="hierarchy-sublabel">Verified Contextual Quotes:</span>
                      <ul className="contextual-quotes-list">
                        {response.statementFraming.verifiedSpans.map((span) => (
                          <li key={span.spanId} className="contextual-quote-item">
                            <blockquote className="contextual-quote-text">
                              &ldquo;{span.exactText}&rdquo;
                            </blockquote>
                            <span className="contextual-quote-source">
                              Source:{' '}
                              <a href={span.sourceUrl} target="_blank" rel="noopener noreferrer">
                                {span.sourceUrl}
                              </a>
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                {response.statementFraming.uncertaintyNotes && (
                  <div className="statement-framing-uncertainty">
                    <p className="report-question-eyebrow">3. What remains uncertain or missing?</p>
                    <span className="hierarchy-sublabel">Uncertainty &amp; Boundary Notes:</span>
                    <p className="uncertainty-text">{response.statementFraming.uncertaintyNotes}</p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Extracted Claims Section */}
          <div className="claims-section">
            <div className="section-header-clean">
              <p className="report-question-eyebrow">2. What evidence supports those findings?</p>
              <h3 className="section-title">{`Extracted Claims (${response.claims.length})`}</h3>
              <p className="section-subtitle">
                Statements evaluated separately for factual veracity and framing fidelity:
              </p>
            </div>
            <div className="claims-list">
              {response.claims.map((claim, idx) => (
                <ClaimAssessmentCard key={claim.id} claim={claim} index={idx} />
              ))}
            </div>
          </div>

          {/* Verified Citations Section */}
          <div className="citations-section">
            <div className="section-header-clean">
              <span className="eyebrow-mini">DETERMINISTIC VERIFICATION</span>
              <h3 className="section-title">
                {`Verified Evidence Citations (${response.citations.length})`}
              </h3>
              <p className="section-subtitle">
                Every quotation below is deterministically verified character-by-character against
                its preserved source snapshot:
              </p>
            </div>

            {response.citations.length > 0 ? (
              <details className="section-disclosure">
                <summary className="section-disclosure-summary">
                  {`Show ${response.citations.length} verified citation passage(s) and exact offsets`}
                </summary>
                <div className="citations-list">
                  {response.citations.map((citation, idx) => (
                    <EvidenceCitationCard
                      key={citation.id}
                      citation={citation}
                      index={idx}
                      isDemoExample={response.isDemoExample}
                    />
                  ))}
                </div>
              </details>
            ) : (
              <div className="no-citations-card">
                <p className="no-citations-title">Zero Verified Citations</p>
                <p className="no-citations-text">
                  {response.status === 'EVALUATION_INCOMPLETE' ||
                  (response.evidenceCoverage && response.evidenceCoverage.evaluatedSources === 0)
                    ? 'Evidence comparison was omitted or incomplete due to provider budget constraints. Retrieved sources were not evaluated for quotations.'
                    : 'No exact or normalized quotation spans could be deterministically verified for this claim from the retrieved sources. Deypth never fabricates citations when corroboration is missing.'}
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Right Secondary Column: Telemetry, Metadata, Sources, Actions */}
        <aside className="results-sidebar-col" aria-label="Investigation Metadata and Sources">
          {/* Telemetry & Metrics Card */}
          <div className="telemetry-card">
            <div className="card-header-clean">
              <span className="eyebrow-mini">TELEMETRY</span>
              <h4 className="telemetry-title">Investigation Metrics</h4>
            </div>

            <div className="metrics-grid" aria-label="Investigation summary metrics">
              <div className="metric-card">
                <span className="metric-label">Factual Status</span>
                <span className="metric-value-text">
                  {hasMixedFactualOutcomes
                    ? hasInaccurateClaim
                      ? 'Mixed (Inaccurate)'
                      : 'Mixed (Unverifiable)'
                    : (factualMeta?.label ?? primaryClaim?.factualStatus ?? 'N/A')}
                </span>
                <span className="metric-caption">
                  {hasMixedFactualOutcomes
                    ? `${accurateCount} accurate, ${inaccurateCount} inaccurate, ${unverifiableCount} unverifiable`
                    : primaryClaim?.factualStatus
                      ? `Code: ${primaryClaim.factualStatus}`
                      : 'Atomic claim assessment'}
                </span>
              </div>

              <div className="metric-card">
                <span className="metric-label">Framing Status</span>
                <span className="metric-value-text">
                  {canonicalFramingMeta?.label ?? canonicalFraming?.replace(/_/g, ' ') ?? 'N/A'}
                </span>
                <span className="metric-caption">
                  {response.statementFraming
                    ? `Statement: ${canonicalFraming}`
                    : primaryClaim?.framingStatus
                      ? `Atomic subclaim: ${primaryClaim.framingStatus}`
                      : 'Context & omission check'}
                </span>
              </div>

              <div className="metric-card">
                <span className="metric-label">Verified Citations</span>
                <span className="metric-value-number">{response.citations.length}</span>
                <span className="metric-caption">Exact character-offset verified</span>
              </div>

              <div className="metric-card">
                <span className="metric-label">Sources Retrieved</span>
                <span className="metric-value-number">{response.sources.length}</span>
                <span className="metric-caption">Captured HTTPS snapshots</span>
              </div>

              <div className="metric-card">
                <span className="metric-label">Evidence Coverage</span>
                <span className="metric-value-text">
                  {response.evidenceCoverage
                    ? `${response.evidenceCoverage.evaluatedSources}/${response.evidenceCoverage.atomicSourcesCount ?? response.evidenceCoverage.totalDiscoveredSources}`
                    : `${response.sources.length}/${response.sources.length}`}
                </span>
                <span className="metric-caption">
                  {response.evidenceCoverage?.isBudgetExhausted
                    ? `Capped (${response.evidenceCoverage.skippedComparisons} omitted)`
                    : response.evidenceCoverage
                      ? response.evidenceCoverage.evaluatedSources ===
                        (response.evidenceCoverage.atomicSourcesCount ??
                          response.evidenceCoverage.totalDiscoveredSources)
                        ? '100% evaluated'
                        : `${response.evidenceCoverage.evaluatedSources}/${response.evidenceCoverage.atomicSourcesCount ?? response.evidenceCoverage.totalDiscoveredSources} evaluated`
                      : '100% evaluated'}
                </span>
              </div>
            </div>

            <div className="metadata-footnote-row">
              <span className="footnote-item">
                <strong>Duration:</strong> {`${durationSec}s`}
              </span>
              <span className="footnote-item">
                <strong>Storage:</strong>{' '}
                {PERSISTENCE_STATUS_LABEL[response.persistenceStatus] ??
                  humanizeEnumCode(response.persistenceStatus)}
              </span>
              <span className="footnote-item">
                <strong>Evidence Sufficient:</strong>{' '}
                {response.hasSufficientEvidence ? 'Yes' : 'No'}
              </span>
            </div>
            <details className="section-disclosure">
              <summary className="tech-disclosure-summary">
                Technical metadata &amp; status codes
              </summary>
              <div className="metadata-footnote-row" style={{ marginTop: '0.55rem' }}>
                <span className="footnote-item">
                  <strong>Model:</strong> {modelProvenanceLabel(response.modelProvenance)}
                </span>
                <span className="footnote-item">
                  <strong>Persistence:</strong> {response.persistenceStatus}
                </span>
                {primaryClaim && (
                  <span className="footnote-item">
                    <strong>Claim Code:</strong> {primaryClaim.factualStatus}
                  </span>
                )}
                {canonicalFraming && (
                  <span className="footnote-item">
                    <strong>Framing Code:</strong> {canonicalFraming}
                  </span>
                )}
              </div>
            </details>
          </div>

          {/* Uncertainty & Limitations Notes */}
          {response.uncertaintyNotes && (
            <div className="uncertainty-callout">
              <div className="uncertainty-header">
                <span className="warning-icon" aria-hidden="true">
                  ⚠
                </span>
                <h4 className="uncertainty-title">Uncertainty &amp; Ambiguity Notes</h4>
              </div>
              <p className="uncertainty-text">{response.uncertaintyNotes}</p>
            </div>
          )}

          {/* Retrieved Sources Section */}
          <div className="sources-section">
            <div className="section-header-clean">
              <span className="eyebrow-mini">ARCHIVED PROVENANCE</span>
              <h4 className="section-title">{`Retrieved Web Sources (${response.sources.length})`}</h4>
              <p className="section-subtitle">
                Public HTTPS pages discovered and snapshotted during the investigation:
              </p>
            </div>

            {response.sources.length > 0 ? (
              <details className="section-disclosure">
                <summary className="section-disclosure-summary">
                  {`Show ${response.sources.length} retrieved source snapshot(s)`}
                </summary>
                <div className="sources-grid">
                  {response.sources.map((src, idx) => (
                    <SourceCard key={src.id} source={src} index={idx} />
                  ))}
                </div>
              </details>
            ) : (
              <div className="no-sources-card">
                <p className="no-sources-text">No public sources were retrieved.</p>
              </div>
            )}
          </div>

          {/* Follow-up Actions Footer */}
          <div className="summary-actions-sidebar">
            <button
              type="button"
              onClick={onReset}
              className="btn btn-primary btn-reset"
              aria-label="Investigate another claim"
            >
              <span>Investigate Another Claim</span>
              <span className="btn-icon" aria-hidden="true">
                ↺
              </span>
            </button>

            <button
              type="button"
              onClick={handleCopySummary}
              className="btn btn-secondary btn-copy"
              aria-label="Copy concise investigation report summary"
            >
              <span>{copied ? 'Copied to Clipboard!' : 'Copy Report Summary'}</span>
              <span className="btn-icon" aria-hidden="true">
                {copied ? '✓' : '⧉'}
              </span>
            </button>
          </div>
        </aside>
      </div>
    </section>
  );
}
