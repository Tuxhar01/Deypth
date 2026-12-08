import React from 'react';

/** Concise trust statements that replace the developer-oriented endpoint banner. */
const POINTS = [
  [
    'Safe retrieval',
    'Sources are fetched over HTTPS only, with private-network and redirect checks.',
  ],
  ['Preserved evidence', 'Each snapshot is fingerprinted so later reads can detect changes.'],
  [
    'Private by default',
    'Workspace reports are visible only to you unless you create a share link.',
  ],
  ['Honest limits', 'Coverage, uncertainty and unchecked content are stated, never hidden.'],
];

export function TrustSection() {
  return (
    <section className="mi-section mi-trust" aria-labelledby="trust-heading">
      <h2 id="trust-heading" className="mi-h2 mi-h2-sm">
        Built to be checked
      </h2>
      <ul className="mi-trust-grid">
        {POINTS.map(([title, text]) => (
          <li key={title}>
            <strong>{title}</strong>
            <span>{text}</span>
          </li>
        ))}
      </ul>
      <p className="mi-muted mi-trust-note">
        AI processing is not confidential: submitted text is sent to the configured AI and search
        providers.
      </p>
    </section>
  );
}
