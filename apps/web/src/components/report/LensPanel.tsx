'use client';

import React from 'react';
import type { LensAnalysis } from '@ghostwriter/core';
import {
  EPISTEMIC_LABEL,
  LENS_CATEGORY_LABEL,
  lensCapabilityGroups,
} from '../../lib/analysis-format';
import { humanizeEnumCode } from '../../lib/status-labels';
import styles from './report.module.css';

interface Props {
  lens: LensAnalysis | null;
  lensSource?: 'STORED' | 'DERIVED_ON_READ';
  sourceTitle: (id: string) => string;
  onOpenInTrace?: (refId: string) => void;
}

/** Lens: established contextual findings, unresolved questions, computations and coverage. */
export function LensPanel({ lens, lensSource, sourceTitle, onOpenInTrace }: Props) {
  if (!lens) {
    return (
      <p className={styles.muted}>
        Lens is not available for this report. It was produced before Lens existed, and Lens is
        derived only for reports opened from your workspace.
      </p>
    );
  }
  const established = lens.findings.filter((f) => f.status === 'ESTABLISHED');
  const questions = lens.findings.filter((f) => f.status !== 'ESTABLISHED');
  return (
    <div>
      <p role="status">{lens.notice}</p>
      <p className={styles.muted}>
        Statement framing:{' '}
        {lens.framing.evaluated
          ? `${lens.framing.classification ? humanizeEnumCode(lens.framing.classification) : 'Not recorded'} (${lens.framing.evidenceOutcome ? humanizeEnumCode(lens.framing.evidenceOutcome) : 'No outcome recorded'})`
          : 'Not evaluated'}
        . Framing is separate from whether each claim is factually accurate.
        {lensSource === 'DERIVED_ON_READ'
          ? ' This Lens was derived when the report was opened, from the stored report only.'
          : ''}
      </p>

      <h3 className="section-title">Findings</h3>
      {established.length === 0 && (
        <p className="empty-state-box">
          No established contextual finding within the investigated evidence.
        </p>
      )}
      <div className="lens-grid">
        {established.map((f) => (
          <article
            key={f.id}
            className="lens-finding-card"
            aria-label={`Lens finding: ${LENS_CATEGORY_LABEL[f.category]}`}
          >
            <p>
              <span className={styles.pill}>{LENS_CATEGORY_LABEL[f.category]}</span>
              <span className={styles.pill}>{EPISTEMIC_LABEL[f.epistemic]}</span>
              <span className={styles.pill}>{humanizeEnumCode(f.basis)}</span>
            </p>
            <p>{f.explanation}</p>
            {f.missingContext && (
              <p>
                <strong>Missing or qualifying context:</strong> {f.missingContext}
              </p>
            )}
            {f.materialityRationale && (
              <p className={styles.muted}>Why it matters: {f.materialityRationale}</p>
            )}
            {f.evidence.map((e, i) => (
              <blockquote key={`${f.id}-${i}`} className={styles.quote}>
                “{e.quotation}”
                <footer className={styles.muted}>
                  {sourceTitle(e.sourceId)} · verified verbatim in the preserved snapshot
                  (containment, not proof of support)
                </footer>
              </blockquote>
            ))}
            {f.clarification && (
              <p>
                <strong>Suggested clarification:</strong> {f.clarification}
              </p>
            )}
            {f.uncertainty.map((u) => (
              <p key={u.code} className={styles.muted}>
                {u.message}
              </p>
            ))}
            {onOpenInTrace && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onOpenInTrace(f.id)}
              >
                Open in Trace
              </button>
            )}
          </article>
        ))}
      </div>

      <h3 className="section-title">Unresolved questions</h3>
      <p className={styles.muted}>Questions are prompts for the reader. They are not findings.</p>
      {questions.length === 0 && <p className="empty-state-box">None.</p>}
      <ul className="lens-grid" style={{ paddingLeft: 0 }}>
        {questions.map((f) => (
          <li key={f.id} className="lens-question-card">
            <span className={styles.pill}>{LENS_CATEGORY_LABEL[f.category]}</span>
            <span className={styles.pill}>{EPISTEMIC_LABEL[f.epistemic]}</span> {f.explanation}
            {f.evidence[0] && (
              <blockquote className={styles.quote}>“{f.evidence[0].quotation}”</blockquote>
            )}
          </li>
        ))}
      </ul>

      <h3 className="section-title">What Lens checks</h3>
      <dl
        className="lens-capabilities-grid"
        aria-label="Lens category support"
        data-testid="lens-capabilities"
      >
        {lensCapabilityGroups(lens).map((g) =>
          g.categories.length === 0 ? null : (
            <div key={g.key} className="lens-cap-box">
              <dt>{g.heading}</dt>
              <dd className={g.key === 'establishable' ? undefined : styles.muted}>
                {g.categories.join('; ')}
              </dd>
            </div>
          ),
        )}
      </dl>

      <h3 className="section-title">Numerical reading</h3>
      {lens.computations.length === 0 && lens.quantities.length === 0 && (
        <p className="empty-state-box">No figures were found in the submitted text.</p>
      )}
      {lens.computations.length > 0 && (
        <ul className="lens-grid" style={{ paddingLeft: 0 }}>
          {lens.computations.map((c) => {
            const pctMatch = /(\d+(?:\.\d+)?)%/.exec(c.explanation);
            const pctValue = pctMatch ? Math.min(100, Math.max(0, Number(pctMatch[1]))) : null;
            return (
              <li key={c.id} className="lens-calc-card">
                <strong>{humanizeEnumCode(c.method)}:</strong> {c.explanation}
                {pctValue !== null && pctValue > 0 && (
                  <div
                    className="ratio-visual-track"
                    role="img"
                    aria-label={`Visual proportion: ${pctValue}%`}
                  >
                    <div className="ratio-visual-fill" style={{ width: `${pctValue}%` }} />
                  </div>
                )}
                <span className={styles.muted}>
                  Inputs: {c.inputs.map((i) => i.text).join(', ')} (from the submitted text).
                  Assumes: {c.assumptions.join(' ')} {c.rounding}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {lens.quantities.length > 0 && (
        <details>
          <summary>Stated figures and their precision ({lens.quantities.length})</summary>
          <ul>
            {lens.quantities.map((q) => (
              <li key={q.id}>
                “{q.text}”: {q.precisionClass.replace(/_/g, ' ').toLowerCase()}
                {q.precisionUnstated
                  ? ' (a round count; the text does not say whether it is exact)'
                  : ''}
                {q.year ? `, ${q.year}` : ''}
                {q.scope ? `, ${q.scope}` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}

      <h3 className="section-title">Coverage and limits</h3>
      <ul className={styles.muted}>
        <li>
          {lens.coverage.eligibleContextualPassages} eligible contextual passage(s);{' '}
          {lens.coverage.modelProposedGapsConsidered} model-proposed omission(s) considered as
          questions.
        </li>
        {lens.coverage.limitations.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    </div>
  );
}
