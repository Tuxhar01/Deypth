'use client';

import React, { useCallback, useEffect, useState } from 'react';
import type { ReviewRecommendation, ReviewTriageReport } from '@ghostwriter/core';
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
  const res = await fetch(path, { credentials: 'same-origin', ...init });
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
        <span className={styles.pill}>
          Assessment: {r.factualStatus.replace(/_/g, ' ').toLowerCase()}
        </span>{' '}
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
  const [message, setMessage] = useState<string | null>(null);

  const loadItems = useCallback(async () => {
    const res = await api<{ items: ReviewItem[]; policy: Policy }>('/api/workspace/reviews');
    if (res.status === 200) {
      setItems(res.body.items);
      setPolicy(res.body.policy);
    }
  }, []);

  const open = useCallback(async (id: string) => {
    const res = await api<Loaded & { message?: string }>(`/api/workspace/reviews/${id}`);
    if (res.status === 200) {
      setLoaded(res.body);
      setSelected(new Set(res.body.selection?.claimIds ?? []));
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
    if (!loaded) return;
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
  };

  const queueChecks = async (retryIncomplete = false) => {
    if (!loaded) return;
    setConfirming(false);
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
    await open(loaded.reviewId);
  };

  const setState = async (recommendationId: string, state: string) => {
    if (!loaded) return;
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
  };

  const act = async (id: string, path: string, method: string) => {
    const res = await api<{ message?: string }>(`/api/workspace/reviews/${id}${path}`, { method });
    if (res.status >= 400) setMessage(res.body?.message ?? 'The action failed.');
    if (method === 'DELETE' && loaded?.reviewId === id) setLoaded(null);
    else if (loaded?.reviewId === id) await open(id);
    await loadItems();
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
      <p>
        Triage a draft into claims, choose which to check, and get evidence-linked editorial
        recommendations. Only the claims you select are checked. A review never rewrites the draft
        and never says it is accurate or ready to publish.
      </p>
      {policy && (
        <p className={styles.muted}>
          Up to {policy.limits.maxSelectedChars.toLocaleString()} selected characters,{' '}
          {policy.limits.maxClaims} listed claims and {policy.limits.maxSelectedClaims} checked
          claims. Triage reserves up to {policy.triageReservedModelRequests} model requests and
          makes no search; each check of up to {policy.limits.claimsPerCheck} claims is an
          investigation (up to {policy.checkReservedModelRequests} model requests, web searches, one
          daily attempt). Daily attempts used: {policy.dailyAttemptsUsed} of{' '}
          {policy.dailyAttemptLimit}. {policy.note}
        </p>
      )}
      <IngestionPanel
        idPrefix="review"
        heading="Draft to review"
        submitLabel="Start triage"
        maxScope={policy?.limits.maxSelectedChars ?? 20000}
        submit={submit}
      />
      {message && <p role="status">{message}</p>}

      <h3 className="section-title">Your reviews</h3>
      {items.length === 0 && <p>No reviews yet.</p>}
      <ul>
        {items.map((i) => (
          <li key={i.reviewId}>
            <strong>{i.state.toLowerCase().replace(/_/g, ' ')}</strong> ·{' '}
            {new Date(i.createdAt).toLocaleString()}{' '}
            <button type="button" className="btn" onClick={() => void open(i.reviewId)}>
              Open
            </button>{' '}
            <button
              type="button"
              className="btn"
              onClick={() => void act(i.reviewId, '/cancel', 'POST')}
            >
              Cancel
            </button>{' '}
            <button
              type="button"
              className="btn"
              onClick={() => void act(i.reviewId, '', 'DELETE')}
            >
              Delete
            </button>
          </li>
        ))}
      </ul>

      {loaded && !report && <p>Triage has not finished ({loaded.status.state.toLowerCase()}).</p>}
      {report && view && (
        <div>
          <h3 className="section-title">Draft overview and coverage</h3>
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
          <p>
            <button type="button" className="btn" onClick={() => void copy()}>
              Copy review summary
            </button>
          </p>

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
              <button type="button" className="btn" onClick={() => void saveSelection(selected)}>
                Save selection
              </button>{' '}
              {confirming ? (
                <span role="alert">
                  This saves the selection and queues {checks} investigation(s) of the selected
                  claims’ original wording, sent to the same AI and search providers as an
                  investigation. Checks beyond your active-job or daily limit are not queued.{' '}
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void saveSelection(selected).then(() => queueChecks(false))}
                  >
                    Queue checks
                  </button>{' '}
                  <button type="button" className="btn" onClick={() => setConfirming(false)}>
                    Cancel
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="btn"
                  disabled={selected.size === 0 || selected.size > max}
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
                      <button type="button" className="btn" onClick={() => void queueChecks(false)}>
                        Queue remaining checks
                      </button>
                    </p>
                  )}
                  {view.counts.checkIncomplete > 0 && inProgressCount === 0 && (
                    <p>
                      {view.counts.checkIncomplete} checked claim(s) ended incomplete and need
                      another check.{' '}
                      <button type="button" className="btn" onClick={() => void queueChecks(true)}>
                        Retry incomplete checks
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
      )}
    </section>
  );
}

export default ReviewWorkspace;
