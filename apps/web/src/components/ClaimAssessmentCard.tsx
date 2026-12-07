'use client';

import React from 'react';
import type { FrontendClaimResult } from '../lib/api-types';
import { claimRegionLabel } from '../lib/input-document-format';
import { FACTUAL_STATUS_META, FRAMING_STATUS_META } from '../lib/status-labels';

export interface ClaimAssessmentCardProps {
  claim: FrontendClaimResult;
  index: number;
}

export function ClaimAssessmentCard({ claim, index }: ClaimAssessmentCardProps) {
  const isInternalContradiction = Boolean(
    claim.contextNotes?.toLowerCase().includes('internal numerical contradiction'),
  );

  const factualMeta = FACTUAL_STATUS_META[claim.factualStatus] ?? {
    label: claim.factualStatus,
    description: 'Factual status not recognized.',
    variant: 'neutral',
  };

  const framingMeta = FRAMING_STATUS_META[claim.framingStatus] ?? {
    label: claim.framingStatus,
    description: 'Framing status not recognized.',
    variant: 'neutral',
  };

  // Name the real reason evidence was not evaluated: time reserve, provider failure, or request budget.
  const unevaluatedCause = claim.uncertaintyReasons?.find((r) =>
    r.code.startsWith('EVIDENCE_NOT_EVALUATED_'),
  )?.code;
  const unevaluated =
    unevaluatedCause === 'EVIDENCE_NOT_EVALUATED_DEADLINE'
      ? {
          label: 'Unevaluated / Time Limit',
          description:
            'Candidate comparisons were not run because the time reserved for statement framing was reached before evidence could be evaluated.',
        }
      : unevaluatedCause === 'EVIDENCE_NOT_EVALUATED_PROVIDER'
        ? {
            label: 'Unevaluated / Provider Error',
            description:
              'Candidate comparisons failed because the AI provider was unavailable or timed out before evidence could be evaluated.',
          }
        : {
            label: 'Unevaluated / Budget Limit',
            description:
              'Candidate comparisons were skipped due to budget preservation before evidence could be evaluated.',
          };

  const inputLocation = claimRegionLabel(claim);
  const extractionUncertain = claim.uncertaintyReasons?.find(
    (r) => r.code === 'INPUT_EXTRACTION_UNCERTAIN',
  );

  const factualDescription =
    claim.hasEvaluatedEvidence === false
      ? unevaluated.description
      : isInternalContradiction
        ? 'Mathematical reasoning directly contradicts this claim: contradictory quantities or direction stated within the text (evaluated via internal numerical reasoning; no external citations required).'
        : factualMeta.description;

  return (
    <article aria-labelledby={`claim-${claim.id}-title`} className="claim-assessment-card">
      <div className="claim-card-header">
        <span className="claim-index-badge">{`Claim #${index + 1}`}</span>
        <div className="claim-status-badges">
          {claim.hasEvaluatedEvidence === false ? (
            <span className="badge-status badge-neutral" title={unevaluated.description}>
              {unevaluated.label}
            </span>
          ) : (
            <>
              <span
                className={`badge-status badge-${factualMeta.variant}`}
                title={
                  isInternalContradiction
                    ? 'Evaluated via internal mathematical reasoning (no external citations)'
                    : factualMeta.description
                }
              >
                {factualMeta.label}
              </span>
              {isInternalContradiction && (
                <span
                  className="badge-status badge-danger"
                  title="Contradicted by internal numerical reasoning within the statement"
                >
                  Internal Contradiction
                </span>
              )}
              <span
                className={`badge-status badge-${framingMeta.variant}`}
                title={framingMeta.description}
              >
                {framingMeta.label}
              </span>
            </>
          )}
        </div>
      </div>

      <blockquote className="claim-quote-block">
        <h3 id={`claim-${claim.id}-title`} className="claim-text">
          &ldquo;{claim.claimText}&rdquo;
        </h3>
      </blockquote>

      <div className="assessment-details-grid">
        <div className="assessment-column">
          <h4 className="assessment-label">Factual Evaluation</h4>
          <p className="assessment-explanation">{factualDescription}</p>
        </div>

        <div className="assessment-column">
          <h4 className="assessment-label">Framing &amp; Context Evaluation</h4>
          <p className="assessment-explanation">
            {claim.hasEvaluatedEvidence === false
              ? 'Framing evaluation was not performed because evidence comparison was omitted for this claim.'
              : framingMeta.description}
          </p>
        </div>
      </div>

      {inputLocation && (
        <p className="assessment-explanation">
          <strong>Location in submitted document:</strong> {inputLocation}. This shows where the
          claim was read from; it is not evidence that the claim is true.
        </p>
      )}

      {extractionUncertain && (
        <div className="claim-context-notes-box" role="note">
          <span className="context-notes-label">Input text uncertainty:</span>
          <p className="context-notes-text">{extractionUncertain.message}</p>
        </div>
      )}

      {claim.contextNotes && (
        <div className="claim-context-notes-box">
          <span className="context-notes-label">Context &amp; Ambiguity Notes:</span>
          <p className="context-notes-text">{claim.contextNotes}</p>
        </div>
      )}
    </article>
  );
}
