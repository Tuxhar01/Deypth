'use client';

import React, { useMemo } from 'react';
import { Background, Controls, MarkerType, ReactFlow, type Edge, type Node } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { TraceGraph, TraceNodeType } from '@ghostwriter/core';

/**
 * React Flow rendering of a Trace graph. Loaded lazily (only when the Trace tab opens) so the
 * library never reaches the landing page bundle. Layout is deterministic: one column per node
 * type, ordered as the evidence path reads (document, claims, passages, snapshots, sources),
 * with analysis nodes to the side.
 */

const COLUMN: Record<TraceNodeType, number> = {
  DOCUMENT: 0,
  DOCUMENT_REGION: 0,
  COMPUTATION: 0,
  CLAIM: 1,
  LENS_FINDING: 1,
  CHALLENGE: 1,
  PASSAGE: 2,
  SNAPSHOT: 3,
  SOURCE: 4,
  ALIGNED_GROUP: 2,
  NARRATIVE_OBSERVATION: 2,
  LINKED_INVESTIGATION: 3,
};

const EDGE_COLOR: Record<string, string> = {
  SUPPORTS: 'var(--status-emerald)',
  CONTRADICTS: 'var(--status-coral)',
  ALIGNS_WITH: 'var(--status-emerald)',
  CONFLICTS_WITH: 'var(--status-coral)',
  DIFFERS_IN_SCOPE: 'var(--status-amber)',
  UNRESOLVED_RELATION: 'var(--text-muted)',
  QUALIFIES: 'var(--status-amber)',
  PROVIDES_CONTEXT: 'var(--status-amber)',
  POSSIBLE_SHARED_ORIGIN: 'var(--accent-secondary)',
  CHALLENGES: 'var(--accent-primary)',
};

interface Props {
  graph: TraceGraph;
  visibleNodeIds: Set<string>;
  visibleEdgeIds: Set<string>;
  highlighted: Set<string>;
  selectedId: string | null;
  onSelectNode: (id: string) => void;
  onSelectEdge: (id: string) => void;
}

export default function TraceGraphCanvas({
  graph,
  visibleNodeIds,
  visibleEdgeIds,
  highlighted,
  selectedId,
  onSelectNode,
  onSelectEdge,
}: Props) {
  const nodes: Node[] = useMemo(() => {
    const rows = new Map<number, number>();
    return graph.nodes
      .filter((n) => visibleNodeIds.has(n.id))
      .map((n) => {
        const col = COLUMN[n.type];
        const row = rows.get(col) ?? 0;
        rows.set(col, row + 1);
        const dim = highlighted.size > 0 && !highlighted.has(n.id);
        return {
          id: n.id,
          position: { x: col * 260, y: row * 90 },
          data: { label: `${n.type.replace(/_/g, ' ').toLowerCase()}: ${n.label}` },
          ariaLabel: `${n.type.replace(/_/g, ' ').toLowerCase()}: ${n.label}`,
          style: {
            width: 220,
            fontSize: 11,
            opacity: dim ? 0.3 : 1,
            border:
              n.id === selectedId
                ? '2px solid var(--accent-primary)'
                : '1px solid var(--border-medium)',
            background: 'var(--bg-surface)',
            color: 'var(--text-primary)',
            borderRadius: 8,
          },
        };
      });
  }, [graph, visibleNodeIds, highlighted, selectedId]);

  const edges: Edge[] = useMemo(
    () =>
      graph.edges
        .filter(
          (e) => visibleEdgeIds.has(e.id) && visibleNodeIds.has(e.from) && visibleNodeIds.has(e.to),
        )
        .map((e) => {
          const dim = highlighted.size > 0 && !(highlighted.has(e.from) && highlighted.has(e.to));
          return {
            id: e.id,
            source: e.from,
            target: e.to,
            label: e.type.replace(/_/g, ' ').toLowerCase(),
            markerEnd: { type: MarkerType.ArrowClosed },
            style: {
              stroke: EDGE_COLOR[e.type] ?? 'var(--text-muted)',
              strokeDasharray:
                e.verification === 'SIGNAL_ONLY'
                  ? '2 4'
                  : e.epistemic === 'MODEL_INFERRED'
                    ? '6 4'
                    : undefined,
              opacity: dim ? 0.15 : 1,
            },
            labelStyle: { fontSize: 9, fill: 'var(--text-secondary)' },
          };
        }),
    [graph, visibleEdgeIds, visibleNodeIds, highlighted],
  );

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      fitView
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable
      onNodeClick={(_, n) => onSelectNode(n.id)}
      onEdgeClick={(_, e) => onSelectEdge(e.id)}
      proOptions={{ hideAttribution: false }}
      minZoom={0.1}
    >
      <Background />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}
