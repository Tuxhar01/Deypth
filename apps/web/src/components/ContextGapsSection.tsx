'use client';

import React from 'react';
import { lensCapabilities } from '@ghostwriter/core';
import { LENS_CATEGORY_LABEL } from '../lib/analysis-format';

/** What Lens actually covers, from the same capability lists the reports disclose. */
export function ContextGapsSection() {
  const caps = lensCapabilities();
  const groups = [
    {
      key: 'established',
      title: 'Can be established',
      note: 'With verified framing evidence from established sources, or a deterministic computation.',
      items: caps.establishable,
    },
    {
      key: 'question',
      title: 'Raised as questions',
      note: 'Worth checking. Never a finding that anything was omitted.',
      items: caps.questionOnly,
    },
    {
      key: 'none',
      title: 'Not analyzed',
      note: 'No detector exists yet. Reports say so.',
      items: caps.notAnalyzed,
    },
  ];
  return (
    <section id="context-gaps" className="mi-section" aria-labelledby="gaps-heading">
      <div className="mi-section-head">
        <p className="mi-eyebrow">Lens coverage</p>
        <h2 id="gaps-heading" className="mi-h2">
          Accurate is not the same as complete
        </h2>
        <p className="mi-lede">
          A statement can be accurate and still leave out what changes its meaning. Lens looks for
          specific, named gaps, and is explicit about the ones it cannot check.
        </p>
      </div>
      <div className="mi-coverage">
        {groups.map((g) => (
          <article key={g.key} className={`mi-coverage-col mi-coverage-${g.key}`}>
            <h3>{g.title}</h3>
            <p className="mi-muted">{g.note}</p>
            <ul>
              {g.items.map((c) => (
                <li key={c}>{LENS_CATEGORY_LABEL[c] ?? c.toLowerCase().replace(/_/g, ' ')}</li>
              ))}
            </ul>
          </article>
        ))}
      </div>
    </section>
  );
}
