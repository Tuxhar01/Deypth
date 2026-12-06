'use client';

import React, { useState } from 'react';
import type { FrontendVerifiedCitation } from '../lib/api-types';
import { VERIFICATION_STATUS_META } from '../lib/status-labels';
import { CITATION_ROLE_META, citationStanceLabel } from '../lib/citation-roles';

export interface EvidenceCitationCardProps {
  citation: FrontendVerifiedCitation;
  index: number;
  isDemoExample?: boolean;
}

export function EvidenceCitationCard({
  citation,
  index,
  isDemoExample,
}: EvidenceCitationCardProps) {
  const [isOpen, setIsOpen] = useState(index === 0);
  const verificationMeta = VERIFICATION_STATUS_META[citation.verificationStatus] ?? {
    label: citation.verificationStatus,
    description: 'Unknown verification status.',
    isVerified: false,
  };

  const isExact = citation.verificationStatus === 'EXACT_MATCH_VERIFIED';

  // Format domain safely from URL
  let domain = citation.sourceUrl;
  try {
    const parsed = new URL(citation.sourceUrl);
    domain = parsed.hostname;
  } catch {
    // fallback to raw URL
  }

  return (
    <article aria-labelledby={`citation-${citation.id}-title`} className="evidence-citation-card">
      <div className="citation-header">
        <div className="citation-header-left">
          <span className="citation-index-pill">{`Citation #${index + 1}`}</span>
          <span
            className={`badge-verification ${isExact ? 'badge-exact-verified' : 'badge-normalized-verified'}`}
            title={
              isDemoExample
                ? 'Deterministic verification within offline demonstration fixture'
                : verificationMeta.description
            }
          >
            {isDemoExample ? 'Deterministic Fixture Span' : verificationMeta.label}
          </span>
        </div>

        <div className="citation-source-domain">
          <span className="domain-label">Source Outlet:</span>
          <a
            href={citation.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="external-source-link"
            title={`Open ${citation.sourceUrl} in a new tab`}
          >
            {domain}
            <span className="external-icon" aria-hidden="true">
              ↗
            </span>
          </a>
        </div>
      </div>

      {(citation.verdictRole || citation.stance) && (
        <div className="citation-role-row" data-verdict-role={citation.verdictRole}>
          <span className="citation-stance">{citationStanceLabel(citation)}</span>
          {citation.verdictRole && (
            <span
              className="citation-role"
              title={CITATION_ROLE_META[citation.verdictRole].description}
            >
              {CITATION_ROLE_META[citation.verdictRole].label}
            </span>
          )}
        </div>
      )}

      <div className="citation-source-title-row">
        <h4 id={`citation-${citation.id}-title`} className="citation-source-title">
          {citation.sourceTitle || 'Untitled Source Document'}
        </h4>
      </div>

      <blockquote className="citation-quotation-block">
        <p className="quotation-text">&ldquo;{citation.quotation}&rdquo;</p>
      </blockquote>

      <div className="citation-verification-note">
        <p className="verification-explanation-text">
          <strong>Deterministic Verification:</strong> {verificationMeta.description}
        </p>
      </div>

      <details
        className="citation-provenance-disclosure"
        open={isOpen}
        onToggle={(e) => setIsOpen((e.target as HTMLDetailsElement).open)}
      >
        <summary className="provenance-summary">Cryptographic Provenance &amp; Offsets</summary>
        <div className="provenance-content">
          <div className="provenance-row">
            <span className="provenance-label">Character Offsets (UTF-16):</span>
            <code className="provenance-code">
              {`[${citation.offsets.startOffset.toLocaleString()} – ${citation.offsets.endOffset.toLocaleString()}]`}
            </code>
          </div>
          <div className="provenance-row">
            <span className="provenance-label">Span SHA-256 Hash:</span>
            <code className="provenance-code mono-hash">{citation.spanHashSha256}</code>
          </div>
          <div className="provenance-row">
            <span className="provenance-label">Referenced Source ID:</span>
            <code className="provenance-code">{citation.sourceId}</code>
          </div>
          <div className="provenance-row">
            <span className="provenance-label">Associated Claim ID:</span>
            <code className="provenance-code">{citation.claimId}</code>
          </div>
          <p className="provenance-disclaimer">
            {isDemoExample
              ? 'This citation is an illustrative offline fixture demonstrating deterministic character-span matching within a simulated source snapshot.'
              : 'Citation verification confirms the exact characters above are present in the retrieved source snapshot. It does not certify that the source itself is universally truthful.'}
          </p>
        </div>
      </details>
    </article>
  );
}
