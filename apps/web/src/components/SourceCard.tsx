'use client';

import React from 'react';
import type { FrontendSourceSummary } from '../lib/api-types';
import { SOURCE_TRUST_TIER_META } from '../lib/status-labels';

export interface SourceCardProps {
  source: FrontendSourceSummary;
  index: number;
}

export function SourceCard({ source, index }: SourceCardProps) {
  const trustMeta = SOURCE_TRUST_TIER_META[source.trustTier] ?? {
    label: source.trustTier,
    badge: 'Source',
  };

  let formattedDate = source.retrievedAt;
  try {
    const d = new Date(source.retrievedAt);
    if (!isNaN(d.getTime())) {
      formattedDate = d.toLocaleString();
    }
  } catch {
    // fallback
  }

  return (
    <div className="source-card">
      <div className="source-card-header">
        <div className="source-card-header-left">
          <span className="source-index-pill">{`Source #${index + 1}`}</span>
          {source.evaluationStatus === 'BUDGET_SKIPPED' && (
            <span
              className="badge-eval-status badge-eval-skipped"
              title="Discovered but omitted due to comparison budget cap"
            >
              Budget Skipped
            </span>
          )}
          {source.evaluationStatus === 'PARTIALLY_EVALUATED' && (
            <span
              className="badge-eval-status badge-eval-partial"
              title="Evaluated for some claims but omitted or failed for others"
            >
              Partially Evaluated
            </span>
          )}
          {(source.evaluationStatus === 'EVALUATED' || !source.evaluationStatus) && (
            <span
              className="badge-eval-status badge-eval-evaluated"
              title="Evaluated against all scheduled claims"
            >
              Evaluated
            </span>
          )}
          {source.evaluationStatus === 'FAILED' && (
            <span
              className="badge-eval-status badge-eval-failed"
              title="Technical provider failure occurred during comparison"
            >
              Evaluation Failed
            </span>
          )}
          {source.evaluationStatus === 'UNATTEMPTED' && (
            <span
              className="badge-eval-status badge-eval-unattempted"
              title="Snapshot unavailable or not scheduled"
            >
              Unattempted
            </span>
          )}
        </div>
        <span className="badge-trust-tier" title={`Classification: ${trustMeta.label}`}>
          {trustMeta.badge}
        </span>
      </div>

      <h4 className="source-title">{source.title || 'Untitled Source'}</h4>

      <div className="source-url-row">
        <a
          href={source.url}
          target="_blank"
          rel="noopener noreferrer"
          className="source-external-link"
          title={`Open ${source.url} in new tab`}
        >
          <span className="source-url-text">{source.url}</span>
          <span className="external-icon" aria-hidden="true">
            ↗
          </span>
        </a>
      </div>

      {source.perClaimStatus && Object.keys(source.perClaimStatus).length > 1 && (
        <div className="source-claim-coverage-row">
          <span className="source-claim-coverage-label">Per-Claim:</span>
          {Object.entries(source.perClaimStatus).map(([claimId, st], cIdx) => (
            <span
              key={claimId}
              className={`claim-coverage-tag tag-${st.toLowerCase()}`}
              title={`Claim #${cIdx + 1}: ${st}`}
            >
              {`Claim #${cIdx + 1}: ${st === 'EVALUATED' ? 'Evaluated' : st === 'BUDGET_SKIPPED' ? 'Skipped' : 'Failed'}`}
            </span>
          ))}
        </div>
      )}

      <div className="source-meta-row">
        <span className="source-meta-item">
          <strong>Retrieved:</strong> {formattedDate}
        </span>
        <span className="source-meta-item">
          <strong>Tier:</strong> {trustMeta.label}
        </span>
      </div>

      <details className="source-hash-disclosure">
        <summary className="source-hash-summary">Snapshot SHA-256 Hash</summary>
        <div className="source-hash-content">
          <code className="mono-hash">{source.snapshotHashSha256}</code>
          <p className="source-hash-disclaimer">
            This cryptographic hash proves the exact HTML/text snapshot preserved in memory during
            verification. Editorial trust tiers describe domain authority, not absolute
            infallibility.
          </p>
        </div>
      </details>
    </div>
  );
}
