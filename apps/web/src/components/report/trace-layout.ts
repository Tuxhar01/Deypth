import type { TraceEdge, TraceNode, TraceNodeType } from '@ghostwriter/core';

export const TRACE_COLUMN: Record<TraceNodeType, number> = {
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

export interface PositionedTraceNode {
  id: string;
  x: number;
  y: number;
  layer: number;
}

export interface TraceLayoutResult {
  orientation: 'vertical' | 'horizontal';
  positions: Map<string, PositionedTraceNode>;
}

/**
 * Pure adaptive layout for Trace graphs.
 * Compresses unused semantic layers, handles cycles/branches safely via visited BFS,
 * and switches between vertical (narrow inline pane / mobile) and horizontal (wide / fullscreen)
 * orientations so small graphs remain legible without squishing into a horizontal strip.
 */
export function computeAdaptiveTraceLayout(
  nodes: TraceNode[],
  edges: TraceEdge[],
  canvasWidth: number,
): TraceLayoutResult {
  const nodeIds = new Set(nodes.map((n) => n.id));
  const outEdges = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const n of nodes) {
    outEdges.set(n.id, []);
    inDegree.set(n.id, 0);
  }
  for (const e of edges) {
    if (!nodeIds.has(e.from) || !nodeIds.has(e.to) || e.from === e.to) continue;
    outEdges.get(e.from)!.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }

  // Assign base semantic layer, then gently nudge downstream children when cycles permit.
  const rawLayer = new Map<string, number>();
  for (const n of nodes) {
    rawLayer.set(n.id, TRACE_COLUMN[n.type] ?? 0);
  }

  const queue: string[] = [];
  const visited = new Set<string>();
  for (const n of nodes) {
    if ((inDegree.get(n.id) ?? 0) === 0) {
      queue.push(n.id);
      visited.add(n.id);
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curLayer = rawLayer.get(cur) ?? 0;
    for (const next of outEdges.get(cur) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        const minNext = Math.max(rawLayer.get(next) ?? 0, curLayer + 1);
        rawLayer.set(next, Math.min(minNext, 6));
        queue.push(next);
      }
    }
  }

  // Compress populated layers so no empty gaps create artificial distance.
  const uniqueLayers = [...new Set(rawLayer.values())].sort((a, b) => a - b);
  const layerIndex = new Map<number, number>(uniqueLayers.map((val, idx) => [val, idx]));

  const buckets = new Map<number, TraceNode[]>();
  for (const n of nodes) {
    const l = layerIndex.get(rawLayer.get(n.id) ?? 0) ?? 0;
    const list = buckets.get(l) ?? [];
    list.push(n);
    buckets.set(l, list);
  }

  const layerCount = uniqueLayers.length;
  const orientation: 'vertical' | 'horizontal' =
    canvasWidth < 880 || (layerCount >= 4 && canvasWidth < 1020) ? 'vertical' : 'horizontal';

  const positions = new Map<string, PositionedTraceNode>();
  const X_STEP_H = 265;
  const Y_STEP_H = 128;
  const X_STEP_V = 250;
  const Y_STEP_V = 132;
  const MAX_PER_BUCKET = 3;

  // Wrap multi-node layers into compact sub-rows/columns so large graphs stay readable.
  let cursor = 0;
  for (const layer of [...buckets.keys()].sort((a, b) => a - b)) {
    const list = buckets.get(layer) ?? [];
    const subRows = Math.max(1, Math.ceil(list.length / MAX_PER_BUCKET));
    list.forEach((n, idx) => {
      const band = Math.floor(idx / MAX_PER_BUCKET);
      const inBandCount = Math.min(MAX_PER_BUCKET, list.length - band * MAX_PER_BUCKET);
      const posInBand = idx % MAX_PER_BUCKET;
      const centered = posInBand - (inBandCount - 1) / 2;
      if (orientation === 'vertical') {
        positions.set(n.id, {
          id: n.id,
          x: Math.round(centered * X_STEP_V),
          y: (cursor + band) * Y_STEP_V,
          layer,
        });
      } else {
        positions.set(n.id, {
          id: n.id,
          x: (cursor + band) * X_STEP_H,
          y: Math.round(centered * Y_STEP_H),
          layer,
        });
      }
    });
    cursor += subRows;
  }

  return { orientation, positions };
}
