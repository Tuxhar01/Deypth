'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { humanizeEnumCode, humanizeWorkspaceJob } from '../../lib/status-labels';
import styles from '../report/report.module.css';

/**
 * Phase 11 workspace library: one history of investigations, comparisons and reviews with
 * search, filters and pages; rename, save, reopen, delete, export and print; manual reruns with
 * version differences; and dossiers. Uses only the workspace API.
 */

type Module = 'INVESTIGATION' | 'COMPARE' | 'REVIEW';

interface Item {
  id: string;
  module: Module;
  state: string;
  title: string | null;
  preview: string;
  resultStatus: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  savedAt: string | null;
  expiresAt: string | null;
  versionOf: string | null;
}

interface Dossier {
  id: string;
  name: string;
  itemCount: number;
  updatedAt: string;
}

interface Diff {
  matchedClaims: Array<{
    claimText: string;
    before: string;
    after: string;
    changed: boolean;
    citationsAdded: unknown[];
    citationsRemoved: unknown[];
  }>;
  unmatchedOriginal: string[];
  unmatchedRerun: string[];
  lens: { added: string[]; removed: string[] };
  coverage: {
    before: { evaluatedSources: number; discoveredSources: number; complete: boolean | null };
    after: { evaluatedSources: number; discoveredSources: number; complete: boolean | null };
  };
  notice: string;
}

const MODULE_LABEL: Record<Module, string> = {
  INVESTIGATION: 'Investigation',
  COMPARE: 'Comparison',
  REVIEW: 'Editorial review',
};
const STATE_LABEL: Record<string, string> = {
  QUEUED: 'Queued',
  RUNNING: 'Running',
  COMPLETED: 'Finished',
  PARTIAL_FAILURE: 'Partial result',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
  INTERRUPTED: 'Interrupted',
};
const DELETE_PATH: Record<Module, string> = {
  INVESTIGATION: '/api/workspace/investigations/',
  COMPARE: '/api/workspace/comparisons/',
  REVIEW: '/api/workspace/reviews/',
};
const PAGE = 20;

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
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed as T };
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—');

export function WorkspaceLibrary({ onOpen }: { onOpen: (id: string, module: Module) => void }) {
  const [filters, setFilters] = useState({
    q: '',
    module: '',
    state: '',
    saved: '',
    from: '',
    to: '',
  });
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState<Item[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [dossiers, setDossiers] = useState<Dossier[]>([]);
  const [openDossier, setOpenDossier] = useState<{ dossier: Dossier; items: Item[] } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [confirmRerun, setConfirmRerun] = useState<string | null>(null);
  const [versions, setVersions] = useState<{
    id: string;
    diff: Diff | null;
    note: string | null;
    count: number;
  } | null>(null);
  const [newDossier, setNewDossier] = useState('');

  const load = useCallback(async () => {
    const q = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    for (const [k, v] of Object.entries(filters)) {
      if (!v) continue;
      q.set(
        k,
        k === 'from' || k === 'to'
          ? new Date(`${v}T${k === 'to' ? '23:59:59' : '00:00:00'}`).toISOString()
          : v,
      );
    }
    const res = await api<{ items: Item[]; nextOffset: number | null; message?: string }>(
      `/api/workspace/library?${q.toString()}`,
    );
    if (res.status === 200) {
      setItems(res.body.items);
      setNext(res.body.nextOffset);
      setError(null);
    } else {
      setItems([]);
      setError(res.body?.message ?? 'The workspace history could not be loaded.');
    }
  }, [filters, offset]);

  const loadDossiers = useCallback(async () => {
    const res = await api<{ items: Dossier[] }>('/api/workspace/dossiers');
    if (res.status === 200) setDossiers(res.body.items);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    void loadDossiers();
  }, [loadDossiers]);

  const refresh = async () => {
    await load();
    await loadDossiers();
    if (openDossier) await showDossier(openDossier.dossier.id);
  };

  const act = async (path: string, init: RequestInit, done: string) => {
    const res = await api<{ message?: string }>(path, init);
    setMessage(res.status < 300 ? done : (res.body?.message ?? 'The action failed.'));
    await refresh();
    return res;
  };

  const json = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const showDossier = async (id: string) => {
    const res = await api<{ dossier: Dossier; items: Item[] }>(`/api/workspace/dossiers/${id}`);
    if (res.status === 200) setOpenDossier(res.body);
  };

  const showVersions = async (id: string) => {
    const res = await api<{ versions: unknown[]; diff: Diff | null; note: string | null }>(
      `/api/workspace/investigations/${id}/versions`,
    );
    if (res.status === 200) {
      setVersions({
        id,
        diff: res.body.diff,
        note: res.body.note,
        count: res.body.versions.length,
      });
    }
  };

  const setFilter = (k: keyof typeof filters, v: string) => {
    setOffset(0);
    setFilters((f) => ({ ...f, [k]: v }));
  };

  const row = (item: Item, inDossier?: string) => (
    <li key={item.id} className={styles.card}>
      <p>
        <strong>{item.title ?? item.preview.slice(0, 120) ?? 'Untitled'}</strong>{' '}
        <span className={styles.pill}>{MODULE_LABEL[item.module]}</span>{' '}
        <span className={styles.pill}>
          {humanizeWorkspaceJob(item.state, item.resultStatus, item.module)}
        </span>{' '}
        {item.resultStatus && (
          <span className={styles.pill}>{humanizeEnumCode(item.resultStatus)}</span>
        )}{' '}
        {item.versionOf && <span className={styles.pill}>rerun</span>}
      </p>
      <p className={styles.muted}>
        Created{' '}
        <time dateTime={item.createdAt} title={item.createdAt}>
          {when(item.createdAt)}
        </time>
        {item.finishedAt ? (
          <>
            {' '}
            · finished{' '}
            <time dateTime={item.finishedAt} title={item.finishedAt}>
              {when(item.finishedAt)}
            </time>
          </>
        ) : null}{' '}
        ·{' '}
        {item.savedAt ? (
          <>
            saved{' '}
            <time dateTime={item.savedAt} title={item.savedAt}>
              {when(item.savedAt)}
            </time>
          </>
        ) : (
          <>
            unsaved, expires{' '}
            <time dateTime={item.expiresAt ?? undefined} title={item.expiresAt ?? undefined}>
              {when(item.expiresAt)}
            </time>
          </>
        )}
      </p>
      {renaming?.id === item.id ? (
        <p>
          <label htmlFor={`rename-${item.id}`}>Title </label>
          <input
            id={`rename-${item.id}`}
            value={renaming.title}
            maxLength={200}
            onChange={(e) => setRenaming({ id: item.id, title: e.target.value })}
          />{' '}
          <button
            type="button"
            className="btn"
            onClick={() =>
              void act(
                `/api/workspace/library/${item.id}`,
                json('PATCH', { title: renaming.title || null }),
                'Renamed.',
              ).then(() => setRenaming(null))
            }
          >
            Save title
          </button>{' '}
          <button type="button" className="btn" onClick={() => setRenaming(null)}>
            Cancel
          </button>
        </p>
      ) : null}
      <div className={styles.actionBar}>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => onOpen(item.id, item.module)}
        >
          Open
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() =>
            void act(
              `/api/workspace/investigations/${item.id}/save`,
              { method: item.savedAt ? 'DELETE' : 'POST' },
              item.savedAt
                ? 'Unsaved: it now expires with the unsaved retention period.'
                : 'Saved.',
            )
          }
        >
          {item.savedAt ? 'Unsave' : 'Save'}
        </button>
        <details>
          <summary className={styles.disclosureSummary}>More actions</summary>
          <div className={styles.actionBar} style={{ marginTop: '0.45rem' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setRenaming({ id: item.id, title: item.title ?? '' })}
            >
              Rename
            </button>
            <a
              className="btn btn-secondary btn-sm"
              href={`/api/workspace/library/${item.id}/export?format=md`}
              download
            >
              Export Markdown
            </a>
            <a
              className="btn btn-secondary btn-sm"
              href={`/api/workspace/library/${item.id}/export?format=html`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Print view
            </a>
            {item.module === 'INVESTIGATION' && (
              <>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void showVersions(item.id)}
                >
                  Versions
                </button>
                {item.savedAt && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setConfirmRerun(item.id)}
                  >
                    Rerun…
                  </button>
                )}
              </>
            )}
            {inDossier ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() =>
                  void act(
                    `/api/workspace/dossiers/${inDossier}/items/${item.id}`,
                    { method: 'DELETE' },
                    'Removed from the dossier (the report is kept).',
                  )
                }
              >
                Remove from dossier
              </button>
            ) : (
              item.savedAt &&
              dossiers.length > 0 && (
                <select
                  aria-label="Add to dossier"
                  value=""
                  onChange={(e) =>
                    e.target.value &&
                    void act(
                      `/api/workspace/dossiers/${e.target.value}/items`,
                      json('POST', { investigationId: item.id }),
                      'Added to the dossier.',
                    )
                  }
                >
                  <option value="">Add to dossier…</option>
                  {dossiers.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              )
            )}
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={() => {
                if (window.confirm('Delete this report permanently? Dossiers keep no copy.')) {
                  void act(
                    `${DELETE_PATH[item.module]}${item.id}`,
                    { method: 'DELETE' },
                    'Deleted.',
                  );
                }
              }}
            >
              Delete
            </button>
          </div>
        </details>
      </div>
      {confirmRerun === item.id && (
        <p role="alert">
          A rerun investigates the original confirmed input again as a new linked version. It uses
          one daily attempt and the usual model and search reservation. The original report is kept
          unchanged.{' '}
          <button
            type="button"
            className="btn"
            onClick={() => {
              setConfirmRerun(null);
              void act(
                `/api/workspace/investigations/${item.id}/rerun`,
                { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() } },
                'Rerun queued as a new version.',
              );
            }}
          >
            Start rerun
          </button>{' '}
          <button type="button" className="btn" onClick={() => setConfirmRerun(null)}>
            Cancel
          </button>
        </p>
      )}
      {versions?.id === item.id && (
        <div className={styles.card} aria-label="Version differences">
          <p>{versions.count} rerun(s).</p>
          {versions.note && <p className={styles.muted}>{versions.note}</p>}
          {versions.diff ? (
            <>
              <p className={styles.muted}>{versions.diff.notice}</p>
              <ul>
                {versions.diff.matchedClaims.map((c) => (
                  <li key={c.claimText}>
                    {c.claimText}: {c.before.toLowerCase().replace(/_/g, ' ')} →{' '}
                    {c.after.toLowerCase().replace(/_/g, ' ')}
                    {c.changed ? ' (changed)' : ' (unchanged)'} · citations +
                    {c.citationsAdded.length} / −{c.citationsRemoved.length}
                  </li>
                ))}
              </ul>
              <p className={styles.muted}>
                Not matched (left unresolved): {versions.diff.unmatchedOriginal.length} in the
                original, {versions.diff.unmatchedRerun.length} in the rerun. Lens findings +
                {versions.diff.lens.added.length} / −{versions.diff.lens.removed.length}. Sources
                evaluated {versions.diff.coverage.before.evaluatedSources} →{' '}
                {versions.diff.coverage.after.evaluatedSources}.
              </p>
            </>
          ) : (
            !versions.note && <p className={styles.muted}>No finished rerun to compare yet.</p>
          )}
        </div>
      )}
    </li>
  );

  return (
    <section aria-labelledby="library-heading">
      <h2 id="library-heading">Workspace library</h2>
      <form
        className={styles.slots}
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
      >
        <label>
          Search{' '}
          <input
            value={filters.q}
            maxLength={200}
            onChange={(e) => setFilter('q', e.target.value)}
          />
        </label>
        <label>
          Module{' '}
          <select value={filters.module} onChange={(e) => setFilter('module', e.target.value)}>
            <option value="">All</option>
            <option value="INVESTIGATION">Investigations</option>
            <option value="COMPARE">Comparisons</option>
            <option value="REVIEW">Reviews</option>
          </select>
        </label>
        <label>
          Status{' '}
          <select value={filters.state} onChange={(e) => setFilter('state', e.target.value)}>
            <option value="">All</option>
            {Object.entries(STATE_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
      </form>
      <details className="library-advanced-filters">
        <summary className={styles.disclosureSummary}>More filters (saved &amp; dates)</summary>
        <div className="library-advanced-grid">
          <label>
            Saved{' '}
            <select value={filters.saved} onChange={(e) => setFilter('saved', e.target.value)}>
              <option value="">All</option>
              <option value="true">Saved</option>
              <option value="false">Unsaved</option>
            </select>
          </label>
          <label>
            From{' '}
            <input
              type="date"
              value={filters.from}
              onChange={(e) => setFilter('from', e.target.value)}
            />
          </label>
          <label>
            To{' '}
            <input
              type="date"
              value={filters.to}
              onChange={(e) => setFilter('to', e.target.value)}
            />
          </label>
        </div>
      </details>
      <p className={styles.muted}>
        Search covers titles and investigation text; for comparisons and reviews it covers titles
        and labels only.
      </p>
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      {items === null && (
        <div className="skeleton-stack" role="status" aria-live="polite">
          <p className={styles.muted}>Loading library…</p>
          <div className="skeleton-card" />
        </div>
      )}
      {items && items.length === 0 && !error && (
        <p className="empty-state-box">Nothing matches these filters.</p>
      )}
      <ul className={styles.list}>{items?.map((i) => row(i))}</ul>
      <div className={styles.actionBar}>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={offset === 0}
          onClick={() => setOffset(Math.max(0, offset - PAGE))}
        >
          Previous page
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={next === null}
          onClick={() => next !== null && setOffset(next)}
        >
          Next page
        </button>
      </div>

      <h3 className="section-title">Dossiers</h3>
      <p className={styles.muted}>
        A dossier groups saved reports. Deleting a dossier never deletes its reports; unsaving a
        report lets it expire, and it then leaves every dossier.
      </p>
      <form
        className={styles.actionBar}
        onSubmit={(e) => {
          e.preventDefault();
          if (newDossier.trim()) {
            void act(
              '/api/workspace/dossiers',
              json('POST', { name: newDossier.trim() }),
              'Dossier created.',
            ).then(() => setNewDossier(''));
          }
        }}
      >
        <label htmlFor="new-dossier">New dossier</label>
        <input
          id="new-dossier"
          value={newDossier}
          maxLength={120}
          onChange={(e) => setNewDossier(e.target.value)}
        />
        <button type="submit" className="btn btn-primary btn-sm">
          Create
        </button>
      </form>
      {dossiers.length === 0 && <p className="empty-state-box">No dossiers yet.</p>}
      <ul className={styles.list}>
        {dossiers.map((d) => (
          <li key={d.id} className={styles.card}>
            <strong>{d.name}</strong> · {d.itemCount} report(s)
            <div className={styles.actionBar}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void showDossier(d.id)}
              >
                Open
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  const name = window.prompt('Dossier name', d.name);
                  if (name && name.trim())
                    void act(
                      `/api/workspace/dossiers/${d.id}`,
                      json('PATCH', { name: name.trim() }),
                      'Renamed.',
                    );
                }}
              >
                Rename
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => {
                  if (window.confirm('Delete this dossier? Its reports are kept.')) {
                    if (openDossier?.dossier.id === d.id) setOpenDossier(null);
                    void act(
                      `/api/workspace/dossiers/${d.id}`,
                      { method: 'DELETE' },
                      'Dossier deleted; its reports were kept.',
                    );
                  }
                }}
              >
                Delete dossier
              </button>
            </div>
          </li>
        ))}
      </ul>
      {openDossier && (
        <div aria-label={`Dossier ${openDossier.dossier.name}`}>
          <h4>{openDossier.dossier.name}</h4>
          {openDossier.items.length === 0 && <p>This dossier is empty.</p>}
          <ul className={styles.list}>
            {openDossier.items.map((i) => row(i, openDossier.dossier.id))}
          </ul>
        </div>
      )}
    </section>
  );
}

export default WorkspaceLibrary;
