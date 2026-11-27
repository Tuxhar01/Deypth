'use client';

import React from 'react';
import type { InvestigationResponse } from '../lib/api-types';
import { getDemoInvestigationById, listDemoGallerySummaries } from '../lib/demo-gallery';

export interface DemoGalleryProps {
  onSelectReport: (report: InvestigationResponse) => void;
  isLoading: boolean;
}

export function DemoGallery({ onSelectReport, isLoading }: DemoGalleryProps) {
  const summaries = listDemoGallerySummaries();

  const handleSelect = (id: string) => {
    if (isLoading) return;
    const report = getDemoInvestigationById(id);
    if (report) {
      onSelectReport(report);
    }
  };

  return (
    <section aria-labelledby="demo-gallery-heading" className="demo-gallery-section">
      <div className="demo-gallery-header">
        <div className="demo-gallery-title-row">
          <span className="demo-gallery-badge">Offline Demonstration Archive</span>
          <h3 id="demo-gallery-heading" className="demo-gallery-title">
            Curated Historical &amp; Epistemic Case Studies
          </h3>
        </div>
        <p className="demo-gallery-subtitle">
          Explore deterministic case studies without consuming live provider quota. These examples
          are offline illustrative fixtures for UI evaluation.
        </p>
      </div>

      <div className="demo-gallery-grid" role="list">
        {summaries.map((item) => (
          <div key={item.id} role="listitem" className={`demo-card demo-card-${item.variant}`}>
            <div className="demo-card-header">
              <span className="demo-card-category">{item.category}</span>
              <span className={`badge-status badge-${item.variant}`}>{item.verdict}</span>
            </div>

            <div className="demo-card-provenance-tag">
              <span className="provenance-pill">{item.provenanceLabel}</span>
            </div>

            <h4 className="demo-card-title">{item.title}</h4>
            <p className="demo-card-claim">&ldquo;{item.claimText}&rdquo;</p>
            <p className="demo-card-description">{item.description}</p>

            <button
              type="button"
              onClick={() => handleSelect(item.id)}
              disabled={isLoading}
              className="btn-load-demo"
              aria-label={`Inspect pre-computed investigation for: ${item.title}`}
            >
              Inspect Report →
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
