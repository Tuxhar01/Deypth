'use client';

import React, { useEffect, useRef } from 'react';

/**
 * The seven V1 modules as an asymmetric bento with miniature, illustrative previews (static
 * markup, no live data). Cards tilt slightly and follow the cursor with a soft light on fine
 * pointers; they reveal once on scroll. Reduced motion disables tilt, light and reveal.
 */

interface Capability {
  id: string;
  name: string;
  line: string;
  detail: string;
  href: string;
  cta: string;
  span: 'wide' | 'std';
  /** A second destination (the Investigate card distinguishes text-only from the Workspace). */
  extra?: { href: string; cta: string };
  preview: React.ReactNode;
}

const Row = ({ dot, children }: { dot: string; children: React.ReactNode }) => (
  <div className="mi-mini-row">
    <span className={`mi-dot mi-dot-${dot}`} />
    {children}
  </div>
);

const CAPABILITIES: Capability[] = [
  {
    id: 'investigate',
    name: 'Investigate',
    line: 'Evidence-grounded claim investigation.',
    detail:
      'Statements become atomic claims checked against retrieved sources, with verified quotations and per-claim uncertainty. Paste text here; URLs, PDFs and images need the signed-in Workspace.',
    href: '#workspace',
    cta: 'Investigate text here',
    extra: { href: '/workspace', cta: 'URLs, PDFs and images in Workspace' },
    span: 'wide',
    preview: (
      <div className="mi-mini">
        <div className="mi-mini-quote">
          “…launched on <mark>December 25, 2021</mark>…”
        </div>
        <Row dot="supported">Factually accurate · 1 verified citation</Row>
        <Row dot="uncertain">Uncorroborated secondary source · disclosed</Row>
      </div>
    ),
  },
  {
    id: 'lens',
    name: 'Lens',
    line: 'Missing context and numerical scrutiny.',
    detail:
      'Deterministic arithmetic over stated figures and evidence-backed context findings. Several categories are questions only, and some are not analyzed; Lens says which.',
    href: '/workspace',
    cta: 'Open in Workspace',
    span: 'std',
    preview: (
      <div className="mi-mini">
        <div className="mi-mini-calc">
          <span>10% → 8%</span>
          <span className="mi-mini-eq">= −2 points · −20%</span>
        </div>
        <Row dot="context">Established: base period stated by the source</Row>
        <Row dot="uncertain">Question: which population is counted?</Row>
      </div>
    ),
  },
  {
    id: 'challenge',
    name: 'Challenge',
    line: 'Actively seek counterevidence.',
    detail:
      'A bounded, user-triggered search for evidence against a conclusion, under the same source policy.',
    href: '/workspace',
    cta: 'Open in Workspace',
    span: 'std',
    preview: (
      <div className="mi-mini">
        <Row dot="contradicted">2 opposing passages evaluated</Row>
        <Row dot="supported">Original conclusion holds</Row>
      </div>
    ),
  },
  {
    id: 'trace',
    name: 'Trace',
    line: 'Inspect evidence relationships and provenance.',
    detail:
      'A graph and list of how claims, passages and sources connect. Shared-origin signals never prove dependence.',
    href: '/workspace',
    cta: 'Open in Workspace',
    span: 'std',
    preview: (
      <svg className="mi-mini-graph" viewBox="0 0 200 90" aria-hidden="true">
        <path d="M30 45 L100 20 M30 45 L100 70 M100 20 L170 45 M100 70 L170 45" />
        <circle cx="30" cy="45" r="7" />
        <circle cx="100" cy="20" r="6" />
        <circle cx="100" cy="70" r="6" />
        <circle cx="170" cy="45" r="7" />
      </svg>
    ),
  },
  {
    id: 'review',
    name: 'Review',
    line: 'Evidence-linked editorial recommendations.',
    detail:
      'Selected claims of a draft are checked; recommendations cite their evidence. Only selected claims are checked and the draft is never rewritten.',
    href: '/workspace',
    cta: 'Open in Workspace',
    span: 'std',
    preview: (
      <div className="mi-mini">
        <Row dot="contradicted">Correct a contradicted assertion</Row>
        <Row dot="accent">Add supporting evidence</Row>
      </div>
    ),
  },
  {
    id: 'compare',
    name: 'Compare',
    line: 'Examine relationships across documents.',
    detail:
      'Two to four documents aligned claim by claim. Paraphrases stay unresolved: the semantic adjudication step is not yet qualified for any model.',
    href: '/workspace',
    cta: 'Open in Workspace',
    span: 'wide',
    preview: (
      <div className="mi-mini mi-mini-cols">
        <div>
          <span className="mi-mini-label">Document A</span>
          <div className="mi-mini-quote">“…5 per 100,000…”</div>
        </div>
        <div className="mi-mini-rel">numerical inconsistency</div>
        <div>
          <span className="mi-mini-label">Document B</span>
          <div className="mi-mini-quote">“…7 per 100,000…”</div>
        </div>
      </div>
    ),
  },
  {
    id: 'workspace',
    name: 'Workspace',
    line: 'Organize reports, dossiers and investigation versions.',
    detail:
      'Private history across modules, saved dossiers, manual reruns with version differences, and exports.',
    href: '/workspace',
    cta: 'Open Workspace',
    span: 'std',
    preview: (
      <div className="mi-mini">
        <Row dot="accent">Dossier · Space desk · 4 reports</Row>
        <Row dot="muted">Version 2 · 1 verdict changed</Row>
      </div>
    ),
  },
];

export function CapabilityBento() {
  const gridRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const cards = Array.from(grid.querySelectorAll<HTMLElement>('.mi-bento-card'));
    if (reduced || typeof IntersectionObserver === 'undefined') {
      cards.forEach((c) => c.classList.add('is-revealed'));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.classList.add('is-revealed');
            io.unobserve(e.target);
          }
        }
      },
      { threshold: 0.12 },
    );
    cards.forEach((c, i) => {
      c.style.setProperty('--mi-delay', `${i * 60}ms`);
      io.observe(c);
    });
    if (!window.matchMedia('(pointer: fine)').matches) return () => io.disconnect();
    let frame = 0;
    const onMove = (e: PointerEvent) => {
      const card = (e.target as HTMLElement).closest<HTMLElement>('.mi-bento-card');
      if (!card || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const r = card.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width;
        const y = (e.clientY - r.top) / r.height;
        card.style.setProperty('--mx', `${(x * 100).toFixed(1)}%`);
        card.style.setProperty('--my', `${(y * 100).toFixed(1)}%`);
        card.style.setProperty('--rx', `${((0.5 - y) * 4).toFixed(2)}deg`);
        card.style.setProperty('--ry', `${((x - 0.5) * 5).toFixed(2)}deg`);
      });
    };
    const onLeave = (e: PointerEvent) => {
      const card = (e.target as HTMLElement).closest<HTMLElement>('.mi-bento-card');
      if (!card) return;
      card.style.setProperty('--rx', '0deg');
      card.style.setProperty('--ry', '0deg');
    };
    grid.addEventListener('pointermove', onMove);
    grid.addEventListener('pointerout', onLeave);
    return () => {
      io.disconnect();
      grid.removeEventListener('pointermove', onMove);
      grid.removeEventListener('pointerout', onLeave);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <section id="capabilities" className="mi-section" aria-labelledby="capabilities-heading">
      <div className="mi-section-head">
        <p className="mi-eyebrow">Seven modules, one case</p>
        <h2 id="capabilities-heading" className="mi-h2">
          From a single claim to a publishable dossier
        </h2>
        <p className="mi-lede">
          Every module works on the same evidence record. Previews are illustrative.
        </p>
      </div>
      <div className="mi-bento" ref={gridRef}>
        {CAPABILITIES.map((c) => (
          <article
            key={c.id}
            className={`mi-bento-card mi-span-${c.span}`}
            aria-labelledby={`cap-${c.id}`}
          >
            <div className="mi-bento-light" aria-hidden="true" />
            <div className="mi-bento-preview" aria-hidden="true">
              {c.preview}
            </div>
            <h3 id={`cap-${c.id}`} className="mi-bento-name">
              {c.name}
            </h3>
            <p className="mi-bento-line">{c.line}</p>
            <p className="mi-bento-detail">{c.detail}</p>
            <p className="mi-bento-links">
              <a className="mi-bento-link" href={c.href}>
                {c.cta} <span aria-hidden="true">→</span>
              </a>
              {c.extra && (
                <a className="mi-bento-link" href={c.extra.href}>
                  {c.extra.cta} <span aria-hidden="true">→</span>
                </a>
              )}
            </p>
          </article>
        ))}
      </div>
    </section>
  );
}
