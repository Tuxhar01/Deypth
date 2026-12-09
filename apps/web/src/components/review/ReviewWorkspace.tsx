'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ReviewRecommendation, ReviewTriageReport } from '@ghostwriter/core';
import { humanizeEnumCode, humanizeWorkspaceJob } from '../../lib/status-labels';
import { IngestionPanel, type IngestionSubmitResult } from '../IngestionPanel';
import {
  CLAIM_STATUS_LABEL,
  PRIORITY_REASON_LABEL,
  RECOMMENDATION_LABEL,
  reviewSummaryLines,
  type ReviewView,
} from '../../lib/review-format';
import styles from '../report/report.module.css';

interface Policy {
  limits: {
    maxSelectedChars: number;
    maxClaims: number;
    maxSelectedClaims: number;
    claimsPerCheck: number;
  };
  triageReservedModelRequests: number;
  checkReservedModelRequests: number;
  checksForSelection: number;
  reservedModelRequestsForSelection: number;
  dailyAttemptsUsed: number;
  dailyAttemptLimit: number;
  activeJobLimit: number;
  note: string;
}

interface ReviewItem {
  reviewId: string;
  state: string;
  createdAt: string;
  resultStatus: string | null;
}

interface Loaded {
  reviewId: string;
  status: { state: string };
  report: ReviewTriageReport | null;
  selection: { claimIds: string[]; confirmedAt: string | null } | null;
  view: ReviewView | null;
  policy: Policy;
}

const ACTIVE = new Set(['QUEUED', 'RUNNING']);

async function api<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const signal =
    init?.signal ??
    (typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
      ? AbortSignal.timeout(15_000)
      : undefined);
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...(signal ? { signal } : {}),
    ...init,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

function Recommendation({
  r,
  onState,
  onOpenInvestigation,
}: {
  r: ReviewRecommendation;
  onState: (id: string, state: ReviewRecommendation['state']) => void;
  onOpenInvestigation?: (id: string) => void;
}) {
  return (
    <article className={styles.card} aria-label={RECOMMENDATION_LABEL[r.kind]}>
      <p>
        <span className={styles.pill}>{RECOMMENDATION_LABEL[r.kind]}</span>{' '}
        <span className={styles.pill}>Assessment: {humanizeEnumCode(r.factualStatus)}</span>{' '}
        <span className={styles.pill}>{r.state.toLowerCase()}</span>
      </p>
      <blockquote className={styles.quote}>
        “{r.passage.quote}”
        <footer className={styles.muted}>
          Original draft passage, characters {r.passage.scopeStart + 1}–{r.passage.scopeEnd}
        </footer>
      </blockquote>
      <p>{r.instruction}</p>
      {r.suggestedWording ? (
        <p>
          <strong>Suggested wording (from an established Lens clarification):</strong>{' '}
          {r.suggestedWording}
        </p>
      ) : (
        <p className={styles.muted}>
          No suggested wording: none is generated without verified evidence and an eligible path.
          The draft is never rewritten.
        </p>
      )}
      <details>
        <summary>Evidence ({r.evidence.length})</summary>
        {r.evidence.length === 0 && <p className={styles.muted}>No cited passage.</p>}
        <ul>
          {r.evidence.map((e) => (
            <li key={e.evidenceId}>
              <blockquote className={styles.quote}>
                “{e.quotation}”
                <footer className={styles.muted}>
                  {e.sourceTitle} · {e.sourceUrl} · {e.stance?.toLowerCase() ?? 'context'} ·{' '}
                  {e.evidenceClass?.toLowerCase() ?? 'class not recorded'} · evidence {e.evidenceId}
                </footer>
              </blockquote>
            </li>
          ))}
        </ul>
      </details>
      {r.uncertainty.length > 0 && (
        <details>
          <summary>Uncertainty ({r.uncertainty.length})</summary>
          <ul>
            {r.uncertainty.map((u) => (
              <li key={u}>{u}</li>
            ))}
          </ul>
        </details>
      )}
      <p>
        {(['ACCEPTED', 'DISMISSED', 'PENDING'] as const).map((s) => (
          <button
            key={s}
            type="button"
            className="btn"
            aria-pressed={r.state === s}
            onClick={() => onState(r.id, s)}
          >
            {s === 'ACCEPTED' ? 'Accept' : s === 'DISMISSED' ? 'Dismiss' : 'Mark pending'}
          </button>
        ))}{' '}
        {onOpenInvestigation && (
          <button
            type="button"
            className="btn"
            onClick={() => onOpenInvestigation(r.investigationId)}
          >
            Open check (Lens, Challenge, Trace)
          </button>
        )}
      </p>
    </article>
  );
}

export function ReviewWorkspace({
  onOpenInvestigation,
  initialId,
}: {
  onOpenInvestigation?: (id: string) => void;
  /** Opens this review on mount (from the workspace library). */
  initialId?: string;
}) {
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [isQueueing, setIsQueueing] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const queueingRef = useRef(false);

  const loadItems = useCallback(async () => {
    const res = await api<{ items: ReviewItem[]; policy: Policy }>('/api/workspace/reviews');
    if (res.status === 200) {
      setItems(res.body.items);
      setPolicy(res.body.policy);
    }
  }, []);

  const open = useCallback(async (id: string, opts?: { preserveSelection?: boolean }) => {
    const res = await api<Loaded & { message?: string }>(`/api/workspace/reviews/${id}`);
    if (res.status === 200) {
      setLoaded(res.body);
      if (!opts?.preserveSelection) {
        setSelected(new Set(res.body.selection?.claimIds ?? []));
      }
      if (res.body.report) {
        setMessage((prev) => (prev && prev.startsWith('Triage queued.') ? null : prev));
      }
    } else setMessage(res.body?.message ?? 'The review could not be loaded.');
  }, []);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);
  useEffect(() => {
    if (initialId) void open(initialId);
  }, [initialId, open]);
  const busy =
    items.some((i) => ACTIVE.has(i.state)) ||
    (loaded?.view?.checks.some((c) => ACTIVE.has(c.state)) ?? false);
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => {
      void loadItems();
      if (loaded) void open(loaded.reviewId);
    }, 4000);
    return () => clearInterval(timer);
  }, [busy, loadItems, loaded, open]);

  const submit = async (body: unknown, key: string): Promise<IngestionSubmitResult> => {
    const b = body as { text?: string; ingestion?: unknown };
    const ingestion = b.ingestion ?? { kind: 'TEXT', text: b.text ?? '' };
    const res = await api<{ message?: string; reviewId?: string }>('/api/workspace/reviews', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({ ingestion }),
    });
    await loadItems();
    if (res.status === 202 || res.status === 200) {
      setMessage('Triage queued. Claims appear here when it finishes.');
      return { ok: true };
    }
    return { ok: false, message: res.body?.message ?? 'The review could not be queued.' };
  };

  const saveSelection = async (ids: Set<string>) => {
    if (!loaded || busyAction === 'selection') return;
    setBusyAction('selection');
    try {
      const res = await api<{ message?: string }>(
        `/api/workspace/reviews/${loaded.reviewId}/selection`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ claimIds: [...ids] }),
        },
      );
      if (res.status !== 200) setMessage(res.body?.message ?? 'The selection could not be saved.');
      await open(loaded.reviewId);
    } finally {
      setBusyAction(null);
    }
  };

  const queueChecks = async (retryIncomplete = false) => {
    if (!loaded || queueingRef.current) return;
    queueingRef.current = true;
    setIsQueueing(true);
    setConfirming(false);
    try {
      const res = await api<{ message?: string }>(
        `/api/workspace/reviews/${loaded.reviewId}/checks`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: JSON.stringify({ retryIncomplete }),
        },
      );
      setMessage(res.body?.message ?? 'The checks could not be queued.');
      await open(loaded.reviewId, { preserveSelection: res.status >= 400 });
    } finally {
      queueingRef.current = false;
      setIsQueueing(false);
    }
  };

  const setState = async (recommendationId: string, state: string) => {
    if (!loaded || busyAction === recommendationId) return;
    setBusyAction(recommendationId);
    try {
      const res = await api<{ message?: string }>(
        `/api/workspace/reviews/${loaded.reviewId}/recommendations`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ recommendationId, state }),
        },
      );
      if (res.status !== 200) setMessage(res.body?.message ?? 'The decision could not be saved.');
      await open(loaded.reviewId);
    } finally {
      setBusyAction(null);
    }
  };

  const act = async (id: string, path: string, method: string) => {
    if (busyAction === id) return;
    setBusyAction(id);
    try {
      const res = await api<{ message?: string }>(`/api/workspace/reviews/${id}${path}`, {
        method,
      });
      if (res.status >= 400) setMessage(res.body?.message ?? 'The action failed.');
      if (method === 'DELETE' && loaded?.reviewId === id) setLoaded(null);
      else if (loaded?.reviewId === id) await open(id);
      await loadItems();
    } finally {
      setBusyAction(null);
    }
  };

  const copy = async () => {
    if (!loaded?.report || !loaded.view) return;
    try {
      await navigator.clipboard.writeText(
        reviewSummaryLines(loaded.report, loaded.view).join('\n'),
      );
      setMessage('Review summary copied.');
    } catch {
      setMessage('Copy failed.');
    }
  };

  const view = loaded?.view ?? null;
  const report = loaded?.report ?? null;
  const frozen = Boolean(loaded?.selection?.confirmedAt);
  const max = report?.limits.maxSelectedClaims ?? 12;
  const perCheck = report?.limits.claimsPerCheck ?? 3;
  const checks = Math.ceil(Math.min(selected.size, max) / perCheck);
  const pending = view?.recommendations.filter((r) => r.state === 'PENDING') ?? [];
  const resolved = view?.recommendations.filter((r) => r.state !== 'PENDING') ?? [];

  return (
    <section aria-labelledby="review-heading">
      <h2 id="review-heading">Editorial review</h2>
      <div className="review-stepper" aria-label="Editorial review workflow">
        <span className={`review-step-item${!loaded ? ' review-step-active' : ''}`}>1. Draft</span>
        <span
          className={`review-step-item${loaded && (view?.checks.length ?? 0) === 0 ? ' review-step-active' : ''}`}
        >
          2. Select claims
        </span>
        <span
          className={`review-step-item${loaded && (view?.checks.length ?? 0) > 0 && resolved.length === 0 ? ' review-step-active' : ''}`}
        >
          3. Check evidence
        </span>
        <span
          className={`review-step-item${loaded && resolved.length > 0 ? ' review-step-active' : ''}`}
        >
          4. Review recommendations
        </span>
      </div>
      {message && <p role="status">{message}</p>}

      {!loaded ? (
        <>
          <p>
            Analyze a draft into claims, choose which to check, and review evidence-linked editorial
            recommendations. Only the claims you select are checked. A review never rewrites the
            draft or judges overall readiness to publish.
          </p>
          {policy && (
            <p className={styles.muted}>
              Up to {policy.limits.maxSelectedChars.toLocaleString()} selected characters,{' '}
              {policy.limits.maxClaims} listed claims and {policy.limits.maxSelectedClaims} checked
              claims. Claim triage reserves up to {policy.triageReservedModelRequests} model
              requests and makes no search; each check of up to {policy.limits.claimsPerCheck}{' '}
              claims is an investigation (up to {policy.checkReservedModelRequests} model requests,
              web searches, one daily attempt). Daily attempts used: {policy.dailyAttemptsUsed} of{' '}
              {policy.dailyAttemptLimit}. {policy.note}
            </p>
          )}
          <IngestionPanel
            idPrefix="review-draft"
            heading="Draft to review"
            submitLabel="Analyze draft"
            maxScope={policy?.limits.maxSelectedChars ?? 20000}
            submit={submit}
          />

          <h3 className="section-title">Processing &amp; recent reviews</h3>
          {items.length === 0 && (
            <p className="empty-state-box">
              No reviews yet. Submit a draft above to triage claims.
            </p>
          )}
          <ul className={styles.list}>
            {items.map((i) => (
              <li key={i.reviewId} className={styles.card}>
                <strong>{humanizeWorkspaceJob(i.state, i.resultStatus, 'REVIEW')}</strong> ·{' '}
                {new Date(i.createdAt).toLocaleString()}
                <div className={styles.actionBar}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void open(i.reviewId)}
                  >
                    Open
                  </button>
                  {ACTIVE.has(i.state) && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busyAction === i.reviewId}
                      onClick={() => void act(i.reviewId, '/cancel', 'POST')}
                    >
                      Cancel
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={busyAction === i.reviewId}
                    onClick={() => void act(i.reviewId, '', 'DELETE')}
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : !report ? (
        <div className={styles.card}>
          <div className={styles.workspaceHeaderRow}>
            <strong>{humanizeWorkspaceJob(loaded.status.state, null, 'REVIEW')}</strong>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setLoaded(null)}
            >
              ← All reviews &amp; new draft
            </button>
          </div>
          <p className={styles.muted}>
            Claim triage has not finished yet. Active runs update automatically every few seconds.
          </p>
          {ACTIVE.has(loaded.status.state) && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busyAction === loaded.reviewId}
              onClick={() => void act(loaded.reviewId, '/cancel', 'POST')}
            >
              Cancel triage
            </button>
          )}
        </div>
      ) : (
        report &&
        view && (
          <div>
            <ol className="step-flow" aria-label="Editorial review stages">
              <li className="step-pill step-pill-active">1. Draft triaged</li>
              <li
                className={`step-pill ${!frozen || view.counts.checked === 0 ? 'step-pill-active' : ''}`}
              >
                2. Select claims &amp; verify
              </li>
              <li className={`step-pill ${view.counts.checked > 0 ? 'step-pill-active' : ''}`}>
                3. Editorial recommendations ({pending.length} open)
              </li>
            </ol>
            <div className={styles.workspaceHeaderRow}>
              <h3 className="section-title">Draft overview and coverage</h3>
              <div className={styles.actionBar}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void copy()}
                >
                  Copy review summary
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setLoaded(null)}
                >
                  ← All reviews &amp; new draft
                </button>
              </div>
            </div>
            <p role="status">{view.coverageStatement}</p>
            <ul className={styles.muted}>
              <li>
                {report.coverage.charactersSelected.toLocaleString()} characters selected in{' '}
                {report.coverage.segmentsTotal} segment(s) ({report.coverage.segmentsExtracted}{' '}
                triaged); {report.coverage.charactersNotSelected.toLocaleString()} not selected.
              </li>
              <li>
                {view.counts.extracted} extracted · {view.counts.listed} listed ·{' '}
                {view.counts.selected} selected · {view.counts.checked} checked ·{' '}
                {view.counts.checkIncomplete} check incomplete · {view.counts.notSelected} not
                selected (unchecked) · {view.counts.unlocated} not located
              </li>
              {report.coverage.limitations.map((l) => (
                <li key={l}>{l}</li>
              ))}
              {report.notices.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>

            <h3 className="section-title">Claims</h3>
            <ol>
              {view.claims.map((v) => (
                <li key={v.claim.id}>
                  <label>
                    <input
                      type="checkbox"
                      disabled={frozen || !v.claim.selectable}
                      checked={selected.has(v.claim.id)}
                      onChange={(e) => {
                        const next = new Set(selected);
                        if (e.target.checked) next.add(v.claim.id);
                        else next.delete(v.claim.id);
                        setSelected(next);
                      }}
                    />{' '}
                    “{v.claim.span?.quote ?? v.claim.text}”
                  </label>
                  <div className={styles.muted}>
                    {CLAIM_STATUS_LABEL[v.status]} · priority {v.claim.priority.score}
                    {v.claim.priority.reasons.length > 0 &&
                      ` (${v.claim.priority.reasons.map((r) => PRIORITY_REASON_LABEL[r] ?? r).join(', ')})`}
                    {v.note ? ` · ${v.note}` : ''}
                  </div>
                  {v.assessments.map((a) => (
                    <div key={a.investigationClaimId} className={styles.muted}>
                      Assessment: {a.factualStatus.replace(/_/g, ' ').toLowerCase()} ·{' '}
                      {a.supporting.length} supporting, {a.contradicting.length} contradicting
                      passage(s)
                      {a.questions.length > 0 && ` · questions: ${a.questions.join(' ')}`}
                      {a.computations.length > 0 && ` · computations: ${a.computations.join(' ')}`}
                    </div>
                  ))}
                </li>
              ))}
            </ol>
            {!frozen ? (
              <p>
                {selected.size} selected (at most {max}) → {checks} check(s), up to{' '}
                {checks * (loaded?.policy.checkReservedModelRequests ?? 0)} model requests and{' '}
                {checks} daily attempt(s).{' '}
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={busyAction === 'selection'}
                  onClick={() => void saveSelection(selected)}
                >
                  Save selection
                </button>{' '}
                {confirming ? (
                  <span role="alert">
                    This saves the selection and queues {checks} investigation(s) of the selected
                    claims’ original wording, sent to the same AI and search providers as an
                    investigation. Checks beyond your active-job or daily limit are not queued.{' '}
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={isQueueing}
                      onClick={() => void saveSelection(selected).then(() => queueChecks(false))}
                    >
                      {isQueueing ? 'Queuing…' : 'Queue checks'}
                    </button>{' '}
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setConfirming(false)}
                    >
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={selected.size === 0 || selected.size > max || isQueueing}
                    onClick={() => setConfirming(true)}
                  >
                    Check selected claims…
                  </button>
                )}
              </p>
            ) : (
              (() => {
                const notQueuedCount = view.claims.filter((c) => c.status === 'SELECTED').length;
                const inProgressCount = view.claims.filter(
                  (c) => c.status === 'CHECK_QUEUED' || c.status === 'CHECK_RUNNING',
                ).length;
                return (
                  <>
                    {inProgressCount > 0 && (
                      <p className={styles.muted}>
                        Checks in progress ({inProgressCount} selected claim(s) queued or running)…
                      </p>
                    )}
                    {notQueuedCount > 0 && (
                      <p>
                        {notQueuedCount} selected claim(s) have not been queued yet.{' '}
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={isQueueing}
                          onClick={() => void queueChecks(false)}
                        >
                          {isQueueing ? 'Queuing…' : 'Queue remaining checks'}
                        </button>
                      </p>
                    )}
                    {view.counts.checkIncomplete > 0 && inProgressCount === 0 && (
                      <p>
                        {view.counts.checkIncomplete} checked claim(s) ended incomplete and need
                        another check.{' '}
                        <button
                          type="button"
                          className="btn btn-copper btn-sm"
                          disabled={isQueueing}
                          onClick={() => void queueChecks(true)}
                        >
                          {isQueueing ? 'Queuing…' : 'Retry incomplete checks'}
                        </button>
                      </p>
                    )}
                  </>
                );
              })()
            )}

            <h3 className="section-title">Editorial findings ({pending.length} unresolved)</h3>
            {pending.length === 0 && <p className={styles.muted}>No unresolved recommendation.</p>}
            {pending.map((r) => (
              <Recommendation
                key={r.id}
                r={r}
                onState={(id, s) => void setState(id, s)}
                {...(onOpenInvestigation ? { onOpenInvestigation } : {})}
              />
            ))}
            <h3 className="section-title">Resolved items ({resolved.length})</h3>
            {resolved.map((r) => (
              <Recommendation
                key={r.id}
                r={r}
                onState={(id, s) => void setState(id, s)}
                {...(onOpenInvestigation ? { onOpenInvestigation } : {})}
              />
            ))}

            <h3 className="section-title">Review checklist</h3>
            <ul>
              {view.checklist.map((c) => (
                <li key={c.item}>
                  {c.done ? '☑' : '☐'} {c.item}
                </li>
              ))}
            </ul>
          </div>
        )
      )}
    </section>
  );
}

export default ReviewWorkspace;
