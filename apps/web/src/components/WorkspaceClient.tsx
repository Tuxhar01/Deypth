'use client';

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { InvestigationResponse } from '../lib/api-types';
import { humanizeWorkspaceJob } from '../lib/status-labels';
import { IngestionPanel, type IngestionSubmitResult } from './IngestionPanel';
import { ReportExperience } from './report/ReportExperience';
import styles from './report/report.module.css';

const CompareWorkspace = React.lazy(() =>
  import('./compare/CompareWorkspace').then((m) => ({ default: m.CompareWorkspace })),
);
const WorkspaceLibrary = React.lazy(() =>
  import('./library/WorkspaceLibrary').then((m) => ({ default: m.WorkspaceLibrary })),
);
const ReviewWorkspace = React.lazy(() =>
  import('./review/ReviewWorkspace').then((m) => ({ default: m.ReviewWorkspace })),
);

interface AccountState {
  workspaceEnabled: boolean;
  providers: string[];
  signedIn: boolean;
  user: { name: string | null; email: string | null; allowed: boolean } | null;
  usage: {
    attemptsLast24h: number;
    uncertainAttemptsLast24h: number;
    dailyAttemptLimit: number;
  } | null;
}

interface StageProgress {
  stage: string;
  status: string;
  startedAt: string;
  completedAt?: string;
}

interface JobItem {
  investigationId: string;
  state: string;
  attemptCount: number;
  maxAttempts: number;
  createdAt: string;
  finishedAt: string | null;
  currentStage: string | null;
  cancelRequested: boolean;
  errorCode: string | null;
  reportAvailable: boolean;
  reportStatus: string | null;
  inputPreview?: string;
  stages?: StageProgress[];
  saved?: boolean;
  expiresAt?: string | null;
}

const ACTIVE = new Set(['QUEUED', 'RUNNING']);

type WorkspaceMode = 'investigate' | 'compare' | 'review' | 'library';
const MODES: Array<{ id: WorkspaceMode; label: string }> = [
  { id: 'investigate', label: 'Investigate' },
  { id: 'compare', label: 'Compare' },
  { id: 'review', label: 'Review' },
  { id: 'library', label: 'Library' },
];

function readModeFromLocation(): WorkspaceMode {
  if (typeof window === 'undefined') return 'investigate';
  const m = new URLSearchParams(window.location.search).get('mode');
  return m === 'compare' || m === 'review' || m === 'library' || m === 'investigate'
    ? m
    : 'investigate';
}

async function api<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(path, { credentials: 'same-origin', ...init });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

function stageLine(job: JobItem): string {
  // Real recorded stages only. No percentages are estimated.
  const done = (job.stages ?? []).filter((s) => s.status === 'COMPLETED').length;
  if (job.state === 'RUNNING') {
    return job.currentStage
      ? `Stage: ${job.currentStage.replace(/_/g, ' ').toLowerCase()} (${done} stages finished)`
      : `${done} stages finished`;
  }
  return '';
}

export function WorkspaceClient() {
  const [account, setAccount] = useState<AccountState | null>(null);
  const [items, setItems] = useState<JobItem[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [report, setReport] = useState<InvestigationResponse | null>(null);
  const [investigateSubView, setInvestigateSubView] = useState<'input' | 'report'>('input');
  const [shareLink, setShareLink] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, JobItem>>({});
  const [mode, setModeState] = useState<WorkspaceMode>(readModeFromLocation);
  const [openId, setOpenId] = useState<string | undefined>(undefined);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const busyJobRef = useRef<string | null>(null);

  const setMode = useCallback((next: WorkspaceMode) => {
    setModeState(next);
    if (typeof window !== 'undefined') {
      try {
        const url = new URL(window.location.href);
        if (url.searchParams.get('mode') !== next) {
          url.searchParams.set('mode', next);
          window.history.pushState(null, '', `${url.pathname}${url.search}${url.hash}`);
        }
      } catch {
        // Ignore history restrictions
      }
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPop = () => setModeState(readModeFromLocation());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const loadAccount = useCallback(async () => {
    const res = await api<AccountState>('/api/account');
    setAccount(res.body);
  }, []);

  const loadItems = useCallback(async () => {
    const res = await api<{ items: JobItem[] }>('/api/workspace/investigations?limit=50');
    if (res.status === 200) setItems(res.body.items);
  }, []);

  useEffect(() => {
    void loadAccount();
  }, [loadAccount]);

  useEffect(() => {
    if (!account?.signedIn || !account.user?.allowed) return;
    void loadItems();
  }, [account, loadItems]);

  // Poll while work is active. Each poll also lets the server resume queued work.
  const hasActive = items.some((i) => ACTIVE.has(i.state));
  useEffect(() => {
    if (!hasActive) return;
    const timer = setInterval(async () => {
      await loadItems();
      for (const item of items.filter((i) => i.state === 'RUNNING')) {
        const res = await api<JobItem>(`/api/workspace/investigations/${item.investigationId}`);
        if (res.status === 200) setDetails((d) => ({ ...d, [item.investigationId]: res.body }));
      }
    }, 4000);
    return () => clearInterval(timer);
  }, [hasActive, items, loadItems]);

  const signIn = async (provider: string) => {
    const res = await api<{ url?: string }>('/api/auth/sign-in/social', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, callbackURL: '/workspace' }),
    });
    if (res.body?.url) window.location.assign(res.body.url);
    else setMessage('Sign-in could not be started.');
  };

  const signOut = async () => {
    await api('/api/auth/sign-out', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    setItems([]);
    setReport(null);
    await loadAccount();
  };

  // One Idempotency-Key per draft (kept by the panel), so a retried submit of the same draft
  // cannot create a second job.
  const submit = async (body: unknown, idempotencyKey: string): Promise<IngestionSubmitResult> => {
    const res = await api<{ error?: string; message?: string }>('/api/workspace/investigations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(body),
    });
    if (res.status === 202 || res.status === 200) {
      setMessage('Queued. Track live stage progress below.');
      setInvestigateSubView('input');
      await loadItems();
      await loadAccount();
      return { ok: true };
    }
    return { ok: false, message: res.body?.message ?? 'The investigation could not be queued.' };
  };

  const cancel = async (id: string) => {
    if (busyJobRef.current === id) return;
    busyJobRef.current = id;
    setBusyJobId(id);
    try {
      await api(`/api/workspace/investigations/${id}/cancel`, { method: 'POST' });
      await loadItems();
    } finally {
      busyJobRef.current = null;
      setBusyJobId(null);
    }
  };

  const toggleSaved = async (id: string, saved: boolean) => {
    if (busyJobRef.current === id) return;
    busyJobRef.current = id;
    setBusyJobId(id);
    try {
      await api(`/api/workspace/investigations/${id}/save`, { method: saved ? 'DELETE' : 'POST' });
      await loadItems();
    } finally {
      busyJobRef.current = null;
      setBusyJobId(null);
    }
  };

  const remove = async (id: string) => {
    if (busyJobRef.current === id) return;
    if (!window.confirm('Delete this investigation, its evidence and any share links?')) return;
    busyJobRef.current = id;
    setBusyJobId(id);
    try {
      await api(`/api/workspace/investigations/${id}`, { method: 'DELETE' });
      if (report?.investigationId === id) {
        setReport(null);
        setInvestigateSubView('input');
      }
      await loadItems();
    } finally {
      busyJobRef.current = null;
      setBusyJobId(null);
    }
  };

  const openReport = async (id: string) => {
    const res = await api<InvestigationResponse & { message?: string }>(
      `/api/workspace/investigations/${id}/report`,
    );
    if (res.status === 200) {
      setReport(res.body);
      setShareLink(null);
      setMode('investigate');
      setInvestigateSubView('report');
    } else setMessage(res.body?.message ?? 'The report is not available.');
  };

  const share = async (id: string) => {
    if (busyJobRef.current === id) return;
    busyJobRef.current = id;
    setBusyJobId(id);
    try {
      const res = await api<{ sharePath?: string; expiresAt?: string; message?: string }>(
        `/api/workspace/investigations/${id}/shares`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lifetimeDays: 7 }),
        },
      );
      if (res.status === 201 && res.body.sharePath) {
        setShareLink(`${window.location.origin}${res.body.sharePath}`);
      } else setMessage(res.body?.message ?? 'The share link could not be created.');
    } finally {
      busyJobRef.current = null;
      setBusyJobId(null);
    }
  };

  const deleteAccount = async () => {
    if (
      !window.confirm('Delete your account and every investigation in it? This cannot be undone.')
    )
      return;
    const res = await api<{ message?: string }>('/api/account', {
      method: 'DELETE',
      headers: { 'X-Confirm-Delete': 'DELETE MY ACCOUNT' },
    });
    setMessage(res.status === 200 ? 'Account deleted.' : (res.body?.message ?? 'Deletion failed.'));
    await loadAccount();
    setItems([]);
  };

  if (!account) {
    return (
      <div className="skeleton-stack" role="status" aria-live="polite">
        <p className={styles.muted}>Loading workspace…</p>
        <div className="skeleton-line" style={{ width: '42%' }} />
        <div className="skeleton-card" />
        <div className="skeleton-card" />
      </div>
    );
  }

  if (!account.workspaceEnabled) {
    return (
      <section className="auth-shell" aria-labelledby="workspace-unavailable-heading">
        <h2 id="workspace-unavailable-heading">Private workspaces unavailable</h2>
        <p className={styles.muted}>
          Private workspaces are not configured on this server. You can still run public claim
          investigations on the home page.
        </p>
        <div className="auth-actions">
          <a href="/#workspace" className="btn btn-primary">
            Open public demo
          </a>
        </div>
      </section>
    );
  }

  if (!account.signedIn) {
    return (
      <section className="auth-shell" aria-labelledby="workspace-signin-heading">
        <h2 id="workspace-signin-heading">Sign in to your private workspace</h2>
        <p className={styles.muted}>
          Keep saved investigations, multi-document comparisons, editorial reviews, and shareable
          dossiers private to your account. Submitted text is sent to the same configured AI and
          search providers as public runs.
        </p>
        <div className="auth-actions">
          {account.providers.map((p) => (
            <button
              key={p}
              type="button"
              className="btn btn-primary"
              onClick={() => void signIn(p)}
            >
              Continue with {p === 'github' ? 'GitHub' : p === 'google' ? 'Google' : p}
            </button>
          ))}
          <a href="/#workspace" className="btn btn-secondary">
            Try public demo
          </a>
        </div>
      </section>
    );
  }

  if (!account.user?.allowed) {
    return (
      <section className="auth-shell" aria-labelledby="workspace-access-heading">
        <h2 id="workspace-access-heading">Workspace access restricted</h2>
        <p className={styles.muted}>This account is not permitted to access private workspace.</p>
        <div className="auth-actions">
          <button type="button" className="btn btn-secondary" onClick={() => void signOut()}>
            Sign out
          </button>
          <a href="/#workspace" className="btn btn-primary">
            Open public demo
          </a>
        </div>
      </section>
    );
  }

  const activeCount = items.filter((i) => ACTIVE.has(i.state)).length;
  const onModeKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const nextIdx =
      e.key === 'ArrowRight' ? (idx + 1) % MODES.length : (idx - 1 + MODES.length) % MODES.length;
    const nextMode = MODES[nextIdx]!.id;
    setMode(nextMode);
    document.getElementById(`workspace-mode-${nextMode}`)?.focus();
  };

  return (
    <div>
      <div className={styles.workspaceHeaderRow}>
        <div className="quota-strip">
          <span className="quota-pill">
            Account: <strong>{account.user.email ?? account.user.name}</strong>
          </span>
          {account.usage && (
            <span className="quota-pill">
              Daily allowance: <strong>{account.usage.attemptsLast24h}</strong> /{' '}
              {account.usage.dailyAttemptLimit}
            </span>
          )}
          {activeCount > 0 && (
            <span className="quota-pill">
              Active jobs: <strong>{activeCount}</strong>
            </span>
          )}
        </div>
        <div className={styles.actionBar}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void signOut()}>
            Sign out
          </button>
          <details>
            <summary className={styles.disclosureSummary}>Account &amp; privacy</summary>
            <div className={styles.card}>
              <p className={styles.muted}>
                Private storage controls who can read a report. Your submitted text is sent to the
                same AI and search providers as public runs.
              </p>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => void deleteAccount()}
              >
                Delete account and all data
              </button>
            </div>
          </details>
        </div>
      </div>

      <div role="tablist" aria-label="Workspace mode" className={styles.tabs}>
        {MODES.map((m, idx) => (
          <button
            key={m.id}
            type="button"
            role="tab"
            id={`workspace-mode-${m.id}`}
            aria-selected={mode === m.id}
            aria-controls={`workspace-panel-${m.id}`}
            className={styles.tab}
            onClick={() => setMode(m.id)}
            onKeyDown={(e) => onModeKeyDown(e, idx)}
          >
            {m.label}
          </button>
        ))}
      </div>

      {message && <p role="status">{message}</p>}
      {shareLink && (
        <p role="status">
          Share link (shown once, expires in 7 days): <code>{shareLink}</code>
        </p>
      )}

      <div
        role="tabpanel"
        id={`workspace-panel-${mode}`}
        aria-labelledby={`workspace-mode-${mode}`}
        className={styles.panel}
      >
        {mode === 'investigate' ? (
          investigateSubView === 'report' && report ? (
            <div>
              <div className={styles.workspaceHeaderRow}>
                <div className={styles.actionBar}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setInvestigateSubView('input')}
                  >
                    ← Back to Investigate
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setReport(null);
                      setInvestigateSubView('input');
                    }}
                  >
                    Start new investigation
                  </button>
                </div>
                <div className={styles.actionBar}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busyJobId === report.investigationId}
                    onClick={() => void share(report.investigationId)}
                  >
                    Share (7 days)
                  </button>
                </div>
              </div>
              <ReportExperience
                response={report}
                onReset={() => {
                  setReport(null);
                  setInvestigateSubView('input');
                }}
                workspaceInvestigationId={report.investigationId}
              />
            </div>
          ) : (
            <div>
              {report && (
                <div className={styles.discoverStrip}>
                  <span>
                    Saved report open in session:{' '}
                    <strong>{report.submittedText.slice(0, 80)}</strong>
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => setInvestigateSubView('report')}
                  >
                    Resume open report →
                  </button>
                </div>
              )}

              <IngestionPanel submit={submit} />

              <section aria-labelledby="investigations-history-heading">
                <h2 id="investigations-history-heading">Processing &amp; recent investigations</h2>
                {items.length === 0 && (
                  <p className="empty-state-box">
                    No investigations yet. Submit text, a URL, a PDF, or a screenshot above to
                    begin.
                  </p>
                )}
                <ul className={styles.list}>
                  {items.map((item) => {
                    const detail = details[item.investigationId];
                    const line = stageLine(detail ?? item);
                    const isBusy = busyJobId === item.investigationId;
                    return (
                      <li key={item.investigationId} className={styles.card}>
                        <strong>
                          {humanizeWorkspaceJob(item.state, item.reportStatus, 'INVESTIGATION')}
                        </strong>
                        {item.cancelRequested && ACTIVE.has(item.state) ? ' (cancelling)' : ''}
                        {item.errorCode
                          ? ` · ${item.errorCode.replace(/_/g, ' ').toLowerCase()}`
                          : ''}{' '}
                        · {item.inputPreview}
                        {line && <div className={styles.muted}>{line}</div>}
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
                              onClick={() => void cancel(item.investigationId)}
                            >
                              Cancel
                            </button>
                          )}
                          {item.reportAvailable && (
                            <>
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                onClick={() => void openReport(item.investigationId)}
                              >
                                Open report
                              </button>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                disabled={isBusy}
                                onClick={() => void share(item.investigationId)}
                              >
                                Share (7 days)
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={isBusy}
                            onClick={() => void toggleSaved(item.investigationId, !!item.saved)}
                          >
                            {item.saved ? 'Unsave' : 'Save'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={isBusy}
                            onClick={() => void remove(item.investigationId)}
                          >
                            Delete
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            </div>
          )
        ) : mode === 'compare' ? (
          <Suspense fallback={<p>Loading Compare…</p>}>
            <CompareWorkspace
              onOpenInvestigation={(id) => void openReport(id)}
              {...(openId ? { initialId: openId } : {})}
            />
          </Suspense>
        ) : mode === 'review' ? (
          <Suspense fallback={<p>Loading Review…</p>}>
            <ReviewWorkspace
              onOpenInvestigation={(id) => void openReport(id)}
              {...(openId ? { initialId: openId } : {})}
            />
          </Suspense>
        ) : (
          <Suspense fallback={<p>Loading library…</p>}>
            <WorkspaceLibrary
              onOpen={(id, module) => {
                if (module === 'INVESTIGATION') {
                  void openReport(id);
                  return;
                }
                setOpenId(id);
                setMode(module === 'COMPARE' ? 'compare' : 'review');
              }}
            />
          </Suspense>
        )}
      </div>
    </div>
  );
}
