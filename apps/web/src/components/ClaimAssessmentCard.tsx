'use client';

import React from 'react';
import type { FrontendClaimResult } from '../lib/api-types';
import { FACTUAL_STATUS_META, FRAMING_STATUS_META } from '../lib/status-labels';

export interface ClaimAssessmentCardProps {
  claim: FrontendClaimResult;
  index: number;
}

export function ClaimAssessmentCard({ claim, index }: ClaimAssessmentCardProps) {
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

  return (
    <article aria-labelledby={`claim-${claim.id}-title`} className="claim-assessment-card">
      <div className="claim-card-header">
        <span className="claim-index-badge">{`Claim #${index + 1}`}</span>
        <div className="claim-status-badges">
          {claim.hasEvaluatedEvidence === false ? (
            <span
              className="badge-status badge-neutral"
              title="Candidate comparisons were skipped due to budget preservation before evidence could be evaluated."
            >
              Unevaluated / Budget Limit
            </span>
          ) : (
            <>
              <span
                className={`badge-status badge-${factualMeta.variant}`}
                title={factualMeta.description}
              >
                {factualMeta.label}
              </span>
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
          <p className="assessment-explanation">
            {claim.hasEvaluatedEvidence === false
              ? 'Candidate comparisons were skipped due to budget preservation before evidence could be evaluated.'
              : factualMeta.description}
          </p>
        </div>

        <div className="assessment-column">
          <h4 className="assessment-label">Framing &amp; Context Evaluation</h4>
          <p className="assessment-explanation">
            {claim.hasEvaluatedEvidence === false
              ? 'Framing evaluation was not performed because evidence comparison was omitted for this claim under the budget limit.'
              : framingMeta.description}
          </p>
        </div>
      </div>

      {claim.contextNotes && (
        <div className="claim-context-notes-box">
          <span className="context-notes-label">Context &amp; Ambiguity Notes:</span>
          <p className="context-notes-text">{claim.contextNotes}</p>
        </div>
      )}
    </article>
  );
}
