'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import {
  traceNeighborhood,
  type TraceEdge,
  type TraceEdgeType,
  type TraceGraph,
  type TraceNode,
  type TraceNodeType,
} from '@ghostwriter/core';
import { EPISTEMIC_LABEL } from '../../lib/analysis-format';
import styles from './report.module.css';

const TraceGraphCanvas = React.lazy(() => import('./TraceGraphCanvas'));

const EDGE_GROUPS: Array<{ key: string; label: string; types: TraceEdgeType[] }> = [
  {
    key: 'evidence',
    label: 'Support and contradiction',
    types: ['SUPPORTS', 'CONTRADICTS', 'ALIGNS_WITH', 'CONFLICTS_WITH'],
  },
  {
    key: 'context',
    label: 'Context, qualification and scope',
    types: ['QUALIFIES', 'PROVIDES_CONTEXT', 'DIFFERS_IN_SCOPE', 'UNRESOLVED_RELATION'],
  },
  {
    key: 'lineage',
    label: 'Source lineage',
    types: ['LINKS_TO', 'DECLARES_CANONICAL', 'ATTRIBUTES_TO', 'POSSIBLE_SHARED_ORIGIN'],
  },
  {
    key: 'structure',
    label: 'Provenance structure',
    types: [
      'EXTRACTED_FROM',
      'CONTAINS',
      'CITES',
      'DERIVED_FROM',
      'COMPUTED_FROM',
      'CHALLENGES',
      'MEMBER_OF',
      'OBSERVED_IN',
      'VERIFIES',
    ],
  },
];

const COLLAPSIBLE: Array<{ type: TraceNodeType; label: string }> = [
  { type: 'SNAPSHOT', label: 'Snapshots' },
  { type: 'PASSAGE', label: 'Passages' },
  { type: 'DOCUMENT_REGION', label: 'Document regions' },
  { type: 'COMPUTATION', label: 'Computations' },
];

interface Props {
  graph: TraceGraph;
  /** Entity id (claim, source, finding...) to select when the view opens. */
  focusRefId?: string | null;
  submittedText: string;
}

/**
 * Trace: evidence navigation. Selecting a claim highlights its evidence path; selecting a source
 * shows which claims and findings rely on it; selecting a relationship explains how it was
 * derived and what it does not show. The list view gives the same navigation without the graph.
 */
export function TraceView({ graph, focusRefId, submittedText }: Props) {
  const [mode, setMode] = useState<'graph' | 'list'>('list');
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen]);
  const [groups, setGroups] = useState<Record<string, boolean>>({
    evidence: true,
    context: true,
    lineage: true,
    structure: true,
  });
  const [inferred, setInferred] = useState(true);
  const [hidden, setHidden] = useState<Set<TraceNodeType>>(new Set());
  const [selected, setSelected] = useState<{ kind: 'node' | 'edge'; id: string } | null>(null);

  const nodeById = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph]);
  const edgeById = useMemo(() => new Map(graph.edges.map((e) => [e.id, e])), [graph]);

  useEffect(() => {
    if (!focusRefId) return;
    const n = graph.nodes.find((x) => x.refId === focusRefId);
    if (n) setSelected({ kind: 'node', id: n.id });
  }, [focusRefId, graph]);

  const visibleNodeIds = useMemo(
    () => new Set(graph.nodes.filter((n) => !hidden.has(n.type)).map((n) => n.id)),
    [graph, hidden],
  );
  const visibleEdgeIds = useMemo(() => {
    const allowed = new Set(EDGE_GROUPS.filter((g) => groups[g.key]).flatMap((g) => g.types));
    return new Set(
      graph.edges
        .filter((e) => allowed.has(e.type) && (inferred || e.epistemic !== 'MODEL_INFERRED'))
        .map((e) => e.id),
    );
  }, [graph, groups, inferred]);

  const highlighted = useMemo(() => {
    if (!selected) return new Set<string>();
    if (selected.kind === 'edge') {
      const e = edgeById.get(selected.id);
      return e ? new Set([e.from, e.to]) : new Set<string>();
    }
    return traceNeighborhood(graph, selected.id, 3);
  }, [selected, graph, edgeById]);

  const related = (nodeId: string) =>
    graph.edges.filter((e) => (e.from === nodeId || e.to === nodeId) && visibleEdgeIds.has(e.id));

  const byType = (type: TraceNodeType) =>
    graph.nodes.filter((n) => n.type === type && visibleNodeIds.has(n.id));

  const selectNode = (id: string) => setSelected({ kind: 'node', id });
  const selectEdge = (id: string) => setSelected({ kind: 'edge', id });

  return (
    <div className={fullscreen ? 'trace-fullscreen-shell' : undefined}>
      <div className="trace-legend" aria-label="Trace line legend">
        <span>
          <strong>{graph.nodes.length}</strong> nodes · <strong>{graph.edges.length}</strong>{' '}
          relationships
        </span>
        <span className="trace-legend-item">
          <span className="trace-line-sample" aria-hidden="true" />
          Observed / structural
        </span>
        <span className="trace-legend-item">
          <span className="trace-line-sample trace-line-dashed" aria-hidden="true" />
          Model judgement (checked)
        </span>
        <span className="trace-legend-item">
          <span className="trace-line-sample trace-line-dotted" aria-hidden="true" />
          Shared-origin signal
        </span>
      </div>
      <p className={styles.muted}>
        Solid lines are observed or structural; dashed lines are model judgements that passed
        deterministic checks; dotted lines are shared-origin signals, which never establish
        dependence.
        {graph.coverage.truncated ? ` ${graph.coverage.limitations[0]}` : ''}
      </p>
      <div className={styles.filters} role="group" aria-label="Trace filters">
        {EDGE_GROUPS.map((g) => (
          <label key={g.key} className="trace-filter-chip">
            <input
              type="checkbox"
              checked={groups[g.key] ?? true}
              onChange={(e) => setGroups((prev) => ({ ...prev, [g.key]: e.target.checked }))}
            />
            {g.label}
          </label>
        ))}
        <label className="trace-filter-chip">
          <input
            type="checkbox"
            checked={inferred}
            onChange={(e) => setInferred(e.target.checked)}
          />
          Model-inferred relationships
        </label>
        {COLLAPSIBLE.map((c) => (
          <label key={c.type} className="trace-filter-chip">
            <input
              type="checkbox"
              checked={!hidden.has(c.type)}
              onChange={(e) =>
                setHidden((prev) => {
                  const next = new Set(prev);
                  if (e.target.checked) next.delete(c.type);
                  else next.add(c.type);
                  return next;
                })
              }
            />
            {c.label}
          </label>
        ))}
        <span style={{ display: 'inline-flex', gap: '0.4rem' }}>
          <button
            type="button"
            className={mode === 'list' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
            aria-pressed={mode === 'list'}
            onClick={() => setMode('list')}
          >
            List view
          </button>
          <button
            type="button"
            className={mode === 'graph' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
            aria-pressed={mode === 'graph'}
            onClick={() => setMode('graph')}
          >
            Graph view
          </button>
          {mode === 'graph' && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              aria-pressed={fullscreen}
              onClick={() => setFullscreen((f) => !f)}
            >
              {fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            </button>
          )}
        </span>
      </div>

      <div className={styles.traceLayout}>
        <div>
          {mode === 'graph' ? (
            <div className={styles.canvas}>
              <Suspense fallback={<p className={styles.muted}>Loading the graph…</p>}>
                <TraceGraphCanvas
                  graph={graph}
                  visibleNodeIds={visibleNodeIds}
                  visibleEdgeIds={visibleEdgeIds}
                  highlighted={highlighted}
                  selectedId={selected?.kind === 'node' ? selected.id : null}
                  onSelectNode={selectNode}
                  onSelectEdge={selectEdge}
                />
              </Suspense>
            </div>
          ) : (
            <TraceList
              byType={byType}
              highlighted={highlighted}
              selectedId={selected?.id ?? null}
              onSelect={selectNode}
            />
          )}
        </div>
        <aside className={styles.inspector} aria-label="Evidence inspector" aria-live="polite">
          {!selected && <p className={styles.muted}>Select a claim, source, passage or finding.</p>}
          {selected?.kind === 'node' && nodeById.get(selected.id) && (
            <NodeInspector
              node={nodeById.get(selected.id)!}
              edges={related(selected.id)}
              nodeById={nodeById}
              onSelectEdge={selectEdge}
              onSelectNode={selectNode}
              submittedText={submittedText}
            />
          )}
          {selected?.kind === 'edge' && edgeById.get(selected.id) && (
            <EdgeInspector
              edge={edgeById.get(selected.id)!}
              nodeById={nodeById}
              onSelectNode={selectNode}
            />
          )}
        </aside>
      </div>
    </div>
  );
}

const LIST_SECTIONS: Array<{ type: TraceNodeType; label: string }> = [
  { type: 'DOCUMENT', label: 'Submitted documents' },
  { type: 'DOCUMENT_REGION', label: 'Document regions' },
  { type: 'CLAIM', label: 'Claims' },
  { type: 'ALIGNED_GROUP', label: 'Aligned claim groups' },
  { type: 'NARRATIVE_OBSERVATION', label: 'Narrative observations' },
  { type: 'LINKED_INVESTIGATION', label: 'External verifications' },
  { type: 'LENS_FINDING', label: 'Lens findings and questions' },
  { type: 'CHALLENGE', label: 'Challenges' },
  { type: 'COMPUTATION', label: 'Computations' },
  { type: 'PASSAGE', label: 'Verified passages' },
  { type: 'SOURCE', label: 'Sources' },
  { type: 'SNAPSHOT', label: 'Snapshots' },
];

function TraceList({
  byType,
  highlighted,
  selectedId,
  onSelect,
}: {
  byType: (t: TraceNodeType) => TraceNode[];
  highlighted: Set<string>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <div>
      {LIST_SECTIONS.map((s) => {
        const nodes = byType(s.type);
        if (nodes.length === 0) return null;
        return (
          <section key={s.type} aria-label={s.label}>
            <h4>{s.label}</h4>
            <ul className={styles.list}>
              {nodes.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    className={`${styles.listButton} ${highlighted.has(n.id) ? styles.highlight : ''}`}
                    aria-current={n.id === selectedId ? 'true' : undefined}
                    onClick={() => onSelect(n.id)}
                  >
                    {n.label}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function NodeInspector({
  node,
  edges,
  nodeById,
  onSelectEdge,
  onSelectNode,
  submittedText,
}: {
  node: TraceNode;
  edges: TraceEdge[];
  nodeById: Map<string, TraceNode>;
  onSelectEdge: (id: string) => void;
  onSelectNode: (id: string) => void;
  submittedText: string;
}) {
  const region =
    node.type === 'DOCUMENT_REGION'
      ? node.attributes['offsets']?.split('-').map(Number)
      : undefined;
  return (
    <div>
      <h4>{node.type.replace(/_/g, ' ').toLowerCase()}</h4>
      <p>{node.label}</p>
      <p className={styles.muted}>{EPISTEMIC_LABEL[node.epistemic]}</p>
      <dl>
        {Object.entries(node.attributes).map(([k, v]) => (
          <React.Fragment key={k}>
            <dt className={styles.muted}>{k}</dt>
            <dd>{v}</dd>
          </React.Fragment>
        ))}
      </dl>
      {region && region.length === 2 && Number.isFinite(region[0]) && (
        <p>
          <strong>In the submitted text:</strong> “
          {submittedText.slice(region[0], region[1]) || '(outside the investigated scope)'}”
        </p>
      )}
      <h5>Relationships ({edges.length})</h5>
      <ul className={styles.list}>
        {edges.map((e) => {
          const other = nodeById.get(e.from === node.id ? e.to : e.from);
          return (
            <li key={e.id}>
              <button
                type="button"
                className={styles.listButton}
                onClick={() => onSelectEdge(e.id)}
              >
                {e.from === node.id ? '→' : '←'} {e.type.replace(/_/g, ' ').toLowerCase()} (
                {EPISTEMIC_LABEL[e.epistemic]})
              </button>{' '}
              {other && (
                <button
                  type="button"
                  className={styles.listButton}
                  onClick={() => onSelectNode(other.id)}
                >
                  {other.label.slice(0, 80)}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function EdgeInspector({
  edge,
  nodeById,
  onSelectNode,
}: {
  edge: TraceEdge;
  nodeById: Map<string, TraceNode>;
  onSelectNode: (id: string) => void;
}) {
  const from = nodeById.get(edge.from);
  const to = nodeById.get(edge.to);
  return (
    <div>
      <h4>{edge.type.replace(/_/g, ' ').toLowerCase()}</h4>
      <p>
        {from && (
          <button type="button" className={styles.listButton} onClick={() => onSelectNode(from.id)}>
            {from.label.slice(0, 80)}
          </button>
        )}{' '}
        →{' '}
        {to && (
          <button type="button" className={styles.listButton} onClick={() => onSelectNode(to.id)}>
            {to.label.slice(0, 80)}
          </button>
        )}
      </p>
      <p>
        <span className={styles.pill}>{EPISTEMIC_LABEL[edge.epistemic]}</span>
        <span className={styles.pill}>{edge.verification.replace(/_/g, ' ').toLowerCase()}</span>
      </p>
      <p>
        <strong>How it was derived:</strong> {edge.derivation}
      </p>
      {edge.uncertainty && (
        <p>
          <strong>Limits:</strong> {edge.uncertainty}
        </p>
      )}
    </div>
  );
}
