'use client';

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { CompareReport, CompareVerification, TraceGraph } from '@ghostwriter/core';
import type { NormalizedDocument } from '@ghostwriter/ingestion';
import { humanizeWorkspaceJob } from '../../lib/status-labels';
import { IngestionPanel, type IngestionSubmitResult } from '../IngestionPanel';
import type { ComparisonDocumentText, VerificationPolicy } from './CompareReportView';
import styles from '../report/report.module.css';

const CompareReportView = React.lazy(() => import('./CompareReportView'));

interface Slot {
  key: string;
  label: string;
  ingestion: unknown | null;
  summary: string | null;
}

interface ComparisonItem {
  comparisonId: string;
  state: string;
  createdAt: string;
  cancelRequested: boolean;
  errorCode: string | null;
  resultStatus: string | null;
  labels: string[];
  saved?: boolean;
  expiresAt?: string | null;
}

interface Policy extends VerificationPolicy {
  limits: {
    maxDocuments: number;
    maxCharsPerDocument: number;
    maxClaimsPerDocument: number;
    maxCandidatePairs: number;
    maxAdjudications: number;
  };
  reservedModelRequests: number;
  note: string;
}

interface Loaded {
  comparisonId: string;
  report: CompareReport | null;
  verifications: CompareVerification[];
  trace: TraceGraph | null;
  documents: ComparisonDocumentText[];
  status: { state: string };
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

const newSlot = (n: number): Slot => ({
  key: `s${n}-${Math.random().toString(36).slice(2, 8)}`,
  label: `Document ${n}`,
  ingestion: null,
  summary: null,
});

/** Summary of what was selected and excluded, shown before submission. */
function summarize(ingestion: unknown): string {
  const ing = ingestion as {
    kind: string;
    text?: string;
    document?: NormalizedDocument;
    selection?: { blockIds: string[] };
  };
  if (ing.kind === 'TEXT') return `Text, ${ing.text?.length ?? 0} characters (all selected).`;
  const doc = ing.document!;
  const selected = new Set(ing.selection?.blockIds ?? []);
  const chosen = doc.blocks.filter((b) => selected.has(b.id));
  const chars = chosen.reduce((s, b) => s + b.text.length, 0);
  return `${doc.kind === 'URL' ? 'Web page' : doc.kind === 'PDF' ? 'PDF' : 'Image'}: ${chosen.length} of ${doc.blocks.length} blocks selected (${chars.toLocaleString()} of ${doc.text.length.toLocaleString()} characters); ${doc.blocks.length - chosen.length} block(s) excluded and not compared.`;
}

export function CompareWorkspace({
  onOpenInvestigation,
  initialId,
}: {
  onOpenInvestigation?: (id: string) => void;
  /** Opens this comparison on mount (from the workspace library). */
  initialId?: string;
}) {
  const [slots, setSlots] = useState<Slot[]>([newSlot(1), newSlot(2)]);
  const [items, setItems] = useState<ComparisonItem[]>([]);
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const draftKey = useRef<string | null>(null);
  const submittingRef = useRef(false);

  const loadItems = useCallback(async () => {
    const res = await api<{ items: ComparisonItem[]; policy: Policy }>(
      '/api/workspace/comparisons',
    );
    if (res.status === 200) {
      setItems(res.body.items);
      setPolicy(res.body.policy);
    }
  }, []);

  const open = useCallback(async (id: string) => {
    const res = await api<Loaded & { message?: string }>(`/api/workspace/comparisons/${id}`);
    if (res.status === 200) {
      setLoaded(res.body);
      if (res.body.report) {
        setMessage((prev) => (prev && prev.startsWith('Comparison queued.') ? null : prev));
      }
    } else setMessage(res.body?.message ?? 'The comparison could not be loaded.');
  }, []);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);
  useEffect(() => {
    if (initialId) void open(initialId);
  }, [initialId, open]);

  const hasActive = items.some((i) => ACTIVE.has(i.state));
  useEffect(() => {
    if (!hasActive) return;
    const timer = setInterval(() => void loadItems(), 4000);
    return () => clearInterval(timer);
  }, [hasActive, loadItems]);

  const ready = slots.filter((s) => s.ingestion !== null);
  const canSubmit =
    ready.length >= 2 &&
    ready.length === slots.length &&
    slots.every((s) => s.label.trim().length > 0);

  const setSlot = (key: string, patch: Partial<Slot>) => {
    draftKey.current = null;
    setSlots((prev) => prev.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  };

  const submit = async () => {
    if (!canSubmit || submittingRef.current) return;
    submittingRef.current = true;
    setIsSubmitting(true);
    draftKey.current ??= crypto.randomUUID();
    try {
      const res = await api<{ message?: string; comparisonId?: string }>(
        '/api/workspace/comparisons',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': draftKey.current },
          body: JSON.stringify({
            documents: slots.map((s) => ({ label: s.label.trim(), ingestion: s.ingestion })),
          }),
        },
      );
      if (res.status === 202 || res.status === 200) {
        setMessage('Comparison queued. Track progress below.');
        setSlots([newSlot(1), newSlot(2)]);
        draftKey.current = null;
        await loadItems();
      } else {
        setMessage(res.body?.message ?? 'The comparison could not be queued.');
      }
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const act = async (id: string, path: string, method = 'POST', key?: string) => {
    if (busyActionId === id) return;
    setBusyActionId(id);
    try {
      const res = await api<{ message?: string }>(`/api/workspace/comparisons/${id}${path}`, {
        method,
        headers: key ? { 'Idempotency-Key': key } : {},
      });
      if (res.status >= 400) setMessage(res.body?.message ?? 'The action failed.');
      await loadItems();
    } finally {
      setBusyActionId(null);
    }
  };

  const verify = async (claimIds: string[]): Promise<string | null> => {
    if (!loaded) return null;
    const res = await api<{ verificationId?: string; message?: string }>(
      `/api/workspace/comparisons/${loaded.comparisonId}/verifications`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ claimIds }),
      },
    );
    await open(loaded.comparisonId);
    if (res.status >= 400) setMessage(res.body?.message ?? 'The verification could not be queued.');
    return res.body?.verificationId ?? null;
  };

  return (
    <section aria-labelledby="compare-heading">
      <h2 id="compare-heading">Compare documents</h2>
      {message && <p role="status">{message}</p>}

      {loaded?.report ? (
        <section aria-label="Comparison report">
          <div className={styles.workspaceHeaderRow}>
            <h3>Comparison: {loaded.report.documents.map((d) => d.label).join(' / ')}</h3>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setLoaded(null)}
            >
              ← All comparisons &amp; new setup
            </button>
          </div>
          <Suspense fallback={<p>Loading the comparison…</p>}>
            <CompareReportView
              report={loaded.report}
              verifications={loaded.verifications}
              trace={loaded.trace}
              documents={loaded.documents}
              policy={policy}
              onVerify={verify}
              {...(onOpenInvestigation ? { onOpenInvestigation } : {})}
            />
          </Suspense>
        </section>
      ) : (
        <>
          <p className={styles.muted}>
            Compare two to four documents claim by claim. Agreement between documents does not
            establish truth, and comparisons never decide which document is right; verify selected
            claims externally afterwards.
          </p>
          <div className={styles.slots}>
            {slots.map((s, i) => (
              <div key={s.key} className={styles.card}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.5rem',
                    marginBottom: '0.5rem',
                  }}
                >
                  <label
                    htmlFor={`${s.key}-label`}
                    style={{ fontWeight: 600, fontSize: '0.88rem' }}
                  >
                    Label for document {i + 1}
                  </label>
                  <input
                    id={`${s.key}-label`}
                    value={s.label}
                    maxLength={80}
                    onChange={(e) => setSlot(s.key, { label: e.target.value })}
                    style={{ flex: '1 1 auto', maxWidth: '16rem' }}
                  />
                </div>
                {s.ingestion ? (
                  <p>
                    <span className={styles.pill}>Ready</span> {s.summary}{' '}
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setSlot(s.key, { ingestion: null, summary: null })}
                    >
                      Replace
                    </button>
                  </p>
                ) : (
                  <IngestionPanel
                    idPrefix={`compare-${s.key}`}
                    heading={s.label.trim() || `Document ${i + 1}`}
                    hideHeading
                    submitLabel="Use this document"
                    submit={async (body: unknown): Promise<IngestionSubmitResult> => {
                      const b = body as { text?: string; ingestion?: unknown };
                      const ingestion = b.ingestion ?? { kind: 'TEXT', text: b.text ?? '' };
                      const tooLong =
                        (ingestion as { kind: string; text?: string }).kind === 'TEXT' &&
                        (b.text?.length ?? 0) > (policy?.limits.maxCharsPerDocument ?? 5000);
                      if (tooLong)
                        return {
                          ok: false,
                          message: `A document may have at most ${policy?.limits.maxCharsPerDocument ?? 5000} characters.`,
                        };
                      setSlot(s.key, { ingestion, summary: summarize(ingestion) });
                      return { ok: true };
                    }}
                  />
                )}
                {slots.length > 2 && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => setSlots((prev) => prev.filter((x) => x.key !== s.key))}
                  >
                    Remove document {i + 1}
                  </button>
                )}
              </div>
            ))}
          </div>
          {slots.length < (policy?.limits.maxDocuments ?? 4) && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setSlots((prev) => [...prev, newSlot(prev.length + 1)])}
            >
              Add a document
            </button>
          )}
          <div className={styles.card} aria-label="Resource estimate" style={{ marginTop: '1rem' }}>
            <h3 className="section-title">Before you start</h3>
            <ul>
              <li>
                {slots.length} document(s): one claim-extraction request each (at most{' '}
                {policy?.limits.maxClaimsPerDocument ?? 12} claims kept per document,{' '}
                {policy?.limits.maxCandidatePairs ?? 48} candidate pairs evaluated).
              </li>
              <li>
                Semantic adjudication of pairs: not run, because its prompt is not qualified for any
                model. Pairs that need it stay unresolved.
              </li>
              <li>
                No web search. Up to {policy?.reservedModelRequests ?? 11} model requests are
                reserved; actual use is usually {slots.length}.
              </li>
              <li>
                Counts as one daily attempt
                {policy ? ` (${policy.dailyAttemptsUsed} of ${policy.dailyAttemptLimit} used)` : ''}
                . {policy?.note}
              </li>
            </ul>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!canSubmit || isSubmitting}
              onClick={() => void submit()}
            >
              {isSubmitting ? 'Starting…' : 'Compare documents'}
            </button>
            {!canSubmit && (
              <p className={styles.muted} style={{ marginTop: '0.5rem' }}>
                Add and confirm every document (two to four) to continue.
              </p>
            )}
          </div>

          <h2>Processing &amp; recent comparisons</h2>
          {items.length === 0 && (
            <p className="empty-state-box">
              No comparisons yet. Add two to four documents above to start.
            </p>
          )}
          <ul className={styles.list}>
            {items.map((item) => {
              const isBusy = busyActionId === item.comparisonId;
              return (
                <li key={item.comparisonId} className={styles.card}>
                  <strong>{humanizeWorkspaceJob(item.state, item.resultStatus, 'COMPARE')}</strong>
                  {item.cancelRequested && ACTIVE.has(item.state) ? ' (cancelling)' : ''}
                  {item.errorCode
                    ? ` · ${item.errorCode.replace(/_/g, ' ').toLowerCase()}`
                    : ''} · {item.labels.join(' / ')}
                  <div className={styles.muted}>
                    {item.saved
                      ? 'Saved: kept until you delete it.'
                      : item.expiresAt
                        ? `Temporary: removed automatically after ${new Date(item.expiresAt).toLocaleDateString()}.`
                        : ''}
                  </div>
                  <div className={styles.actionBar}>
                    {ACTIVE.has(item.state) && !item.cancelRequested && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={isBusy}
                        onClick={() => void act(item.comparisonId, '/cancel')}
                      >
                        Cancel
                      </button>
                    )}
                    {item.resultStatus && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void open(item.comparisonId)}
                      >
                        Open comparison
                      </button>
                    )}
                    {['FAILED', 'CANCELLED', 'INTERRUPTED', 'PARTIAL_FAILURE'].includes(
                      item.state,
                    ) && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={isBusy}
                        onClick={() =>
                          void act(item.comparisonId, '/retry', 'POST', crypto.randomUUID())
                        }
                      >
                        Retry
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={isBusy}
                      onClick={() =>
                        void api(`/api/workspace/investigations/${item.comparisonId}/save`, {
                          method: item.saved ? 'DELETE' : 'POST',
                        }).then(loadItems)
                      }
                    >
                      {item.saved ? 'Unsave' : 'Save'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={isBusy}
                      onClick={() => {
                        if (
                          window.confirm(
                            'Delete this comparison, its documents and any linked verifications?',
                          )
                        ) {
                          void act(item.comparisonId, '', 'DELETE').then(() =>
                            setLoaded((l) => (l?.comparisonId === item.comparisonId ? null : l)),
                          );
                        }
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
