'use client';

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { InvestigationResponse } from '../lib/api-types';
import { humanizePipelineStage, humanizeWorkspaceJob } from '../lib/status-labels';
import { DeypthLogo } from './DeypthLogo';
import { IngestionPanel, type IngestionSubmitResult } from './IngestionPanel';
import { ReportExperience, type WorkspaceReportAnalysis } from './report/ReportExperience';
import { ThemeToggle } from './ThemeToggle';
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

function ModeIcon({ mode }: { mode: WorkspaceMode }) {
  if (mode === 'investigate') {
    return (
      <svg
        className="ws-nav-icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </svg>
    );
  }
  if (mode === 'compare') {
    return (
      <svg
        className="ws-nav-icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <rect x="3" y="4" width="7" height="16" rx="1.5" />
        <rect x="14" y="4" width="7" height="16" rx="1.5" />
      </svg>
    );
  }
  if (mode === 'review') {
    return (
      <svg
        className="ws-nav-icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <path d="M9 11l3 3L22 4" />
        <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
      </svg>
    );
  }
  return (
    <svg
      className="ws-nav-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
    </svg>
  );
}

function ProviderIcon({ provider }: { provider: string }) {
  if (provider === 'github') {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.89 1.53 2.34 1.09 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.56-1.11-4.56-4.95 0-1.09.39-1.99 1.03-2.69-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.03a9.56 9.56 0 0 1 5 0c1.91-1.3 2.75-1.03 2.75-1.03.55 1.38.2 2.4.1 2.65.64.7 1.03 1.6 1.03 2.69 0 3.85-2.34 4.7-4.57 4.95.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 12 2z" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27 3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10 5.35 0 9.25-3.67 9.25-9.09 0-1.15-.15-1.81-.15-1.81z" />
    </svg>
  );
}

function readModeFromLocation(): WorkspaceMode {
  if (typeof window === 'undefined') return 'investigate';
  const m = new URLSearchParams(window.location.search).get('mode');
  return m === 'compare' || m === 'review' || m === 'library' || m === 'investigate'
    ? m
    : 'investigate';
}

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

function stageLine(job: JobItem): string {
  // Real recorded stages only. No percentages are estimated.
  const done = (job.stages ?? []).filter((s) => s.status === 'COMPLETED').length;
  if (job.state === 'RUNNING') {
    const label = job.currentStage ? humanizePipelineStage(job.currentStage) : 'Working';
    return done > 0 ? `${label} · ${done} completed` : label;
  }
  if (job.state === 'QUEUED') {
    return 'Waiting for worker availability';
  }
  return '';
}

const START_NOTICE = 'Investigation started. Live stage progress appears below.';

function renderMinimalTopBar() {
  return (
    <header className="site-header ws-mobile-bar" style={{ display: 'flex' }}>
      <DeypthLogo />
      <div className="header-actions">
        <a href="/#workspace" className="nav-link">
          Public Demo
        </a>
        <ThemeToggle />
      </div>
    </header>
  );
}

export function WorkspaceClient() {
  const [account, setAccount] = useState<AccountState | null>(null);
  const [items, setItems] = useState<JobItem[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [report, setReport] = useState<InvestigationResponse | null>(null);
  const [reportAnalysis, setReportAnalysis] = useState<WorkspaceReportAnalysis | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [investigateSubView, setInvestigateSubView] = useState<'input' | 'report'>('input');
  const [shareLink, setShareLink] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, JobItem>>({});
  const [mode, setModeState] = useState<WorkspaceMode>(readModeFromLocation);
  const [openId, setOpenId] = useState<string | undefined>(undefined);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const busyJobRef = useRef<string | null>(null);
  const reportCacheRef = useRef<
    Map<
      string,
      { owner: string; report: InvestigationResponse; analysis: WorkspaceReportAnalysis | null }
    >
  >(new Map());
  const loadedInitialRef = useRef(false);
  const itemsRef = useRef<JobItem[]>(items);
  itemsRef.current = items;

  const setMode = useCallback((next: WorkspaceMode) => {
    setModeState(next);
    setMessage(null);
    setShareLink(null);
    setMobileDrawerOpen(false);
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

  const startNewAnalysis = useCallback(() => {
    setReport(null);
    setInvestigateSubView('input');
    setMessage(null);
    setShareLink(null);
    setMode('investigate');
  }, [setMode]);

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
    if (!account?.signedIn || !account.user?.allowed) {
      loadedInitialRef.current = false;
      return;
    }
    if (loadedInitialRef.current) return;
    loadedInitialRef.current = true;
    void loadItems();
  }, [account, loadItems]);

  // Poll while work is active. Each poll also lets the server resume queued work.
  const hasActive = items.some((i) => ACTIVE.has(i.state));
  useEffect(() => {
    if (!hasActive && message === START_NOTICE) {
      setMessage(null);
    }
  }, [hasActive, message]);

  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileDrawerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileDrawerOpen]);

  useEffect(() => {
    if (!hasActive) return;
    const timer = setInterval(async () => {
      await loadItems();
      const running = itemsRef.current.filter((i) => i.state === 'RUNNING');
      if (running.length > 0) {
        const fetched = await Promise.all(
          running.map(async (item) => {
            try {
              const res = await api<JobItem>(
                `/api/workspace/investigations/${item.investigationId}`,
              );
              return res.status === 200 ? ([item.investigationId, res.body] as const) : null;
            } catch {
              return null;
            }
          }),
        );
        const updates: Record<string, JobItem> = {};
        for (const entry of fetched) {
          if (entry) updates[entry[0]] = entry[1];
        }
        if (Object.keys(updates).length > 0) {
          setDetails((d) => ({ ...d, ...updates }));
        }
      }
    }, 4000);
    return () => clearInterval(timer);
  }, [hasActive, loadItems]);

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
    setReportAnalysis(null);
    reportCacheRef.current.clear();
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
      setMessage(START_NOTICE);
      setShareLink(null);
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
      const res = await api(`/api/workspace/investigations/${id}/save`, {
        method: saved ? 'DELETE' : 'POST',
      });
      if (res.status >= 200 && res.status < 300) {
        setItems((prev) =>
          prev.map((item) => (item.investigationId === id ? { ...item, saved: !saved } : item)),
        );
      }
      void loadItems();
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
      const res = await api(`/api/workspace/investigations/${id}`, { method: 'DELETE' });
      if (res.status >= 200 && res.status < 300) {
        setItems((prev) => prev.filter((item) => item.investigationId !== id));
        reportCacheRef.current.delete(id);
      }
      if (report?.investigationId === id) {
        setReport(null);
        setReportAnalysis(null);
        setInvestigateSubView('input');
      }
      void loadItems();
    } finally {
      busyJobRef.current = null;
      setBusyJobId(null);
    }
  };

  const openReport = async (id: string) => {
    const owner = account?.user?.email ?? account?.user?.name ?? '';
    const cached = reportCacheRef.current.get(id);
    if (cached && cached.owner === owner) {
      setReport(cached.report);
      setReportAnalysis(cached.analysis);
      setShareLink(null);
      setMode('investigate');
      setInvestigateSubView('report');
      return;
    }
    if (busyJobRef.current === id) return;
    busyJobRef.current = id;
    setBusyJobId(id);
    setOpeningId(id);
    try {
      const [reportRes, analysisRes] = await Promise.all([
        api<InvestigationResponse & { message?: string }>(
          `/api/workspace/investigations/${id}/report`,
        ),
        api<WorkspaceReportAnalysis>(`/api/workspace/investigations/${id}/analysis`).catch(() => ({
          status: 0,
          body: null as WorkspaceReportAnalysis | null,
        })),
      ]);
      if (reportRes.status === 200) {
        const analysis = analysisRes.status === 200 ? analysisRes.body : null;
        reportCacheRef.current.set(id, { owner, report: reportRes.body, analysis });
        setReport(reportRes.body);
        setReportAnalysis(analysis);
        setShareLink(null);
        setMode('investigate');
        setInvestigateSubView('report');
      } else setMessage(reportRes.body?.message ?? 'The report is not available.');
    } catch {
      setMessage('Could not load the report. Please retry.');
    } finally {
      busyJobRef.current = null;
      setBusyJobId(null);
      setOpeningId(null);
    }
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
      <>
        {renderMinimalTopBar()}
        <main className="ws-main-inner" id="main-content">
          <div className="skeleton-stack" role="status" aria-live="polite">
            <p className={styles.muted}>Loading workspace…</p>
            <div className="skeleton-line" style={{ width: '42%' }} />
            <div className="skeleton-card" />
            <div className="skeleton-card" />
          </div>
        </main>
      </>
    );
  }

  if (!account.workspaceEnabled) {
    return (
      <>
        {renderMinimalTopBar()}
        <main className="ws-main-inner" id="main-content">
          <section className="auth-card-shell" aria-labelledby="workspace-unavailable-heading">
            <h1 id="workspace-unavailable-heading" className="mi-app-title">
              Private workspaces unavailable
            </h1>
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
        </main>
      </>
    );
  }

  if (!account.signedIn) {
    return (
      <>
        {renderMinimalTopBar()}
        <main className="ws-main-inner" id="main-content">
          <div className="auth-split-shell">
            <section className="auth-card-shell" aria-labelledby="workspace-signin-heading">
              <div style={{ marginBottom: '1rem' }}>
                <DeypthLogo variant="full" size="md" showTagline />
              </div>
              <h1 id="workspace-signin-heading" className="mi-app-title">
                Sign in to Deypth
              </h1>
              <p className={styles.muted}>
                Keep saved investigations, multi-document comparisons, editorial reviews, and
                shareable dossiers private to your account. Submitted text is sent to the same
                configured AI and search providers as public runs.
              </p>
              <div className="auth-actions">
                {account.providers.map((p) => (
                  <button
                    key={p}
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void signIn(p)}
                  >
                    <ProviderIcon provider={p} />
                    <span>
                      Continue with {p === 'github' ? 'GitHub' : p === 'google' ? 'Google' : p}
                    </span>
                  </button>
                ))}
                <a href="/#workspace" className="btn btn-secondary">
                  Try public demo
                </a>
              </div>
            </section>
            <aside className="auth-preview-panel" aria-label="Workspace overview">
              <p className="report-question-eyebrow">Private Research Environment</p>
              <h2 className="section-title" style={{ margin: 0 }}>
                Beyond what is said.
              </h2>
              <p className={styles.muted} style={{ margin: 0 }}>
                Organize multi-format evidence (text, URLs, PDFs, screenshots) into inspectable
                dossiers with reproducible calculations and verbatim snapshot citations.
              </p>
              <div className="auth-preview-quote">
                <span className={styles.pill}>Exact Quotation Match</span>
                <p style={{ margin: '0.45rem 0 0' }}>
                  Every cited passage is anchored to UTF-16 snapshot offsets and SHA-256 hashes —
                  distinguishing text containment from factual or contextual completeness.
                </p>
              </div>
            </aside>
          </div>
        </main>
      </>
    );
  }

  if (!account.user?.allowed) {
    return (
      <>
        {renderMinimalTopBar()}
        <main className="ws-main-inner" id="main-content">
          <section className="auth-card-shell" aria-labelledby="workspace-access-heading">
            <h1 id="workspace-access-heading" className="mi-app-title">
              Workspace access restricted
            </h1>
            <p className={styles.muted}>
              This account is not permitted to access private workspace.
            </p>
            <div className="auth-actions">
              <button type="button" className="btn btn-secondary" onClick={() => void signOut()}>
                Sign out
              </button>
              <a href="/#workspace" className="btn btn-primary">
                Open public demo
              </a>
            </div>
          </section>
        </main>
      </>
    );
  }

  const activeCount = items.filter((i) => ACTIVE.has(i.state)).length;
  const recentReports = items.filter((i) => i.reportAvailable).slice(0, 8);

  const renderSidebarBody = (collapsed: boolean) => (
    <>
      <button type="button" className="btn btn-primary ws-new-btn" onClick={startNewAnalysis}>
        {collapsed ? '+' : '+ New analysis'}
      </button>

      <nav aria-label="Workspace navigation" className="ws-sidebar-nav">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            id={!collapsed ? `workspace-mode-${m.id}` : undefined}
            aria-current={mode === m.id ? 'page' : undefined}
            className="ws-nav-item"
            title={m.label}
            onClick={() => setMode(m.id)}
          >
            <ModeIcon mode={m.id} />
            {!collapsed && <span>{m.label}</span>}
          </button>
        ))}
      </nav>

      {!collapsed && (
        <>
          <div className="ws-sidebar-section-label">Recent reports</div>
          <div className="ws-recent-list">
            {recentReports.length === 0 ? (
              <p className={styles.muted} style={{ padding: '0.25rem 0.5rem', margin: 0 }}>
                No saved reports yet
              </p>
            ) : (
              recentReports.map((item) => {
                const isOpen =
                  report?.investigationId === item.investigationId &&
                  mode === 'investigate' &&
                  investigateSubView === 'report';
                const titleText = (item.inputPreview ?? 'Untitled investigation').trim();
                return (
                  <button
                    key={item.investigationId}
                    type="button"
                    className={`ws-recent-item${isOpen ? ' ws-recent-item-active' : ''}`}
                    title={titleText}
                    onClick={() => {
                      setMobileDrawerOpen(false);
                      void openReport(item.investigationId);
                    }}
                  >
                    {titleText}
                  </button>
                );
              })
            )}
          </div>
        </>
      )}

      <div className="ws-sidebar-footer">
        {!collapsed && (
          <>
            <div className="ws-account-row">
              <strong
                style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                {account.user?.email ?? account.user?.name}
              </strong>
            </div>
            {account.usage && (
              <div className="ws-account-row">
                <span>Daily allowance</span>
                <span className="ws-quota-pill">
                  {account.usage.attemptsLast24h} of {account.usage.dailyAttemptLimit} used
                </span>
              </div>
            )}
            {activeCount > 0 && (
              <div className="ws-account-row">
                <span>Active analyses</span>
                <strong className="ws-quota-pill">{activeCount}</strong>
              </div>
            )}
          </>
        )}
        <div
          className={styles.actionBar}
          style={{ justifyContent: collapsed ? 'center' : 'space-between' }}
        >
          <ThemeToggle />
          {!collapsed && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void signOut()}
            >
              Sign out
            </button>
          )}
        </div>
        {!collapsed && (
          <div className={styles.actionBar} style={{ justifyContent: 'space-between' }}>
            <a href="/#workspace" className="nav-link" style={{ padding: 0, fontSize: '0.8rem' }}>
              Public Demo
            </a>
            <details>
              <summary className={styles.disclosureSummary} style={{ fontSize: '0.8rem' }}>
                Account &amp; privacy
              </summary>
              <div className={styles.card} style={{ marginTop: '0.45rem' }}>
                <p className={styles.muted}>
                  Private storage controls who can read a report. Submitted text is sent to the same
                  AI and search providers as public runs.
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
        )}
      </div>
    </>
  );

  return (
    <div className={`ws-shell${sidebarCollapsed ? ' ws-shell-collapsed' : ''}`}>
      <aside className="ws-sidebar" aria-label="Workspace sidebar">
        <div className="ws-sidebar-top">
          <DeypthLogo variant={sidebarCollapsed ? 'symbol' : 'full'} size="sm" />
          <button
            type="button"
            className="ws-collapse-btn"
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!sidebarCollapsed}
            onClick={() => setSidebarCollapsed((c) => !c)}
          >
            {sidebarCollapsed ? '›' : '‹'}
          </button>
        </div>
        {renderSidebarBody(sidebarCollapsed)}
      </aside>

      <div className="ws-main">
        <header className="site-header ws-mobile-bar">
          <div className="header-actions" style={{ gap: '0.45rem', minWidth: 0 }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              aria-label="Open workspace navigation"
              aria-expanded={mobileDrawerOpen}
              onClick={() => setMobileDrawerOpen(true)}
            >
              Menu
            </button>
            <DeypthLogo variant="symbol" size="sm" />
          </div>
          <div className="header-actions" style={{ gap: '0.35rem', flexShrink: 0 }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={startNewAnalysis}>
              + New
            </button>
            <ThemeToggle />
          </div>
        </header>

        {mobileDrawerOpen && (
          <div
            className="ws-drawer-backdrop"
            role="presentation"
            onClick={(e) => {
              if (e.target === e.currentTarget) setMobileDrawerOpen(false);
            }}
          >
            <aside className="ws-drawer" aria-label="Workspace navigation drawer">
              <div className="ws-sidebar-top">
                <DeypthLogo />
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  aria-label="Close navigation drawer"
                  onClick={() => setMobileDrawerOpen(false)}
                >
                  Close
                </button>
              </div>
              {renderSidebarBody(false)}
            </aside>
          </div>
        )}

        <main className="ws-main-inner" id="main-content">
          {shareLink && (
            <div className="status-banner" role="status" style={{ marginBottom: '0.9rem' }}>
              <span>
                Share link (shown once, expires in 7 days): <code>{shareLink}</code>
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShareLink(null)}
              >
                Dismiss
              </button>
            </div>
          )}

          {mode === 'investigate' && investigateSubView === 'input' && message && (
            <div className="status-banner" role="status" style={{ marginBottom: '0.9rem' }}>
              <span>{message}</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setMessage(null)}
              >
                Dismiss
              </button>
            </div>
          )}

          <div>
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
                      setReportAnalysis(null);
                      setInvestigateSubView('input');
                    }}
                    workspaceInvestigationId={report.investigationId}
                    initialAnalysis={reportAnalysis}
                    onAnalysisLoaded={(next) => {
                      setReportAnalysis(next);
                      const owner = account?.user?.email ?? account?.user?.name ?? '';
                      reportCacheRef.current.set(report.investigationId, {
                        owner,
                        report,
                        analysis: next,
                      });
                    }}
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

                  <IngestionPanel
                    submit={submit}
                    {...(account.usage
                      ? {
                          allowance: {
                            used: account.usage.attemptsLast24h,
                            limit: account.usage.dailyAttemptLimit,
                          },
                        }
                      : {})}
                  />

                  <section aria-labelledby="investigations-history-heading">
                    <h2 id="investigations-history-heading">
                      Processing &amp; recent investigations
                    </h2>
                    {openingId && (
                      <div
                        className="status-banner"
                        role="status"
                        style={{ marginBottom: '0.75rem' }}
                      >
                        <span>Opening report…</span>
                      </div>
                    )}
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
                                    disabled={isBusy}
                                    onClick={() => void openReport(item.investigationId)}
                                  >
                                    {openingId === item.investigationId
                                      ? 'Opening…'
                                      : 'Open report'}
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
        </main>
      </div>
    </div>
  );
}
