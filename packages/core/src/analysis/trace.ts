import {
  ANALYSIS_VERSIONS,
  TRACE_LIMITS,
  TraceGraphSchema,
  type ChallengeResult,
  type EpistemicClass,
  type LensAnalysis,
  type SourceLineageAnalysis,
  type TraceEdge,
  type TraceEdgeType,
  type TraceGraph,
  type TraceNode,
  type TraceNodeType,
} from './contracts';
import { stableHash } from './stable-id';

/**
 * Trace: a deterministic evidence and provenance graph built from a report (and its Challenge
 * results). Pure and dependency-free, so the server and the browser build the same graph.
 *
 * Every node references an existing entity (claim, source, citation, span, finding, challenge)
 * or a typed derived record (a document region, a snapshot by hash, a computation). Nothing is
 * invented: no primary source, publisher or relationship exists in the graph unless the report
 * records it. Edges carry an epistemic class: OBSERVED (seen in a snapshot or the submitted text),
 * DOCUMENT_ASSERTED, SOURCE_ATTRIBUTED (a page declares it), COMPUTED, MODEL_INFERRED
 * (a model's judgement that passed deterministic gates) or UNRESOLVED.
 *
 * A link shows that a link exists, not that its target corroborates anything. A canonical
 * declaration is a declared relationship, not verified ownership. Shared-origin signals are
 * possible dependency, never established dependency, and never independence.
 */

export interface TraceReportInput {
  investigationId: string;
  submittedText: string;
  inputDocument?: {
    documentId: string;
    kind: string;
    title?: string;
    filename?: string;
    finalUrl?: string;
  };
  claims: Array<{
    id: string;
    claimText: string;
    factualStatus: string;
    inputRegions?: Array<{
      blockId: string;
      page?: number;
      documentStart: number;
      documentEnd: number;
      method: string;
      lowConfidenceOcr: boolean;
    }>;
  }>;
  sources: Array<{
    id: string;
    url: string;
    title: string;
    trustTier: string;
    snapshotHashSha256: string;
    retrievedAt: string;
  }>;
  citations: Array<{
    id: string;
    claimId: string;
    sourceId: string;
    quotation: string;
    offsets: { startOffset: number; endOffset: number };
    spanHashSha256: string;
    verificationStatus: string;
    evidenceSpanId?: string;
    stance?: string;
    verdictRole?: string;
    evidenceClass?: string;
    isContextualSource?: boolean;
  }>;
  statementFraming?: {
    framingClassification: string;
    verifiedSpans: Array<{
      sourceId: string;
      spanId: string;
      exactText: string;
      startOffset: number;
      endOffset: number;
      isVerified: boolean;
    }>;
  };
  lens?: LensAnalysis;
  sourceLineage?: SourceLineageAnalysis;
}

export interface TraceIntegrityIssue {
  code: 'SCHEMA' | 'DUPLICATE_NODE' | 'DUPLICATE_EDGE' | 'DANGLING_EDGE' | 'SELF_EDGE';
  detail: string;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const NODE_PREFIX: Record<TraceNodeType, string> = {
  DOCUMENT: 'document',
  DOCUMENT_REGION: 'document_region',
  CLAIM: 'claim',
  SOURCE: 'source',
  SNAPSHOT: 'snapshot',
  PASSAGE: 'passage',
  LENS_FINDING: 'lens_finding',
  CHALLENGE: 'challenge',
  COMPUTATION: 'computation',
  ALIGNED_GROUP: 'aligned_group',
  NARRATIVE_OBSERVATION: 'narrative_observation',
  LINKED_INVESTIGATION: 'linked_investigation',
};

export function traceNodeId(type: TraceNodeType, refId: string): string {
  return `n-${NODE_PREFIX[type]}-${stableHash([type, refId], 16)}`;
}

function normalizeUrlForMatch(url: string): string {
  try {
    const u = new URL(url);
    let path = u.pathname;
    if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
    return `${u.hostname.toLowerCase()}${path}${u.search}`;
  } catch {
    return url.trim();
  }
}

/** Bounded node and edge accumulator shared by the report and Compare graph builders. */
export class GraphBuilder {
  readonly nodes = new Map<string, TraceNode>();
  readonly edges = new Map<string, TraceEdge>();
  omittedNodes = 0;
  omittedEdges = 0;

  node(
    type: TraceNodeType,
    refId: string,
    label: string,
    epistemic: EpistemicClass,
    attributes: Record<string, string> = {},
  ): string | null {
    const id = traceNodeId(type, refId);
    if (this.nodes.has(id)) return id;
    if (this.nodes.size >= TRACE_LIMITS.maxNodes) {
      this.omittedNodes++;
      return null;
    }
    const attrs: Record<string, string> = {};
    for (const [k, v] of Object.entries(attributes)) attrs[k.slice(0, 40)] = clip(String(v), 2000);
    this.nodes.set(id, {
      id,
      type,
      refId: refId.slice(0, 100),
      label: clip(label, 300),
      epistemic,
      attributes: attrs,
    });
    return id;
  }

  edge(
    type: TraceEdgeType,
    from: string | null,
    to: string | null,
    fields: Omit<TraceEdge, 'id' | 'type' | 'from' | 'to'>,
  ): void {
    if (!from || !to || from === to) {
      if (from !== to) this.omittedEdges++;
      return;
    }
    const id = `e-${stableHash([type, from, to], 16)}`;
    if (this.edges.has(id)) return;
    if (this.edges.size >= TRACE_LIMITS.maxEdges) {
      this.omittedEdges++;
      return;
    }
    this.edges.set(id, {
      id,
      type,
      from,
      to,
      epistemic: fields.epistemic,
      derivation: clip(fields.derivation, 300),
      evidenceRefs: fields.evidenceRefs.slice(0, 20).map((r) => r.slice(0, 100)),
      ...(fields.uncertainty ? { uncertainty: clip(fields.uncertainty, 400) } : {}),
      verification: fields.verification,
    });
  }
}

export function buildTraceGraph(
  report: TraceReportInput,
  challenges: ChallengeResult[] = [],
): TraceGraph {
  const g = new GraphBuilder();
  const limitations: string[] = [
    'Edges labelled MODEL_INFERRED are model judgements that passed deterministic gates; quotation containment does not establish support.',
    'Shared-origin signals indicate possible dependency only; they never establish dependence or independence.',
  ];

  // Document.
  const docRef = report.inputDocument?.documentId ?? `statement:${report.investigationId}`;
  const docId = g.node(
    'DOCUMENT',
    docRef,
    report.inputDocument?.title ?? report.inputDocument?.filename ?? 'Submitted statement',
    'DOCUMENT_ASSERTED',
    {
      kind: report.inputDocument?.kind ?? 'TEXT',
      ...(report.inputDocument?.finalUrl ? { url: report.inputDocument.finalUrl } : {}),
      excerpt: clip(report.submittedText, 500),
    },
  );

  // Claims and the regions they were read from.
  const claimNode = new Map<string, string | null>();
  for (const claim of report.claims) {
    const id = g.node('CLAIM', claim.id, claim.claimText, 'DOCUMENT_ASSERTED', {
      factualStatus: claim.factualStatus,
      text: claim.claimText,
    });
    claimNode.set(claim.id, id);
    const regions = claim.inputRegions ?? [];
    if (regions.length > 0) {
      for (const r of regions.slice(0, 10)) {
        const ref = `${r.blockId}:${r.documentStart}-${r.documentEnd}`;
        const blockNum = /^b(\d+)$/i.exec(r.blockId);
        const sectionLabel = blockNum ? `Section ${Number(blockNum[1]) + 1}` : r.blockId;
        const regionId = g.node(
          'DOCUMENT_REGION',
          ref,
          r.page
            ? `Page ${r.page}, ${sectionLabel} (chars ${r.documentStart}–${r.documentEnd})`
            : `${sectionLabel} (chars ${r.documentStart}–${r.documentEnd})`,
          'OBSERVED',
          {
            blockId: r.blockId,
            ...(r.page ? { page: String(r.page) } : {}),
            offsets: `${r.documentStart}-${r.documentEnd}`,
            method: r.method,
            lowConfidenceOcr: String(r.lowConfidenceOcr),
          },
        );
        g.edge('CONTAINS', docId, regionId, {
          epistemic: 'OBSERVED',
          derivation: 'Region of the submitted document at the recorded offsets.',
          evidenceRefs: [ref],
          verification: 'STRUCTURAL',
        });
        g.edge('EXTRACTED_FROM', id, regionId, {
          epistemic: 'OBSERVED',
          derivation: 'The claim wording was located verbatim in this region.',
          evidenceRefs: [claim.id, ref],
          ...(r.lowConfidenceOcr
            ? { uncertainty: 'The region contains words recognized with low OCR confidence.' }
            : {}),
          verification: 'VERIFIED_CONTAINMENT',
        });
      }
    } else {
      const verbatim = report.submittedText.includes(claim.claimText);
      g.edge('EXTRACTED_FROM', id, docId, {
        epistemic: verbatim ? 'OBSERVED' : 'MODEL_INFERRED',
        derivation: verbatim
          ? 'The claim wording appears verbatim in the submitted text.'
          : 'The claim was extracted by the claim-extraction model; its wording is not verbatim in the text.',
        evidenceRefs: [claim.id],
        verification: verbatim ? 'VERIFIED_CONTAINMENT' : 'STRUCTURAL',
      });
    }
  }

  // Sources and snapshots.
  const sourceNode = new Map<string, string | null>();
  const snapshotNode = new Map<string, string | null>();
  const addSource = (s: TraceReportInput['sources'][number], origin: string) => {
    if (sourceNode.has(s.id)) return sourceNode.get(s.id) ?? null;
    const id = g.node('SOURCE', s.id, s.title || s.url, 'OBSERVED', {
      url: s.url,
      trustTier: s.trustTier,
      retrievedAt: s.retrievedAt,
      origin,
    });
    sourceNode.set(s.id, id);
    if (s.snapshotHashSha256) {
      const snapId = g.node(
        'SNAPSHOT',
        `${s.id}:${s.snapshotHashSha256}`,
        `Snapshot ${s.snapshotHashSha256.slice(0, 12)}`,
        'OBSERVED',
        {
          sha256: s.snapshotHashSha256,
          retrievedAt: s.retrievedAt,
        },
      );
      snapshotNode.set(s.id, snapId);
      g.edge('DERIVED_FROM', snapId, id, {
        epistemic: 'OBSERVED',
        derivation: 'Preserved text of the page as retrieved; identified by its SHA-256.',
        evidenceRefs: [s.snapshotHashSha256],
        uncertainty: 'Snapshot integrity is not proof that the page is truthful.',
        verification: 'STRUCTURAL',
      });
    }
    return id;
  };
  for (const s of report.sources) addSource(s, 'INVESTIGATION');

  // Passages (verified citations and verified framing spans), keyed by span id when known.
  const passageNode = new Map<string, string | null>();
  const addPassage = (p: {
    key: string;
    sourceId: string;
    quotation: string;
    startOffset: number;
    endOffset: number;
    spanHash?: string;
    verificationStatus?: string;
  }): string | null => {
    if (passageNode.has(p.key)) return passageNode.get(p.key) ?? null;
    const id = g.node('PASSAGE', p.key, p.quotation, 'OBSERVED', {
      quotation: p.quotation,
      offsets: `${p.startOffset}-${p.endOffset}`,
      ...(p.spanHash ? { spanSha256: p.spanHash } : {}),
      ...(p.verificationStatus ? { verification: p.verificationStatus } : {}),
      sourceId: p.sourceId,
    });
    passageNode.set(p.key, id);
    g.edge('CONTAINS', snapshotNode.get(p.sourceId) ?? sourceNode.get(p.sourceId) ?? null, id, {
      epistemic: 'OBSERVED',
      derivation: `Found verbatim at UTF-16 offsets ${p.startOffset}-${p.endOffset} of the preserved snapshot.`,
      evidenceRefs: [p.key],
      uncertainty: 'Containment is not semantic support.',
      verification: 'VERIFIED_CONTAINMENT',
    });
    return id;
  };

  for (const c of report.citations) {
    const key = c.evidenceSpanId ?? c.id;
    const pid = addPassage({
      key,
      sourceId: c.sourceId,
      quotation: c.quotation,
      startOffset: c.offsets.startOffset,
      endOffset: c.offsets.endOffset,
      spanHash: c.spanHashSha256,
      verificationStatus: c.verificationStatus,
    });
    const target = claimNode.get(c.claimId) ?? null;
    if (c.stance === 'SUPPORTS' || c.stance === 'CONTRADICTS') {
      g.edge(c.stance, pid, target, {
        epistemic: 'MODEL_INFERRED',
        derivation: `Comparison stance ${c.stance}${c.verdictRole ? `; role under the source policy: ${c.verdictRole}` : ''}${c.evidenceClass ? `; source class ${c.evidenceClass}` : ''}.`,
        evidenceRefs: [c.id],
        uncertainty:
          'The stance is a model judgement gated by deterministic checks. The verdict comes from the evidence policy, not from this edge.',
        verification: c.verdictRole ? 'POLICY_ASSIGNED' : 'VERIFIED_CONTAINMENT',
      });
    } else if (c.isContextualSource) {
      g.edge('PROVIDES_CONTEXT', pid, target, {
        epistemic: 'MODEL_INFERRED',
        derivation: 'Contextual passage cited for this claim.',
        evidenceRefs: [c.id],
        verification: 'VERIFIED_CONTAINMENT',
      });
    } else {
      // The report records the citation but not its stance (reports stored before stances).
      g.edge('CITES', target, pid, {
        epistemic: 'OBSERVED',
        derivation: 'The report cites this passage for the claim; no stance was recorded.',
        evidenceRefs: [c.id],
        uncertainty:
          'Without a recorded stance this does not say whether the passage supports or contradicts the claim.',
        verification: 'VERIFIED_CONTAINMENT',
      });
    }
  }

  for (const s of report.statementFraming?.verifiedSpans ?? []) {
    if (!s.isVerified) continue;
    const pid = addPassage({
      key: s.spanId,
      sourceId: s.sourceId,
      quotation: s.exactText,
      startOffset: s.startOffset,
      endOffset: s.endOffset,
    });
    g.edge('PROVIDES_CONTEXT', pid, docId, {
      epistemic: 'MODEL_INFERRED',
      derivation: `Contextual passage cited by statement framing (${report.statementFraming!.framingClassification}).`,
      evidenceRefs: [s.spanId],
      verification: 'VERIFIED_CONTAINMENT',
    });
  }

  // Lens findings and computations.
  for (const comp of report.lens?.computations ?? []) {
    const cid = g.node(
      'COMPUTATION',
      comp.id,
      `${comp.method.replace(/_/g, ' ').toLowerCase()}: ${comp.displayResult}`,
      'COMPUTED',
      {
        method: comp.method,
        result: comp.displayResult,
        explanation: comp.explanation,
        assumptions: comp.assumptions.join(' '),
      },
    );
    g.edge('COMPUTED_FROM', cid, docId, {
      epistemic: 'COMPUTED',
      derivation: `Computed from figures stated in the submitted text: ${comp.inputs.map((i) => i.text).join(', ')}.`,
      evidenceRefs: comp.inputs.map((i) => i.quantityId),
      verification: 'COMPUTED',
    });
  }
  for (const f of report.lens?.findings ?? []) {
    const fid = g.node(
      'LENS_FINDING',
      f.id,
      `${f.category.replace(/_/g, ' ').toLowerCase()} (${f.status === 'ESTABLISHED' ? 'finding' : 'question'})`,
      f.epistemic,
      {
        category: f.category,
        status: f.status,
        basis: f.basis,
        explanation: f.explanation,
      },
    );
    for (const ev of f.evidence) {
      const pid = addPassage({
        key: ev.spanId ?? ev.citationId ?? `${ev.sourceId}:${ev.startOffset}-${ev.endOffset}`,
        sourceId: ev.sourceId,
        quotation: ev.quotation,
        startOffset: ev.startOffset,
        endOffset: ev.endOffset,
      });
      g.edge('DERIVED_FROM', fid, pid, {
        epistemic: f.status === 'ESTABLISHED' ? 'SOURCE_ATTRIBUTED' : 'MODEL_INFERRED',
        derivation:
          f.status === 'ESTABLISHED'
            ? 'Finding grounded in this verified passage.'
            : 'Question raised with this passage; not established.',
        evidenceRefs: [ev.spanId ?? ev.citationId ?? ev.sourceId],
        verification: 'VERIFIED_CONTAINMENT',
      });
    }
    for (const cid of f.computationIds) {
      g.edge('DERIVED_FROM', fid, traceNodeIdIfPresent(g, 'COMPUTATION', cid), {
        epistemic: 'COMPUTED',
        derivation: 'Finding computed from the stated figures.',
        evidenceRefs: [cid],
        verification: 'COMPUTED',
      });
    }
    const targets =
      f.claimIds.length > 0 ? f.claimIds.map((id) => claimNode.get(id) ?? null) : [docId];
    for (const t of targets) {
      g.edge('QUALIFIES', fid, t, {
        epistemic: f.status === 'ESTABLISHED' ? f.epistemic : 'UNRESOLVED',
        derivation:
          f.status === 'ESTABLISHED'
            ? 'Established Lens finding about this statement.'
            : 'Open Lens question about this statement.',
        evidenceRefs: [f.id],
        ...(f.status !== 'ESTABLISHED' ? { uncertainty: 'A question is not a finding.' } : {}),
        verification: f.basis === 'NUMERICAL_COMPUTATION' ? 'COMPUTED' : 'STRUCTURAL',
      });
    }
  }

  // Lineage.
  const lineage = report.sourceLineage;
  if (lineage) {
    const byUrl = new Map(report.sources.map((s) => [normalizeUrlForMatch(s.url), s.id]));
    for (const s of lineage.sources) {
      for (const target of s.linksToSourceIds) {
        g.edge('LINKS_TO', sourceNode.get(s.sourceId) ?? null, sourceNode.get(target) ?? null, {
          epistemic: 'OBSERVED',
          derivation: 'The page contains a direct link to the other source page.',
          evidenceRefs: [s.sourceId, target],
          uncertainty:
            'A link shows that a link exists, not that the target corroborates any claim.',
          verification: 'DECLARED',
        });
      }
      if (s.canonicalUrlDeclared) {
        const target = byUrl.get(normalizeUrlForMatch(s.canonicalUrlDeclared));
        if (target && target !== s.sourceId) {
          g.edge(
            'DECLARES_CANONICAL',
            sourceNode.get(s.sourceId) ?? null,
            sourceNode.get(target) ?? null,
            {
              epistemic: 'SOURCE_ATTRIBUTED',
              derivation: 'The page declares the other source page as its canonical URL.',
              evidenceRefs: [s.sourceId, target],
              uncertainty:
                'A canonical declaration is a declared relationship, not verified ownership.',
              verification: 'DECLARED',
            },
          );
        }
      }
    }
    for (const a of lineage.attributions ?? []) {
      g.edge(
        'ATTRIBUTES_TO',
        sourceNode.get(a.fromSourceId) ?? null,
        sourceNode.get(a.toSourceId) ?? null,
        {
          epistemic: 'SOURCE_ATTRIBUTED',
          derivation: 'The page contains an attribution statement naming the other source.',
          evidenceRefs: [a.fromSourceId, a.toSourceId],
          uncertainty:
            'An attribution statement is what the page says about its origin; it is not verified.',
          verification: 'DECLARED',
        },
      );
    }
    for (const p of lineage.pairs) {
      g.edge(
        'POSSIBLE_SHARED_ORIGIN',
        sourceNode.get(p.sourceIds[0]) ?? null,
        sourceNode.get(p.sourceIds[1]) ?? null,
        {
          epistemic: p.signals.some(
            (s) => s.kind === 'ATTRIBUTION_STATEMENT' || s.kind === 'CANONICAL_LINK',
          )
            ? 'SOURCE_ATTRIBUTED'
            : 'OBSERVED',
          derivation: `Signals: ${p.signals.map((s) => s.kind).join(', ')}.`,
          evidenceRefs: [...p.sourceIds],
          uncertainty:
            'Possible dependency only. Copying direction, original authorship and ownership are not inferred.',
          verification: 'SIGNAL_ONLY',
        },
      );
    }
    limitations.push(...lineage.coverage.limitations.slice(0, 3));
  } else {
    limitations.push('Source lineage was not recorded for this report (generated before Phase 8).');
  }

  // Challenges.
  for (const ch of challenges) {
    const chId = g.node(
      'CHALLENGE',
      ch.challengeId,
      `Challenge: ${ch.outcome.replace(/_/g, ' ').toLowerCase()}`,
      'MODEL_INFERRED',
      {
        outcome: ch.outcome,
        mode: ch.request.mode,
        summary: ch.summary,
        ...(ch.proposedAssessment
          ? { proposedFactualStatus: ch.proposedAssessment.factualStatus }
          : {}),
      },
    );
    g.edge('CHALLENGES', chId, claimNode.get(ch.target.claimId) ?? null, {
      epistemic: 'OBSERVED',
      derivation: 'User-requested Challenge of this claim. The original result is unchanged.',
      evidenceRefs: [ch.challengeId],
      verification: 'STRUCTURAL',
    });
    for (const s of ch.sources) {
      addSource(
        {
          id: s.sourceId,
          url: s.url,
          title: s.title,
          trustTier: s.trustTier,
          snapshotHashSha256: '',
          retrievedAt: ch.generatedAt,
        },
        s.origin,
      );
    }
    for (const p of ch.passages) {
      const pid = addPassage({
        key: p.spanId,
        sourceId: p.sourceId,
        quotation: p.quotation,
        startOffset: p.startOffset,
        endOffset: p.endOffset,
        spanHash: p.spanHashSha256,
        verificationStatus: p.verificationStatus,
      });
      g.edge('CITES', chId, pid, {
        epistemic: 'OBSERVED',
        derivation: `Passage examined by the Challenge (${p.origin === 'PARENT_INVESTIGATION' ? 'reused' : 'newly retrieved'}).`,
        evidenceRefs: [p.id],
        verification: 'VERIFIED_CONTAINMENT',
      });
      const edgeType: TraceEdgeType = p.stance === 'QUALIFIES' ? 'QUALIFIES' : p.stance;
      g.edge(edgeType, pid, claimNode.get(ch.target.claimId) ?? null, {
        epistemic: 'MODEL_INFERRED',
        derivation: `Challenge comparison stance ${p.stance}.`,
        evidenceRefs: [p.id],
        uncertainty:
          'A Challenge passage does not change the original verdict; any change is a proposal.',
        verification: 'VERIFIED_CONTAINMENT',
      });
    }
  }

  const graph: TraceGraph = {
    version: ANALYSIS_VERSIONS.TRACE,
    investigationId: report.investigationId,
    nodes: [...g.nodes.values()],
    edges: [...g.edges.values()],
    coverage: {
      truncated: g.omittedNodes > 0 || g.omittedEdges > 0,
      omittedNodes: g.omittedNodes,
      omittedEdges: g.omittedEdges,
      challengesIncluded: challenges.length,
      lineageAvailable: Boolean(lineage),
      limitations: limitations.slice(0, 10),
    },
  };
  if (graph.coverage.truncated) {
    graph.coverage.limitations = [
      `The graph was capped at ${TRACE_LIMITS.maxNodes} nodes and ${TRACE_LIMITS.maxEdges} edges; ${g.omittedNodes} node(s) and ${g.omittedEdges} edge(s) are not shown.`,
      ...graph.coverage.limitations,
    ].slice(0, 10);
  }
  return graph;
}

function traceNodeIdIfPresent(g: GraphBuilder, type: TraceNodeType, refId: string): string | null {
  const id = traceNodeId(type, refId);
  return g.nodes.has(id) ? id : null;
}

/** Checks a serialized graph: schema, unique ids, endpoints that exist, no self-edges. */
export function validateTraceGraph(
  raw: unknown,
): { ok: true; graph: TraceGraph } | { ok: false; issues: TraceIntegrityIssue[] } {
  const parsed = TraceGraphSchema.safeParse(raw);
  if (!parsed.success)
    return { ok: false, issues: [{ code: 'SCHEMA', detail: 'Graph does not match the schema.' }] };
  const graph = parsed.data;
  const issues: TraceIntegrityIssue[] = [];
  const nodeIds = new Set<string>();
  for (const n of graph.nodes) {
    if (nodeIds.has(n.id)) issues.push({ code: 'DUPLICATE_NODE', detail: n.id });
    nodeIds.add(n.id);
  }
  const edgeIds = new Set<string>();
  for (const e of graph.edges) {
    if (edgeIds.has(e.id)) issues.push({ code: 'DUPLICATE_EDGE', detail: e.id });
    edgeIds.add(e.id);
    if (!nodeIds.has(e.from) || !nodeIds.has(e.to))
      issues.push({ code: 'DANGLING_EDGE', detail: e.id });
    if (e.from === e.to) issues.push({ code: 'SELF_EDGE', detail: e.id });
  }
  return issues.length === 0 ? { ok: true, graph } : { ok: false, issues };
}

/** Nodes reachable from a start node (both directions), with a visited set (cycle-safe). */
export function traceNeighborhood(graph: TraceGraph, startId: string, maxDepth = 3): Set<string> {
  const adjacency = new Map<string, string[]>();
  for (const e of graph.edges) {
    adjacency.set(e.from, [...(adjacency.get(e.from) ?? []), e.to]);
    adjacency.set(e.to, [...(adjacency.get(e.to) ?? []), e.from]);
  }
  const visited = new Set<string>([startId]);
  let frontier = [startId];
  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const n of adjacency.get(id) ?? []) {
        if (!visited.has(n)) {
          visited.add(n);
          next.push(n);
        }
      }
    }
    frontier = next;
  }
  return visited;
}
