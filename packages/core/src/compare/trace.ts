import {
  ANALYSIS_VERSIONS,
  TRACE_LIMITS,
  type EpistemicClass,
  type TraceEdgeType,
  type TraceGraph,
} from '../analysis/contracts';
import { GraphBuilder } from '../analysis/trace';
import type { CompareReport, CompareVerification, CrossDocRelationType } from './contracts';

/**
 * Trace for a comparison: submitted documents, their claims and the regions they were read from,
 * aligned groups, cross-document relationships, narrative observations, lineage signals between
 * documents and linked external investigations. Pure and deterministic, shared by server and
 * browser, derived on read and never stored.
 *
 * Relationships keep their epistemic class. A shared-origin signal stays SIGNAL_ONLY. Agreement
 * between documents is drawn as alignment, never as support: documents are not evidence.
 */

const RELATION_EDGE: Record<CrossDocRelationType, TraceEdgeType> = {
  EQUIVALENT: 'ALIGNS_WITH',
  COMPATIBLE: 'ALIGNS_WITH',
  DIRECT_CONTRADICTION: 'CONFLICTS_WITH',
  NUMERICAL_INCONSISTENCY: 'CONFLICTS_WITH',
  SCOPE_DIFFERENCE: 'DIFFERS_IN_SCOPE',
  TEMPORAL_DIFFERENCE: 'DIFFERS_IN_SCOPE',
  DEFINITION_DIFFERENCE: 'DIFFERS_IN_SCOPE',
  DIFFERENT_ATTRIBUTION: 'DIFFERS_IN_SCOPE',
  DIFFERENT_MODALITY: 'DIFFERS_IN_SCOPE',
  QUALIFICATION: 'QUALIFIES',
  ADDITIONAL_CONTEXT: 'PROVIDES_CONTEXT',
  UNRESOLVED: 'UNRESOLVED_RELATION',
};

export function buildCompareTraceGraph(
  report: CompareReport,
  verifications: CompareVerification[] = [],
): TraceGraph {
  const g = new GraphBuilder();
  const limitations: string[] = [
    'Documents are what was submitted. Agreement between documents does not establish that a claim is true.',
    'Edges labelled MODEL_INFERRED would be model judgements; deterministic relationships are labelled COMPUTED or OBSERVED.',
    'Shared-origin signals indicate possible dependency only; they never establish dependence, independence or copying direction.',
  ];

  const docNode = new Map<string, string | null>();
  for (const d of report.documents) {
    docNode.set(
      d.documentId,
      g.node('DOCUMENT', d.documentId, d.label, 'DOCUMENT_ASSERTED', {
        kind: d.kind,
        position: String(d.position + 1),
        artifactVerification: d.provenance.artifactVerification,
        extraction: d.extraction.status,
        ...(d.metadata.title ? { title: d.metadata.title } : {}),
        ...(d.metadata.finalUrl ? { url: d.metadata.finalUrl } : {}),
        ...(d.metadata.publishedAt ? { publishedAt: d.metadata.publishedAt } : {}),
      }),
    );
  }

  const claimNode = new Map<string, string | null>();
  for (const c of report.claims) {
    const id = g.node('CLAIM', c.id, c.text, 'DOCUMENT_ASSERTED', {
      text: c.text,
      modality: c.modality,
      located: String(c.located),
      ...(c.span ? { originalWording: c.span.quote } : {}),
      ...(c.attribution ? { attribution: c.attribution } : {}),
    });
    claimNode.set(c.id, id);
    g.edge('CONTAINS', docNode.get(c.documentId) ?? null, id, {
      epistemic: 'OBSERVED',
      derivation: 'Claim extracted from this document’s selected content.',
      evidenceRefs: [c.id],
      verification: 'STRUCTURAL',
    });
    for (const r of c.regions.slice(0, 5)) {
      const ref = `${c.documentId}:${r.blockId}:${r.documentStart}-${r.documentEnd}`;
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
          offsets: `${r.documentStart}-${r.documentEnd}`,
          method: r.method,
          lowConfidenceOcr: String(r.lowConfidenceOcr),
          heading: String(r.heading),
        },
      );
      g.edge('EXTRACTED_FROM', id, regionId, {
        epistemic: 'OBSERVED',
        derivation: 'The claim wording was located verbatim in this region.',
        evidenceRefs: [c.id],
        verification: 'VERIFIED_CONTAINMENT',
      });
    }
  }

  for (const r of report.relationships) {
    const epistemic: EpistemicClass = r.epistemic;
    g.edge(
      RELATION_EDGE[r.type],
      claimNode.get(r.claimIds[0]) ?? null,
      claimNode.get(r.claimIds[1]) ?? null,
      {
        epistemic,
        derivation: `${r.type.replace(/_/g, ' ').toLowerCase()} (${r.derivation.replace(/_/g, ' ').toLowerCase()}).`,
        evidenceRefs: [r.id],
        uncertainty: r.uncertainty[0]?.message,
        verification:
          r.derivation === 'DETERMINISTIC_NUMERICAL'
            ? 'COMPUTED'
            : r.derivation === 'MODEL_ADJUDICATED'
              ? 'VERIFIED_CONTAINMENT'
              : 'STRUCTURAL',
      },
    );
    if (r.numerical) {
      const compId = g.node(
        'COMPUTATION',
        `${r.id}:numeric`,
        `${r.numerical.method}: ${r.numerical.result}`,
        'COMPUTED',
        {
          formula: r.numerical.formula,
          status: r.numerical.status,
          assumptions: r.numerical.assumptions.join(' '),
        },
      );
      for (const claimId of r.claimIds) {
        g.edge('COMPUTED_FROM', compId, claimNode.get(claimId) ?? null, {
          epistemic: 'COMPUTED',
          derivation: 'Operand stated in this claim.',
          evidenceRefs: [r.id],
          verification: 'COMPUTED',
        });
      }
    }
  }

  for (const grp of report.groups) {
    const gid = g.node(
      'ALIGNED_GROUP',
      grp.id,
      `Aligned claims (${grp.agreement.toLowerCase()})`,
      'COMPUTED',
      {
        agreement: grp.agreement,
        documents: String(grp.documentIds.length),
      },
    );
    for (const claimId of grp.claimIds) {
      g.edge('MEMBER_OF', claimNode.get(claimId) ?? null, gid, {
        epistemic: 'COMPUTED',
        derivation: 'Every pair in this group was directly classified equivalent or compatible.',
        evidenceRefs: grp.relationshipIds.slice(0, 20),
        uncertainty: 'Agreement between documents is not external verification.',
        verification: 'STRUCTURAL',
      });
    }
  }

  for (const n of report.narrative) {
    const nid = g.node(
      'NARRATIVE_OBSERVATION',
      n.id,
      n.kind.replace(/_/g, ' ').toLowerCase(),
      n.epistemic,
      {
        kind: n.kind,
        level: n.level,
        explanation: n.explanation,
      },
    );
    for (const claimId of n.claimIds) {
      g.edge('OBSERVED_IN', nid, claimNode.get(claimId) ?? null, {
        epistemic: n.epistemic,
        derivation: 'Observation drawn from this claim’s wording.',
        evidenceRefs: [n.id],
        uncertainty: n.uncertainty[0]?.message,
        verification: 'STRUCTURAL',
      });
    }
  }

  for (const p of report.lineage.pairs) {
    const kinds = p.signals.map((s) => s.kind);
    const declared = kinds.some(
      (k) => k === 'ATTRIBUTION_STATEMENT' || k === 'SYNDICATION_NOTICE' || k === 'CANONICAL_LINK',
    );
    g.edge(
      'POSSIBLE_SHARED_ORIGIN',
      docNode.get(p.documentIds[0]) ?? null,
      docNode.get(p.documentIds[1]) ?? null,
      {
        epistemic: declared ? 'SOURCE_ATTRIBUTED' : 'OBSERVED',
        derivation: `Signals: ${kinds.join(', ')}.`,
        evidenceRefs: [...p.documentIds],
        uncertainty:
          'Possible dependency only. Copying direction, original authorship and ownership are not inferred.',
        verification: 'SIGNAL_ONLY',
      },
    );
  }
  limitations.push(...report.lineage.limitations.slice(0, 2));

  for (const v of verifications) {
    const vid = g.node(
      'LINKED_INVESTIGATION',
      v.investigationId,
      `External verification: ${v.status.replace(/_/g, ' ').toLowerCase()}`,
      v.status === 'VERIFIED_ASSESSMENT_AVAILABLE' ? 'SOURCE_ATTRIBUTED' : 'UNRESOLVED',
      {
        status: v.status,
      },
    );
    for (const claimId of v.claimIds) {
      g.edge('VERIFIES', vid, claimNode.get(claimId) ?? null, {
        epistemic: 'OBSERVED',
        derivation:
          'User-requested external investigation of this claim. The comparison is unchanged.',
        evidenceRefs: [v.investigationId],
        verification: 'STRUCTURAL',
      });
    }
  }

  const graph: TraceGraph = {
    version: ANALYSIS_VERSIONS.TRACE,
    investigationId: report.comparisonId,
    nodes: [...g.nodes.values()],
    edges: [...g.edges.values()],
    coverage: {
      truncated: g.omittedNodes > 0 || g.omittedEdges > 0,
      omittedNodes: g.omittedNodes,
      omittedEdges: g.omittedEdges,
      challengesIncluded: 0,
      lineageAvailable: true,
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
