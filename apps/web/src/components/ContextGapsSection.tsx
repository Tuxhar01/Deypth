'use client';

import React from 'react';
import { CONTEXT_GAP_DESCRIPTIONS } from '@ghostwriter/core';

interface GapItem {
  id: string;
  num: string;
  name: string;
  description: string;
  examplePattern: string;
}

const GAPS: GapItem[] = [
  {
    id: 'MISSING_QUALIFIERS',
    num: '01',
    name: 'Missing Qualifiers',
    description: CONTEXT_GAP_DESCRIPTIONS.MISSING_QUALIFIERS,
    examplePattern:
      'Removing conditional words like "in preliminary trials" or "under specific lab conditions".',
  },
  {
    id: 'OMITTED_TIME_PERIODS',
    num: '02',
    name: 'Omitted Time Periods',
    description: CONTEXT_GAP_DESCRIPTIONS.OMITTED_TIME_PERIODS,
    examplePattern:
      'Presenting a 2012 historical event or statistic as if it describes current economic reality.',
  },
  {
    id: 'CHANGED_DENOMINATORS',
    num: '03',
    name: 'Changed Denominators',
    description: CONTEXT_GAP_DESCRIPTIONS.CHANGED_DENOMINATORS,
    examplePattern:
      'Stating "crimes doubled" without revealing that reporting standards or population tripled.',
  },
  {
    id: 'SELECTIVE_CROPPING',
    num: '04',
    name: 'Selective Cropping',
    description: CONTEXT_GAP_DESCRIPTIONS.SELECTIVE_CROPPING,
    examplePattern:
      'Extracting a provocative sentence while trimming the concluding sentence that disproves it.',
  },
  {
    id: 'MISSING_SURROUNDING_TEXT',
    num: '05',
    name: 'Missing Surrounding Text',
    description: CONTEXT_GAP_DESCRIPTIONS.MISSING_SURROUNDING_TEXT,
    examplePattern:
      'Quoting a public official’s hypothetical scenario as an announcement of confirmed policy.',
  },
];

export function ContextGapsSection() {
  return (
    <section id="context-gaps" className="context-gaps-section" aria-labelledby="gaps-heading">
      <div className="section-header-center">
        <div className="section-eyebrow">
          <span className="eyebrow-pulse" aria-hidden="true" />
          <span>Signature Capability: Structural Context Gaps</span>
        </div>
        <h2 id="gaps-heading" className="gaps-title">
          The Anatomy of Misleading Framing
        </h2>
        <p className="gaps-description">
          A statement can be 100% factually accurate yet entirely misleading. Ghostwriter
          systematically categorizes and exposes the 5 primary mechanisms of contextual distortion:
        </p>
      </div>

      <div className="gaps-grid">
        {GAPS.map((gap) => (
          <div key={gap.id} className="gap-card">
            <div className="gap-card-header">
              <span className="gap-number">{gap.num}</span>
              <span className="gap-code-badge">{gap.id}</span>
            </div>

            <h3 className="gap-name">{gap.name}</h3>
            <p className="gap-description">{gap.description}</p>

            <div className="gap-example-box">
              <span className="example-tag">DISTORTION PATTERN:</span>
              <p className="example-text">{gap.examplePattern}</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
