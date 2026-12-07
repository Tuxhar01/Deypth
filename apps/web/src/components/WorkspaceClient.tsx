'use client';

import React, { Suspense, useCallback, useEffect, useState } from 'react';
import type { InvestigationResponse } from '../lib/api-types';
import { IngestionPanel, type IngestionSubmitResult } from './IngestionPanel';
import { ReportExperience } from './report/ReportExperience';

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

const STATE_LABEL: Record<string, string> = {
  QUEUED: 'Queued',
  RUNNING: 'Running',
  COMPLETED: 'Completed',
  PARTIAL_FAILURE: 'Partial result',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
  INTERRUPTED: 'Interrupted',
};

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
  const [shareLink, setShareLink] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, JobItem>>({});
  const [mode, setMode] = useState<'investigate' | 'compare' | 'review' | 'library'>('investigate');
  const [openId, setOpenId] = useState<string | undefined>(undefined);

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
      setMessage('Queued. Progress updates below.');
      await loadItems();
      await loadAccount();
      return { ok: true };
    }
    return { ok: false, message: res.body?.message ?? 'The investigation could not be queued.' };
  };

  const cancel = async (id: string) => {
    await api(`/api/workspace/investigations/${id}/cancel`, { method: 'POST' });
    await loadItems();
  };

  const toggleSaved = async (id: string, saved: boolean) => {
    await api(`/api/workspace/investigations/${id}/save`, { method: saved ? 'DELETE' : 'POST' });
    await loadItems();
  };

  const remove = async (id: string) => {
    if (!window.confirm('Delete this investigation, its evidence and any share links?')) return;
    await api(`/api/workspace/investigations/${id}`, { method: 'DELETE' });
    if (report?.investigationId === id) setReport(null);
    await loadItems();
  };

  const openReport = async (id: string) => {
    const res = await api<InvestigationResponse & { message?: string }>(
      `/api/workspace/investigations/${id}/report`,
    );
    if (res.status === 200) {
      setReport(res.body);
      setShareLink(null);
    } else setMessage(res.body?.message ?? 'The report is not available.');
  };

  const share = async (id: string) => {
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

  if (!account) return <p>Loading…</p>;

  if (!account.workspaceEnabled) {
    return (
      <p>
        Private workspaces are not configured on this server. The public demo on the home page is
        still available.
      </p>
    );
  }

  if (!account.signedIn) {
    return (
      <div>
        <p>
          Sign in to run private investigations. Reports are visible only to you unless you share
          them.
        </p>
        {account.providers.map((p) => (
          <button key={p} type="button" className="btn" onClick={() => void signIn(p)}>
            Sign in with {p === 'github' ? 'GitHub' : p === 'google' ? 'Google' : p}
          </button>
        ))}
      </div>
    );
  }

  if (!account.user?.allowed) {
    return (
      <div>
        <p>This account is not allowed to use the workspace.</p>
        <button type="button" className="btn" onClick={() => void signOut()}>
          Sign out
        </button>
      </div>
    );
  }

  return (
    <div>
      <p>
        Signed in as {account.user.email ?? account.user.name}.{' '}
        {account.usage
          ? `${account.usage.attemptsLast24h} of ${account.usage.dailyAttemptLimit} daily attempts used.`
          : ''}{' '}
        <button type="button" className="btn" onClick={() => void signOut()}>
          Sign out
        </button>
      </p>
      <p>
        Private storage controls who can read a report. It does not make AI processing confidential:
        your text is sent to the same AI and search providers as public demo runs.
      </p>

      <div role="tablist" aria-label="Workspace mode">
        <button
          type="button"
          role="tab"
          id="workspace-mode-investigate"
          aria-selected={mode === 'investigate'}
          className="btn"
          onClick={() => setMode('investigate')}
        >
          Investigate a document
        </button>{' '}
        <button
          type="button"
          role="tab"
          id="workspace-mode-compare"
          aria-selected={mode === 'compare'}
          className="btn"
          onClick={() => setMode('compare')}
        >
          Compare documents
        </button>{' '}
        <button
          type="button"
          role="tab"
          id="workspace-mode-review"
          aria-selected={mode === 'review'}
          className="btn"
          onClick={() => setMode('review')}
        >
          Review a draft
        </button>{' '}
        <button
          type="button"
          role="tab"
          id="workspace-mode-library"
          aria-selected={mode === 'library'}
          className="btn"
          onClick={() => setMode('library')}
        >
          Library and dossiers
        </button>
      </div>
      {mode === 'investigate' ? (
        <IngestionPanel submit={submit} />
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
      {message && <p role="status">{message}</p>}

      <h2>Your investigations</h2>
      {items.length === 0 && <p>No investigations yet.</p>}
      <ul>
        {items.map((item) => {
          const detail = details[item.investigationId];
          const line = stageLine(detail ?? item);
          return (
            <li key={item.investigationId}>
              <strong>{STATE_LABEL[item.state] ?? item.state}</strong>
              {item.cancelRequested && ACTIVE.has(item.state) ? ' (cancelling)' : ''}
              {item.errorCode ? ` (${item.errorCode})` : ''} · {item.inputPreview}
              {line && <div>{line}</div>}
              <div>
                {item.saved
                  ? 'Saved: kept until you delete it.'
                  : item.expiresAt
                    ? `Not saved: deleted automatically after ${new Date(item.expiresAt).toLocaleDateString()}.`
                    : ''}
              </div>
              <div>
                {ACTIVE.has(item.state) && !item.cancelRequested && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void cancel(item.investigationId)}
                  >
                    Cancel
                  </button>
                )}
                {item.reportAvailable && (
                  <>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void openReport(item.investigationId)}
                    >
                      Open report
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void share(item.investigationId)}
                    >
                      Share (7 days)
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="btn"
                  onClick={() => void toggleSaved(item.investigationId, !!item.saved)}
                >
                  {item.saved ? 'Unsave' : 'Save'}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void remove(item.investigationId)}
                >
                  Delete
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {shareLink && (
        <p role="status">
          Share link (shown once, expires in 7 days): <code>{shareLink}</code>
        </p>
      )}
      {report && (
        <ReportExperience
          response={report}
          onReset={() => setReport(null)}
          workspaceInvestigationId={report.investigationId}
        />
      )}

      <h2>Account</h2>
      <button type="button" className="btn" onClick={() => void deleteAccount()}>
        Delete account and all data
      </button>
    </div>
  );
}
