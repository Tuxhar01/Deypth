'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  Controls,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { TraceGraph, TraceNodeType } from '@ghostwriter/core';
import { computeAdaptiveTraceLayout } from './trace-layout';

/**
 * React Flow rendering of a Trace graph. Loaded lazily (only when the Trace tab opens) so the
 * library never reaches the landing page bundle. Layout is deterministic: one column per node
 * type, ordered as the evidence path reads (document, claims, passages, snapshots, sources),
 * with analysis nodes to the side.
 */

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

const NODE_ACCENT: Record<TraceNodeType, string> = {
  DOCUMENT: 'var(--border-medium)',
  DOCUMENT_REGION: 'var(--border-medium)',
  COMPUTATION: 'var(--accent-primary)',
  CLAIM: 'var(--accent-primary)',
  LENS_FINDING: 'var(--accent-secondary)',
  CHALLENGE: 'var(--accent-secondary)',
  PASSAGE: 'var(--status-emerald)',
  SNAPSHOT: 'var(--border-highlight)',
  SOURCE: 'var(--border-highlight)',
  ALIGNED_GROUP: 'var(--status-emerald)',
  NARRATIVE_OBSERVATION: 'var(--accent-secondary)',
  LINKED_INVESTIGATION: 'var(--accent-primary)',
};

export default function TraceGraphCanvas({
  graph,
  visibleNodeIds,
  visibleEdgeIds,
  highlighted,
  selectedId,
  onSelectNode,
  onSelectEdge,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rfRef = useRef<ReactFlowInstance | null>(null);
  const [canvasWidth, setCanvasWidth] = useState(640);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setCanvasWidth(Math.round(w));
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const visibleNodes = useMemo(
    () => graph.nodes.filter((n) => visibleNodeIds.has(n.id)),
    [graph.nodes, visibleNodeIds],
  );

  const visibleRawEdges = useMemo(
    () =>
      graph.edges.filter(
        (e) => visibleEdgeIds.has(e.id) && visibleNodeIds.has(e.from) && visibleNodeIds.has(e.to),
      ),
    [graph.edges, visibleEdgeIds, visibleNodeIds],
  );

  const layout = useMemo(
    () => computeAdaptiveTraceLayout(visibleNodes, visibleRawEdges, canvasWidth),
    [visibleNodes, visibleRawEdges, canvasWidth],
  );

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      void rfRef.current?.fitView({ padding: 0.22, maxZoom: 0.96 });
    });
    return () => cancelAnimationFrame(id);
  }, [layout.orientation, canvasWidth, visibleNodes.length]);

  const nodes: Node[] = useMemo(() => {
    const isVert = layout.orientation === 'vertical';
    return visibleNodes.map((n) => {
      const pos = layout.positions.get(n.id) ?? { x: 0, y: 0 };
      const dim = highlighted.size > 0 && !highlighted.has(n.id);
      const typeLabel = n.type.replace(/_/g, ' ');
      return {
        id: n.id,
        position: { x: pos.x, y: pos.y },
        sourcePosition: isVert ? Position.Bottom : Position.Right,
        targetPosition: isVert ? Position.Top : Position.Left,
        data: {
          label: (
            <div style={{ textAlign: 'left', lineHeight: 1.35 }}>
              <div
                style={{
                  fontSize: 9,
                  fontWeight: 700,
                  letterSpacing: '0.06em',
                  color: 'var(--text-muted)',
                  marginBottom: 4,
                }}
              >
                {typeLabel}
              </div>
              <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-primary)' }}>
                {n.label}
              </div>
            </div>
          ),
        },
        ariaLabel: `${typeLabel.toLowerCase()}: ${n.label}`,
        style: {
          width: 224,
          padding: '10px 12px',
          opacity: dim ? 0.3 : 1,
          border:
            n.id === selectedId
              ? '2px solid var(--accent-primary)'
              : `1px solid ${NODE_ACCENT[n.type] ?? 'var(--border-medium)'}`,
          borderLeft: `4px solid ${NODE_ACCENT[n.type] ?? 'var(--border-medium)'}`,
          background: 'var(--bg-surface)',
          color: 'var(--text-primary)',
          borderRadius: 10,
          boxShadow: 'var(--shadow-sm)',
        },
      };
    });
  }, [visibleNodes, layout, highlighted, selectedId]);

  const edges: Edge[] = useMemo(
    () =>
      visibleRawEdges.map((e) => {
        const dim = highlighted.size > 0 && !(highlighted.has(e.from) && highlighted.has(e.to));
        const showLabel = visibleRawEdges.length <= 10 || (highlighted.size > 0 && !dim);
        return {
          id: e.id,
          source: e.from,
          target: e.to,
          ...(showLabel ? { label: e.type.replace(/_/g, ' ').toLowerCase() } : {}),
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
    [visibleRawEdges, highlighted],
  );

  return (
    <div ref={containerRef} style={{ position: 'relative', width: '100%', height: '100%' }}>
      <button
        type="button"
        className="btn btn-secondary btn-sm"
        style={{ position: 'absolute', top: 10, right: 10, zIndex: 5 }}
        onClick={() => void rfRef.current?.fitView({ padding: 0.22, maxZoom: 0.96 })}
      >
        Fit view
      </button>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onInit={(instance) => {
          rfRef.current = instance;
        }}
        fitView
        fitViewOptions={{ padding: 0.22, maxZoom: 0.96, minZoom: 0.35 }}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable
        onNodeClick={(_, n) => onSelectNode(n.id)}
        onEdgeClick={(_, e) => onSelectEdge(e.id)}
        proOptions={{ hideAttribution: false }}
        minZoom={0.25}
        maxZoom={1.8}
      >
        <Background />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
