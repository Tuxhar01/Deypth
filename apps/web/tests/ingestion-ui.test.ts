import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { IngestionPanel } from '../src/components/IngestionPanel';
import { parsePageRange } from '../src/lib/browser-extraction';
import { claimRegionLabel, inputDocumentLines } from '../src/lib/input-document-format';
import type { FrontendClaimResult, InputDocumentSummary } from '../src/lib/api-types';

describe('Phase 7: ingestion panel and document labels', () => {
  it('renders accessible input tabs with the text form by default', () => {
    const html = renderToString(
      React.createElement(IngestionPanel, { submit: async () => ({ ok: true }) }),
    );
    expect(html).toContain('role="tablist"');
    for (const label of ['Text', 'Web page', 'PDF', 'Screenshot or image']) {
      expect(html).toContain(`>${label}</button>`);
    }
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('for="workspace-text"');
    expect(html.replace(/<!-- -->/g, '')).toContain('0 / 5,000 characters');
    // Heavy extraction libraries are not part of the initial render.
    expect(html).not.toMatch(/pdfjs|tesseract/i);
  });

  it('parses page ranges strictly and never beyond the per-pass page limit', () => {
    expect(parsePageRange('1-3, 7')).toEqual([1, 2, 3, 7]);
    expect(parsePageRange('41-80', 100)).toHaveLength(40);
    expect(parsePageRange('1-41', 100)).toBeNull();
    expect(parsePageRange('5-2')).toBeNull();
    expect(parsePageRange('0')).toBeNull();
    expect(parsePageRange('3-9', 5)).toBeNull();
    expect(parsePageRange('abc')).toBeNull();
    expect(parsePageRange('')).toBeNull();
  });

  it('labels client-reported provenance and claim locations plainly', () => {
    const summary: InputDocumentSummary = {
      documentId: '11111111-1111-4111-8111-111111111111',
      kind: 'IMAGE',
      filename: 'shot.png',
      extraction: {
        location: 'CLIENT',
        method: 'OCR_TESSERACT',
        extractorVersion: 'tesseract.js-7.0.0+eng-4.0.0_best_int/1',
        methodsUsed: ['OCR_TESSERACT'],
      },
      artifactSha256: 'b'.repeat(64),
      artifactVerification: 'CLIENT_REPORTED',
      metadataVerification: 'CLIENT_REPORTED',
      textSha256: 'c'.repeat(64),
      extractedTextSha256: 'd'.repeat(64),
      correctedBlockCount: 1,
      lowConfidenceOcrBlockCount: 2,
      warnings: [],
      coverage: {
        totalPages: 1,
        processedPages: 1,
        ocrPages: 1,
        extractionTruncated: false,
        totalChars: 300,
        selectedChars: 120,
        totalBlocks: 3,
        selectedBlocks: 1,
        pagesInScope: [1],
        claimsWithoutRegion: 1,
      },
      scopeNotice:
        'The document is the subject of the investigation, not evidence for its own claims.',
    };
    const lines = Object.fromEntries(inputDocumentLines(summary).map((l) => [l.label, l.value]));
    expect(lines['File or page fingerprint']).toContain(
      'reported by the browser, not verified by the server',
    );
    expect(lines['Scope']).toContain('1 of 3 blocks, 120 of 300 characters investigated');
    expect(lines['Recognition quality']).toContain('2 block(s)');
    expect(lines['Claim locations']).toContain('1 claim(s) could not be located');

    const claim = {
      id: '22222222-2222-4222-8222-222222222222',
      claimText: 'x',
      factualStatus: 'UNVERIFIABLE',
      framingStatus: 'UNDETERMINED',
      inputRegions: [
        {
          blockId: 'p1-b0',
          page: 1,
          blockStart: 0,
          blockEnd: 1,
          documentStart: 0,
          documentEnd: 1,
          method: 'OCR_TESSERACT',
          corrected: false,
          lowConfidenceOcr: true,
        },
      ],
    } as FrontendClaimResult;
    expect(claimRegionLabel(claim)).toBe(
      'page 1, block p1-b0 (recognized text, low recognition confidence)',
    );
    expect(claimRegionLabel({ ...claim, inputRegions: undefined })).toBeNull();
  });
});
