import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMPARE_LIMITS,
  buildCompareTraceGraph,
  type CompareReport,
  type CompareVerification,
} from '@ghostwriter/core';
import { InvestigationPipeline, type CompareDocumentExecutionInput } from '@ghostwriter/pipeline';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import { computeSha256 } from '@ghostwriter/verification';
import { CompareReportView } from '../src/components/compare/CompareReportView';
import { IngestionPanel } from '../src/components/IngestionPanel';
import {
  CELL_LABEL,
  RELATION_TYPE_LABEL,
  VERIFICATION_LABEL,
  compareLines,
} from '../src/lib/compare-format';

const text = (html: string) => html.replace(/<!-- -->/g, '');
const XSS = '<img src=x onerror=alert(1)>';

function extraction(prompt: string) {
  const m = /<<UNTRUSTED:INPUT_TEXT:[^>]+>>\n?([\s\S]*?)\n?<<END_UNTRUSTED:INPUT_TEXT/.exec(prompt);
  const sentences = (m?.[1] ?? '')
    .split(/(?<=[.!?])\s+|\n\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3);
  return { claims: sentences.map((s) => ({ claimText: s, quoteInInput: s })) };
}

function doc(position: number, label: string, scopeText: string): CompareDocumentExecutionInput {
  return {
    document: {
      documentId: crypto.randomUUID(),
      position,
      label,
      kind: 'TEXT',
      metadata: {},
      provenance: {
        extractionLocation: 'SERVER',
        method: 'TEXT_INPUT',
        extractorVersion: 'text-input/1',
        artifactVerification: 'NOT_AVAILABLE',
        metadataVerification: 'NOT_AVAILABLE',
        serverAttested: false,
      },
      textSha256: computeSha256(scopeText),
      extractedTextSha256: computeSha256(scopeText),
      scopeSha256: computeSha256(scopeText),
      selectedChars: scopeText.length,
      totalChars: scopeText.length,
      selectedBlockCount: 1,
      excludedBlockCount: 0,
      correctedBlockCount: 0,
      lowConfidenceOcrBlocks: 0,
      confirmedByUser: false,
      truncatedAtExtraction: false,
      warningCodes: [],
    },
    scopeText,
    blocks: [
      {
        blockId: 'b0',
        scopeStart: 0,
        scopeEnd: scopeText.length,
        documentStart: 0,
        method: 'TEXT_INPUT',
        heading: false,
        lowConfidenceRanges: [],
      },
    ],
  };
}

async function fixture(): Promise<{
  report: CompareReport;
  docs: CompareDocumentExecutionInput[];
}> {
  const docs = [
    doc(
      0,
      `Ledger ${XSS}`,
      `Unemployment fell from 10% to 8% in 2024. The Lindqvist Bridge is made of steel. Exports rose in 2023.`,
    ),
    doc(
      1,
      'Evening Post',
      `Unemployment decreased by 20% in 2024. The Lindqvist Bridge is not made of steel. ${XSS} said the plan works.`,
    ),
  ];
  const pipeline = new InvestigationPipeline({
    llmProvider: new MockLLMProvider({ structuredHandler: async (p: string) => extraction(p) }),
    searchProvider: new MockSearchProvider({ defaultResults: [] }),
    fetchProvider: new MockContentFetchProvider(),
  });
  const out = await pipeline.runCompare({
    comparisonId: crypto.randomUUID(),
    documents: docs,
    limits: DEFAULT_COMPARE_LIMITS,
  });
  return { report: out.report, docs };
}

const render = (
  report: CompareReport,
  docs: CompareDocumentExecutionInput[],
  tab: string,
  verifications: CompareVerification[] = [],
) =>
  text(
    renderToString(
      React.createElement(CompareReportView, {
        report,
        verifications,
        trace: buildCompareTraceGraph(report, verifications),
        documents: docs.map((d) => ({
          documentId: d.document.documentId,
          label: d.document.label,
          kind: 'TEXT',
          scopeText: d.scopeText,
          selectedChars: d.scopeText.length,
          totalChars: d.scopeText.length,
        })),
        initialTab: tab as never,
        onVerify: async () => null,
      }),
    ),
  );

describe('Phase 9 Compare UI', () => {
  it('renders the comparison views with disclosure and accessible structure', async () => {
    const { report, docs } = await fixture();
    const overview = render(report, docs, 'overview');
    for (const label of [
      'Overview',
      'Claim matrix',
      'Disagreements',
      'Narrative differences',
      'Trace',
      'Documents',
    ]) {
      expect(overview).toContain(`>${label}</button>`);
    }
    expect(overview).toContain('role="tablist"');
    expect(overview).toMatch(/Semantic adjudication:\s*unavailable/);
    expect(overview).toContain('agreement is not verification');
    const matrix = render(report, docs, 'matrix');
    expect(matrix).toContain('<caption');
    expect(matrix).toContain('scope="col"');
    expect(matrix).toContain('scope="row"');
    expect(matrix).toContain(CELL_LABEL.NOT_IDENTIFIED_IN_SELECTED_CONTENT);
    expect(matrix).toContain('never means the whole document lacks the assertion');
    const disagreements = render(report, docs, 'disagreements');
    expect(disagreements).toContain('aria-label="Disagreement inspector"');
    expect(disagreements).toContain(RELATION_TYPE_LABEL.DIRECT_CONTRADICTION);
    expect(disagreements).toContain('Verify externally');
    expect(disagreements).toContain(VERIFICATION_LABEL.NOT_EXTERNALLY_VERIFIED);
    expect(disagreements).toContain('<mark>');
    const narrative = render(report, docs, 'narrative');
    expect(narrative).toContain('No intent, bias or deception is inferred');
    expect(narrative).toContain('Not analyzed by Lens in this version');
    const trace = render(report, docs, 'trace');
    expect(trace).toContain('List view');
    expect(trace).toContain('Submitted documents');
  });

  it('escapes untrusted labels and document text (stored or reflected XSS)', async () => {
    const { report, docs } = await fixture();
    for (const tab of ['overview', 'matrix', 'disagreements', 'narrative', 'trace', 'documents']) {
      const html = render(report, docs, tab);
      expect(html, tab).not.toContain('<img');
    }
    // The payload is present only in escaped form (as text or inside a quoted attribute value).
    expect(render(report, docs, 'documents')).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('UI and clipboard keep the same distinctions and verification states', async () => {
    const { report, docs } = await fixture();
    const contradiction = report.relationships.find((r) => r.type === 'DIRECT_CONTRADICTION')!;
    const verifications: CompareVerification[] = [
      {
        investigationId: crypto.randomUUID(),
        claimIds: [contradiction.claimIds[0]],
        status: 'VERIFICATION_IN_PROGRESS',
        createdAt: new Date().toISOString(),
      },
    ];
    const lines = compareLines(report, verifications).join('\n');
    expect(lines).toContain(`Relationship [${RELATION_TYPE_LABEL.DIRECT_CONTRADICTION}`);
    expect(lines).toContain(
      `External verification: ${VERIFICATION_LABEL.VERIFICATION_IN_PROGRESS}`,
    );
    expect(lines).toContain('Semantic adjudication: unavailable (qualification-blocked)');
    expect(lines).toContain('does not establish which document is correct');
    const html = render(report, docs, 'disagreements', verifications);
    expect(html).toContain(VERIFICATION_LABEL.VERIFICATION_IN_PROGRESS);
  });

  it('ingestion panels can share a page without id collisions; the default ids are unchanged', () => {
    const one = renderToString(
      React.createElement(IngestionPanel, {
        submit: async () => ({ ok: true }),
        idPrefix: 'compare-s1',
        heading: 'Document 1',
      }),
    );
    const two = renderToString(
      React.createElement(IngestionPanel, {
        submit: async () => ({ ok: true }),
        idPrefix: 'compare-s2',
        heading: 'Document 2',
      }),
    );
    const ids = (h: string) => [...h.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    expect(ids(one).filter((i) => ids(two).includes(i))).toHaveLength(0);
    const legacy = renderToString(
      React.createElement(IngestionPanel, { submit: async () => ({ ok: true }) }),
    );
    expect(legacy).toContain('id="ingest-heading"');
    expect(legacy).toContain('id="workspace-text"');
  });
});
