'use client';

import React, { Suspense, useEffect, useRef, useState } from 'react';

const EvidenceScene3D = React.lazy(() => import('./EvidenceScene3D'));

function detectWebGL(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

class SceneBoundary extends React.Component<{ children: React.ReactNode }, { hasError: boolean }> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    return this.state.hasError ? null : this.props.children;
  }
}

/**
 * Signature hero: an illustrative Evidence Deconstruction sequence built from the bundled Webb
 * demo fixture (an offline fixture, not a live result). A statement separates into atomic
 * claims, source passages, verified quotation matches, a contextual note and an evidence report.
 *
 * Depth comes from CSS perspective, preserve-3d and translateZ; connections are SVG. Motion uses
 * transforms and opacity only, pauses offscreen and in hidden tabs, and is replaced by the final
 * static composition when the user prefers reduced motion.
 */

const STATEMENT_PARTS = [
  { text: 'The James Webb Space Telescope ', claim: null },
  { text: 'launched on December 25, 2021', claim: 0 },
  { text: ', ', claim: null },
  { text: 'aboard an Ariane 5 rocket from Kourou', claim: 1 },
  { text: ', French Guiana.', claim: null },
] as const;

const CLAIMS = [
  'Webb launched on December 25, 2021.',
  'It launched aboard an Ariane 5 from Kourou.',
];

const SOURCE_BEFORE = 'The James Webb Space Telescope ';
const SOURCE_MATCH = 'launched on December 25, 2021, aboard an Ariane 5 rocket';
const SOURCE_AFTER = " from Europe's Spaceport in Kourou, French Guiana.";

export const DECONSTRUCTION_STEPS = [
  'Original statement',
  'Atomic claims',
  'Source passages',
  'Verified quotation match',
  'Contextual note',
  'Evidence report',
] as const;

const STEP_MS = 2600;

export function EvidenceDeconstruction() {
  const stageRef = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(DECONSTRUCTION_STEPS.length - 1);
  const [animated, setAnimated] = useState(false);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(true);
  const [webglReady, setWebglReady] = useState(false);
  const [isDark, setIsDark] = useState(false);

  // Reduced motion keeps the final, static composition. Otherwise the sequence starts at step 0.
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const apply = () => {
      setAnimated(!mq.matches);
      setStep(mq.matches ? DECONSTRUCTION_STEPS.length - 1 : 0);
      setWebglReady(!mq.matches && detectWebGL());
    };
    apply();
    mq.addEventListener('change', apply);
    const updateTheme = () =>
      setIsDark(document.documentElement.getAttribute('data-theme') === 'dark');
    updateTheme();
    const obs = new MutationObserver(updateTheme);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => {
      mq.removeEventListener('change', apply);
      obs.disconnect();
    };
  }, []);

  // Pause offscreen.
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setVisible(Boolean(e?.isIntersecting)), {
      threshold: 0.15,
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Advance the sequence while visible, unpaused, and the tab is shown.
  useEffect(() => {
    if (!animated || !visible || paused) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      // One extra tick holds the full composition before the loop restarts.
      setStep((s) => (s + 1) % (DECONSTRUCTION_STEPS.length + 1));
    }, STEP_MS);
    return () => window.clearInterval(timer);
  }, [animated, visible, paused]);

  // Mouse parallax: CSS variables on the stage, written at most once per frame. Fine pointers only.
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !animated || !window.matchMedia('(pointer: fine)').matches) return;
    let frame = 0;
    let x = 0;
    let y = 0;
    const onMove = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      x = (e.clientX - r.left) / r.width - 0.5;
      y = (e.clientY - r.top) / r.height - 0.5;
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          el.style.setProperty('--px', x.toFixed(3));
          el.style.setProperty('--py', y.toFixed(3));
        });
      }
    };
    const onLeave = () => {
      el.style.setProperty('--px', '0');
      el.style.setProperty('--py', '0');
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerleave', onLeave);
    return () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerleave', onLeave);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [animated]);

  // Step 6 is a short hold on the full composition before the loop restarts.
  const s = Math.min(step, DECONSTRUCTION_STEPS.length - 1);
  const on = (n: number) => (s >= n ? ' is-on' : '');

  return (
    <figure
      ref={stageRef}
      className={`mi-stage${animated ? ' is-animated' : ''}${visible ? '' : ' is-paused'}`}
      aria-labelledby="mi-stage-caption"
    >
      <div className="mi-atmos" aria-hidden="true" />
      <div className="mi-grid-plane" aria-hidden="true" />
      {webglReady && animated && (
        <div className="mi-webgl-backdrop" aria-hidden="true">
          <SceneBoundary>
            <Suspense fallback={null}>
              <EvidenceScene3D step={s} isDark={isDark} paused={!visible || paused} />
            </Suspense>
          </SceneBoundary>
        </div>
      )}
      <div className="mi-scene" aria-hidden="true">
        <div className={`mi-doc mi-doc-statement${s >= 1 ? ' is-split' : ''}`}>
          <span className="mi-doc-kicker">Statement</span>
          <p className="mi-doc-text">
            {STATEMENT_PARTS.map((p, i) => (
              <span
                key={i}
                className={p.claim === null ? undefined : `mi-span mi-span-${p.claim}${on(1)}`}
              >
                {p.text}
              </span>
            ))}
          </p>
          <span className={`mi-scan${s === 0 ? ' is-on' : ''}`} />
        </div>

        {CLAIMS.map((c, i) => (
          <div key={c} className={`mi-chip mi-chip-${i}${on(1)}`}>
            <span className="mi-chip-n">Claim {i + 1}</span>
            {c}
          </div>
        ))}

        <div className={`mi-doc mi-doc-source${on(2)}`}>
          <span className="mi-doc-kicker">Source passage · science.nasa.gov</span>
          <p className="mi-doc-text">
            {SOURCE_BEFORE}
            <mark className={`mi-quote${on(3)}`}>{SOURCE_MATCH}</mark>
            {SOURCE_AFTER}
          </p>
          <span className={`mi-scan${s === 2 ? ' is-on' : ''}`} />
        </div>

        <svg className={`mi-links${on(3)}`} viewBox="0 0 600 400" preserveAspectRatio="none">
          <path className="mi-link" d="M 150 205 C 260 205, 300 250, 380 262" />
          <path className="mi-link mi-link-b" d="M 170 262 C 270 262, 310 280, 380 282" />
        </svg>

        <div className={`mi-badge mi-badge-match${on(3)}`}>Verified verbatim at its offsets</div>

        <div className={`mi-card mi-card-context${on(4)}`}>
          <span className="mi-dot mi-dot-context" />
          <div>
            <strong>Contextual note</strong>
            <span>The source also names the launch site: Europe&apos;s Spaceport.</span>
          </div>
        </div>

        <div className={`mi-card mi-card-report${on(5)}`}>
          <span className="mi-doc-kicker">Evidence report</span>
          <div className="mi-report-row">
            <span className="mi-dot mi-dot-supported" /> 2 claims · factually accurate
          </div>
          <div className="mi-report-row">
            <span className="mi-dot mi-dot-accent" /> 1 verified citation
          </div>
          <div className="mi-report-row mi-muted">Coverage and limitations disclosed</div>
        </div>
      </div>

      <figcaption id="mi-stage-caption" className="mi-stage-caption">
        <span className="mi-illustrative">Illustrative sequence</span>
        <span>
          Built from a bundled offline demo fixture, not a live result. Step:{' '}
          <strong>{DECONSTRUCTION_STEPS[s]}</strong>
        </span>
        {animated && (
          <button
            type="button"
            className="mi-step-rail-btn"
            aria-pressed={paused}
            aria-label={paused ? 'Play evidence sequence' : 'Pause evidence sequence'}
            onClick={() => setPaused((p) => !p)}
          >
            {paused ? 'Play' : 'Pause'}
          </button>
        )}
      </figcaption>
      <ol className="mi-step-rail" aria-label="Evidence deconstruction steps">
        {DECONSTRUCTION_STEPS.map((label, i) => (
          <li key={label} className={i <= s ? 'is-on' : undefined}>
            <button
              type="button"
              className="mi-step-rail-btn"
              aria-pressed={s === i}
              onClick={() => setStep(i)}
            >
              {label}
            </button>
          </li>
        ))}
      </ol>
    </figure>
  );
}
