import { CONTEXT_GAP_DESCRIPTIONS } from '@ghostwriter/core';

export default function HomePage() {
  const categories = [
    {
      key: 'MISSING_QUALIFIERS' as const,
      name: '1. Missing Qualifiers',
      description: CONTEXT_GAP_DESCRIPTIONS.MISSING_QUALIFIERS,
    },
    {
      key: 'OMITTED_TIME_PERIODS' as const,
      name: '2. Omitted Time Periods',
      description: CONTEXT_GAP_DESCRIPTIONS.OMITTED_TIME_PERIODS,
    },
    {
      key: 'CHANGED_DENOMINATORS' as const,
      name: '3. Changed Denominators',
      description: CONTEXT_GAP_DESCRIPTIONS.CHANGED_DENOMINATORS,
    },
    {
      key: 'SELECTIVE_CROPPING' as const,
      name: '4. Selective Cropping',
      description: CONTEXT_GAP_DESCRIPTIONS.SELECTIVE_CROPPING,
    },
    {
      key: 'MISSING_SURROUNDING_TEXT' as const,
      name: '5. Missing Surrounding Text',
      description: CONTEXT_GAP_DESCRIPTIONS.MISSING_SURROUNDING_TEXT,
    },
  ];

  return (
    <main className="container">
      <header className="header">
        <div className="badge">Silicon Valley Buildathon 2026</div>
        <h1 className="title">Ghostwriter v2</h1>
        <p className="subtitle">
          An investigation platform engineered to identify omitted, outdated, or manipulated context
          in circulating digital claims. Reconstructing what was lost between original evidence and
          viral narratives.
        </p>
      </header>

      <section>
        <h2 style={{ fontSize: '1.5rem', marginBottom: '1rem', color: '#f3f4f6' }}>
          Signature Capability: Missing Context Detection
        </h2>
        <p style={{ color: '#9ca3af', marginBottom: '1.5rem' }}>
          Rather than reducing claims to simplistic binary true/false verdicts, Ghostwriter detects
          the five primary categories of structural context gaps:
        </p>

        <div className="grid">
          {categories.map((cat) => (
            <div key={cat.key} className="card">
              <h3 className="card-title">{cat.name}</h3>
              <p className="card-description">{cat.description}</p>
            </div>
          ))}
        </div>
      </section>

      <div className="status-box">
        <div className="status-title">
          <span className="status-dot"></span>
          <span>Foundation Initialized (Step 1)</span>
        </div>
        <p className="status-text">
          The TypeScript monorepo, pipeline contracts, deterministic verification interfaces, and
          testing harness are established. Per design specification, investigation pipelines,
          models, and analysis engines remain staged for subsequent implementation steps.
        </p>
      </div>

      <footer className="footer">
        <span>Target Submission: December 15, 2026</span>
        <span>Deterministic Evidence Verification Architecture</span>
      </footer>
    </main>
  );
}
