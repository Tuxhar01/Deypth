import { describe, expect, it } from 'vitest';
import {
  DEMO_INVESTIGATIONS,
  getDemoInvestigationById,
  listDemoGallerySummaries,
} from '../src/lib/demo-gallery';
import { getStoredInvestigation } from '../src/lib/investigation-retrieval';

describe('Investigation Retrieval & Demo Gallery', () => {
  it('retrieves all 4 curated demonstration reports by UUID', async () => {
    const summaries = listDemoGallerySummaries();
    expect(summaries).toHaveLength(4);

    for (const summary of summaries) {
      const demo = getDemoInvestigationById(summary.id);
      expect(demo).not.toBeNull();
      expect(demo?.investigationId).toBe(summary.id);
      expect(demo?.isDemoExample).toBe(true);
      expect(demo?.schemaVersion).toBe('2.0.0');

      // Test retrieval abstraction
      const retrieved = await getStoredInvestigation(summary.id);
      expect(retrieved).not.toBeNull();
      expect(retrieved?.investigationId).toBe(summary.id);
      expect(retrieved?.status).toBeDefined();
    }
  });

  it('contains valid Titanic lifeboat regulatory omission fixture with verified spans', async () => {
    const titanic = DEMO_INVESTIGATIONS['d0000002-0000-4000-8000-000000000002'];
    expect(titanic).toBeDefined();
    expect(titanic?.statementFraming).toBeDefined();
    expect(titanic?.statementFraming?.framingClassification).toBe('MISLEADING_OMISSION');
    expect(titanic?.statementFraming?.isVerified).toBe(true);
    expect(titanic?.statementFraming?.verifiedSpans).toHaveLength(1);
    expect(titanic?.statementFraming?.verifiedSpans[0]?.exactText).toContain('1,178');
  });

  it('contains valid Ptolemaic contradicted claim fixture', async () => {
    const ptolemy = DEMO_INVESTIGATIONS['d0000003-0000-4000-8000-000000000003'];
    expect(ptolemy).toBeDefined();
    expect(ptolemy?.claims[0]?.factualStatus).toBe('FACTUALLY_INACCURATE');
    expect(ptolemy?.citations).toHaveLength(1);
    expect(ptolemy?.citations[0]?.quotation).toContain('1,210 Earth radii');
  });

  it('contains valid Voyager 1 insufficient evidence claim fixture', async () => {
    const voyager = DEMO_INVESTIGATIONS['d0000004-0000-4000-8000-000000000004'];
    expect(voyager).toBeDefined();
    expect(voyager?.status).toBe('INSUFFICIENT_EVIDENCE');
    expect(voyager?.claims[0]?.factualStatus).toBe('UNVERIFIABLE');
    expect(voyager?.hasSufficientEvidence).toBe(false);
    expect(voyager?.citations).toHaveLength(0);
  });

  it('returns null for non-existent UUID in transient mode', async () => {
    const nonExistent = '00000000-0000-4000-8000-000000000099';
    const result = await getStoredInvestigation(nonExistent);
    expect(result).toBeNull();
  });
});
