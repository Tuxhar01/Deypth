'use client';

import React from 'react';

/** Condensed methodology: what Deypth does at each step, and the limit that comes with it. */
const PRINCIPLES = [
  {
    title: 'Accuracy and framing stay separate',
    does: 'Each atomic claim gets its own factual assessment; framing is assessed separately.',
    limit: 'An accurate claim can still be misleading, and a framing result is not a fact check.',
  },
  {
    title: 'Quotations are verified verbatim',
    does: 'A quotation becomes evidence only if it is found at its offsets in the stored snapshot.',
    limit: 'Containment shows the words are in the source, not that the source is right.',
  },
  {
    title: 'Sources follow one policy',
    does: 'Established sources can decide a claim; secondary sources need corroboration; others cannot decide.',
    limit:
      'A different domain does not prove independence; shared-origin signals only withhold credit.',
  },
  {
    title: 'Failures are never verdicts',
    does: 'Timeouts, budget limits and unavailable providers are reported as technical notices.',
    limit: 'An incomplete investigation is marked incomplete, never presented as exhaustive.',
  },
];

export function DifferentiationMatrix() {
  return (
    <section id="differentiation" className="mi-section" aria-labelledby="differentiation-heading">
      <div className="mi-section-head">
        <p className="mi-eyebrow">Methodology</p>
        <h2 id="differentiation-heading" className="mi-h2">
          How a claim is checked, and where the limits are
        </h2>
      </div>
      <div className="mi-principles">
        {PRINCIPLES.map((p) => (
          <article key={p.title} className="mi-principle">
            <h3>{p.title}</h3>
            <p>{p.does}</p>
            <p className="mi-limit">
              <span>Limit</span> {p.limit}
            </p>
          </article>
        ))}
      </div>
    </section>
  );
}
