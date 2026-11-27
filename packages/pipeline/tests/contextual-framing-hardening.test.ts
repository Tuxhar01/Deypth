import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { AtomicClaim, EvidenceSource } from '@ghostwriter/core';
import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
} from '@ghostwriter/providers';
import {
  StatementFramingStage,
  extractContextualExcerptsWithCandidates,
} from '../src/stages/statement-framing';
import { SourceQualityAnalysisStage } from '../src/stages/source-quality-analysis';
import { SourceDiscoveryStage } from '../src/stages/source-discovery';
import { InvestigationPipeline } from '../src/investigation-pipeline';

function computeSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

describe('Phase 2E.4: Contextual Evidence Grounding Hardening', () => {
  // Test 1: Exact excerpt selection and original snapshot offsets
  it('1. Exact excerpt selection preserves original UTF-16 snapshot offsets without drift across multi-paragraph text', () => {
    const p1 = 'Paragraph one introduces the maritime safety inquiry and passenger manifests.\n';
    const p2 =
      '\r\nParagraph two discusses the British Board of Trade regulations of 1894.\r\n\r\n';
    const p3 =
      'Paragraph three establishes that Titanic carried exactly 20 lifeboats in total.\n\n';
    const p4 =
      'Paragraph four notes total capacity was limited to only 1,178 people aboard the vessel.';
    const fullText = p1 + p2 + p3 + p4;

    const sourceId = crypto.randomUUID();
    const result = extractContextualExcerptsWithCandidates(
      fullText,
      'The Titanic carried 20 lifeboats.',
      ['20 lifeboats in total', '1,178 people aboard'],
      sourceId,
      'SRC1_P',
      10000,
    );

    expect(result.candidates.length).toBeGreaterThan(0);
    for (const candidate of result.candidates) {
      expect(candidate.sourceId).toBe(sourceId);
      const extractedSlice = fullText.slice(candidate.startOffset, candidate.endOffset);
      expect(extractedSlice).toBe(candidate.exactText);
      expect(candidate.startOffset).toBeGreaterThanOrEqual(0);
      expect(candidate.endOffset).toBeLessThanOrEqual(fullText.length);
      expect(candidate.startOffset).toBeLessThan(candidate.endOffset);
    }
  });

  // Test 2: Paraphrased quote rejection (QUOTE_NOT_IN_SNAPSHOT, UNDETERMINED)
  it('2. Paraphrased quote citation fails closed to UNDETERMINED with QUOTE_NOT_IN_SNAPSHOT', async () => {
    const rawSnapshot =
      'Official documentation records: The vessel was equipped with twenty lifeboats, with an aggregate capacity for 1,178 persons.';
    const sourceId = crypto.randomUUID();
    const source: EvidenceSource = {
      id: sourceId,
      url: 'https://nationalarchives.gov.uk/inquiry-report',
      title: 'Inquiry Report',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256(rawSnapshot),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: true,
    };

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Implies adequate lifeboat accommodation for all passengers.',
        hasMaterialOmission: true,
        missingContext: 'The 20 lifeboats had capacity for only 1,178 persons.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation: 'The statement omits the total passenger accommodation of the lifeboats.',
        citations: [
          {
            sourceId,
            // Paraphrased citation (using digits "20" and altered wording instead of "twenty lifeboats, with an aggregate capacity")
            exactQuote: 'The vessel was equipped with 20 lifeboats for 1,178 persons.',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, new Map([[sourceId, rawSnapshot]]));
    const claim: AtomicClaim = {
      id: crypto.randomUUID(),
      documentId: crypto.randomUUID(),
      claimText: 'The Titanic carried 20 lifeboats.',
      factualStatus: 'FACTUALLY_ACCURATE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const { assessment } = await stage.executeStage({
      statement: 'The Titanic carried 20 lifeboats.',
      claims: [claim],
      sources: [source],
      comparisons: [],
      verifications: [],
    });

    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('QUOTE_NOT_IN_SNAPSHOT');
    expect(assessment.isVerified).toBe(false);
    expect(assessment.verifiedSpans).toHaveLength(0);
    expect(assessment.explanation).toContain('not found verbatim in source snapshot');
  });

  // Test 3: Quote present only outside the selected excerpt (QUOTE_NOT_IN_EXCERPT, UNDETERMINED)
  it('3. Quote present in full snapshot but outside selected excerpt fails closed with QUOTE_NOT_IN_EXCERPT', async () => {
    // Generate text where high-scoring blocks completely saturate maxBudget (20,000 chars),
    // and an obscure passage at offset ~25,000 is left unexposed.
    const leadSection = 'Opening overview of maritime regulations in the North Atlantic. '.repeat(
      35,
    ); // ~2,200 chars
    const highScoringParagraphs = Array.from(
      { length: 40 },
      (_, i) =>
        `Paragraph ${i} records: Titanic 20 lifeboats regulations capacity total passengers standard denominator baseline. `,
    ).join('\n\n'); // ~4,800 chars
    const moreHighScoring = highScoringParagraphs.repeat(4); // ~19,200 chars
    const obscurePassage =
      'Archived obscure footnote: stern anchor chain weighed exactly fifteen tons in total.';
    const trailingFiller = 'End of archival catalog entries and indexes. '.repeat(50);
    const fullSnapshot =
      leadSection + '\n\n' + moreHighScoring + '\n\n' + obscurePassage + '\n\n' + trailingFiller;
    const sourceId = crypto.randomUUID();

    const source: EvidenceSource = {
      id: sourceId,
      url: 'https://nationalarchives.gov.uk/belfast-shipbuilders-log',
      title: 'Belfast Shipbuilders Log',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256(fullSnapshot),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: true,
    };

    // The model attempts to cite the obscure passage that was excluded due to excerpt window budgeting
    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'DECONTEXTUALIZED',
        materialImplication: 'Implies stern weight imbalance.',
        hasMaterialOmission: true,
        missingContext: 'Stern anchor chain weighed fifteen tons.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation: 'Stern anchor chain weight omitted.',
        citations: [
          {
            sourceId,
            exactQuote: 'stern anchor chain weighed exactly fifteen tons in total',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, new Map([[sourceId, fullSnapshot]]));
    const claim: AtomicClaim = {
      id: crypto.randomUUID(),
      documentId: crypto.randomUUID(),
      claimText: 'The vessel sailed on coal fuel.',
      factualStatus: 'FACTUALLY_ACCURATE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const { assessment } = await stage.executeStage({
      statement: 'The vessel sailed on coal fuel.',
      claims: [claim],
      sources: [source],
      comparisons: [],
      verifications: [],
    });

    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('QUOTE_NOT_IN_EXCERPT');
    expect(assessment.isVerified).toBe(false);
    expect(assessment.verifiedSpans).toHaveLength(0);
    expect(assessment.explanation).toContain('outside the selected excerpt');
  });

  // Test 4: Wrong-source citation rejection (QUOTE_NOT_IN_SNAPSHOT)
  it('4. Citation attributing a quote to the wrong source fails closed to UNDETERMINED with QUOTE_NOT_IN_SNAPSHOT', async () => {
    const sourceA_Text =
      'Source A discusses the construction of the Olympic-class hulls in Harland and Wolff.';
    const sourceB_Text =
      'Source B confirms total lifeboat capacity was limited to only 1,178 people aboard.';
    const sourceA_Id = crypto.randomUUID();
    const sourceB_Id = crypto.randomUUID();

    const sourceA: EvidenceSource = {
      id: sourceA_Id,
      url: 'https://harland-history.org/olympic-hull',
      title: 'Harland & Wolff Archive',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256(sourceA_Text),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: false,
    };

    const sourceB: EvidenceSource = {
      id: sourceB_Id,
      url: 'https://nationalarchives.gov.uk/titanic-inquiry',
      title: 'National Archives Inquiry',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256(sourceB_Text),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: true,
    };

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Implies adequate lifeboats.',
        hasMaterialOmission: true,
        missingContext: 'Capacity was limited to 1,178 people.',
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        explanation: 'Lifeboat capacity was severely limited.',
        citations: [
          {
            sourceId: sourceA_Id, // Wrong source ID!
            exactQuote: 'total lifeboat capacity was limited to only 1,178 people',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(
      mockLLM,
      new Map([
        [sourceA_Id, sourceA_Text],
        [sourceB_Id, sourceB_Text],
      ]),
    );

    const claim: AtomicClaim = {
      id: crypto.randomUUID(),
      documentId: crypto.randomUUID(),
      claimText: 'The Titanic carried 20 lifeboats.',
      factualStatus: 'FACTUALLY_ACCURATE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const { assessment } = await stage.executeStage({
      statement: 'The Titanic carried 20 lifeboats.',
      claims: [claim],
      sources: [sourceA, sourceB],
      comparisons: [],
      verifications: [],
    });

    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('QUOTE_NOT_IN_SNAPSHOT');
    expect(assessment.isVerified).toBe(false);
  });

  // Test 5: Relevant denominator beyond 5,000 characters captured and verified
  it('5. Denominator located deep in document (>5,000 chars) is scored, windowed, and verified', async () => {
    const filler1 = 'Maritime engineering standards and general hull specifications. '.repeat(120);
    const keyDenominator =
      'Crucially, total passenger capacity among all 20 lifeboats was certified for only 1,178 people aboard.';
    const filler2 =
      'Secondary inquiry logs concerning port customs clearance and telegraph dispatches. '.repeat(
        100,
      );
    const deepSnapshot = filler1 + '\n\n' + keyDenominator + '\n\n' + filler2;

    const sourceId = crypto.randomUUID();
    const source: EvidenceSource = {
      id: sourceId,
      url: 'https://nationalarchives.gov.uk/official-manifest',
      title: 'Official Manifest',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256(deepSnapshot),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: true,
    };

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        const match = prompt.match(/\[Passage (C1_\d+)\]: "[^"]*total passenger capacity[^"]*"/);
        const cId = match ? match[1]! : 'C1_2';
        return {
          proposedFraming: 'MISLEADING_OMISSION',
          materialImplication: 'Implies adequate lifeboats for all passengers.',
          hasMaterialOmission: true,
          missingContext: 'Total passenger capacity was certified for only 1,178 people.',
          quoteSupportsMissingContext: true,
          isMaterialToStatement: true,
          explanation: 'Deep excerpt confirms total capacity was limited to 1,178 passengers.',
          citations: [
            {
              sourceId,
              candidateId: cId,
              exactQuote:
                'total passenger capacity among all 20 lifeboats was certified for only 1,178 people',
            },
          ],
        };
      },
    });

    const stage = new StatementFramingStage(mockLLM, new Map([[sourceId, deepSnapshot]]));
    const claim: AtomicClaim = {
      id: crypto.randomUUID(),
      documentId: crypto.randomUUID(),
      claimText: 'The Titanic carried 20 lifeboats.',
      factualStatus: 'FACTUALLY_ACCURATE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const { assessment } = await stage.executeStage({
      statement: 'The Titanic carried 20 lifeboats.',
      claims: [claim],
      sources: [source],
      comparisons: [],
      verifications: [],
    });

    expect(assessment.framingClassification).toBe('MISLEADING_OMISSION');
    expect(assessment.evidenceOutcome).toBe('CRYPTOGRAPHICALLY_VERIFIED');
    expect(assessment.isVerified).toBe(true);
    expect(assessment.verifiedSpans).toHaveLength(1);
    expect(assessment.verifiedSpans[0]!.startOffset).toBeGreaterThan(5000);
    expect(
      deepSnapshot.slice(
        assessment.verifiedSpans[0]!.startOffset,
        assessment.verifiedSpans[0]!.endOffset,
      ),
    ).toBe(assessment.verifiedSpans[0]!.exactText);
  });

  // Test 6: Missing contextual denominator targeted by generalizable query generation
  it('6. Contextual query generation systematically seeks missing denominators, baselines, and practical demands', async () => {
    let capturedPrompt = '';
    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        if (prompt.includes('investigative search strategist')) {
          capturedPrompt = prompt;
          return {
            queries: [
              'total patient admissions baseline general hospital',
              'hospital complication rate national standard baseline',
            ],
          };
        }
        return {
          queries: ['hospital admitted 50 patients'],
        };
      },
    });

    const mockSearch = new MockSearchProvider({
      defaultResults: [
        {
          url: 'https://health.gov/hospital-outcomes',
          title: 'Hospital Outcomes',
          snippet: 'Annual patient volume and safety metrics.',
        },
      ],
    });

    const discoveryStage = new SourceDiscoveryStage(mockLLM, mockSearch);
    const result = await discoveryStage.executeStage({
      claimIds: ['claim-1'],
      claims: [
        {
          id: 'claim-1',
          documentId: 'doc-1',
          claimText: 'The hospital admitted 50 patients with no complications.',
          factualStatus: 'FACTUALLY_ACCURATE',
          framingStatus: 'UNDETERMINED',
          origin: 'USER_INPUT',
        },
      ],
      statement: 'The hospital admitted 50 patients with no complications.',
      maxCandidatesPerClaim: 2,
      maxContextualQueries: 2,
    });

    expect(capturedPrompt).toContain('Denominators & Totals');
    expect(capturedPrompt).toContain('Regulatory & Standard Baselines');
    expect(capturedPrompt).toContain('Practical & Operational Demand');
    expect(result.candidates.some((c) => c.isContextual === true)).toBe(true);
  });

  // Test 7: Irrelevant legal or historical context (NO_OMISSION_OBSERVED / ACCURATELY_FRAMED)
  it('7. Irrelevant or non-material legal/historical background results in ACCURATELY_FRAMED', async () => {
    const rawSnapshot =
      'The treaty was signed in Paris in 1898. Weather on that day was overcast with mild rain.';
    const sourceId = crypto.randomUUID();
    const source: EvidenceSource = {
      id: sourceId,
      url: 'https://archives.gov/treaty-paris',
      title: 'Treaty of Paris Archive',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256(rawSnapshot),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: true,
    };

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'ACCURATELY_FRAMED',
        materialImplication: 'Statement is factually complete and does not mislead.',
        hasMaterialOmission: false,
        explanation: 'No material omissions or misleading implications detected in statement.',
      }),
    });

    const stage = new StatementFramingStage(mockLLM, new Map([[sourceId, rawSnapshot]]));
    const claim: AtomicClaim = {
      id: crypto.randomUUID(),
      documentId: crypto.randomUUID(),
      claimText: 'The treaty was signed in Paris in 1898.',
      factualStatus: 'FACTUALLY_ACCURATE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const { assessment } = await stage.executeStage({
      statement: 'The treaty was signed in Paris in 1898.',
      claims: [claim],
      sources: [source],
      comparisons: [],
      verifications: [],
    });

    expect(assessment.framingClassification).toBe('ACCURATELY_FRAMED');
    expect(assessment.evidenceOutcome).toBe('NO_OMISSION_OBSERVED');
    expect(assessment.isVerified).toBe(false);
    expect(assessment.verifiedSpans).toHaveLength(0);
  });

  // Test 8: Official legal source provenance (irishstatutebook.ie -> PRIMARY_OFFICIAL, OFFICIAL_DOMAIN)
  it('8. Official legal repository irishstatutebook.ie is classified as PRIMARY_OFFICIAL and OFFICIAL_DOMAIN', async () => {
    const qualityStage = new SourceQualityAnalysisStage();
    const output = await qualityStage.executeStage({
      sources: [
        {
          id: 'src-irish-1',
          url: 'https://www.irishstatutebook.ie/eli/1912/act/something',
          title: 'Irish Statute Book - Merchant Shipping Act',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'a'.repeat(64),
        },
        {
          id: 'src-irish-2',
          url: 'https://irishstatutebook.ie/eli/1894/act/60/enacted/en/print.html',
          title: 'Merchant Shipping Act 1894',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'b'.repeat(64),
        },
        {
          id: 'src-gov-ie',
          url: 'https://www.gov.ie/en/department-of-transport',
          title: 'Department of Transport Ireland',
          retrievedAt: new Date().toISOString(),
          snapshotHashSha256: 'c'.repeat(64),
        },
      ],
    });

    const res1 = output.qualityClassifications.find((q) => q.sourceId === 'src-irish-1')!;
    expect(res1.trustTier).toBe('PRIMARY_OFFICIAL');
    expect(res1.domainVerification).toBe('OFFICIAL_DOMAIN');

    const res2 = output.qualityClassifications.find((q) => q.sourceId === 'src-irish-2')!;
    expect(res2.trustTier).toBe('PRIMARY_OFFICIAL');
    expect(res2.domainVerification).toBe('OFFICIAL_DOMAIN');

    const res3 = output.qualityClassifications.find((q) => q.sourceId === 'src-gov-ie')!;
    expect(res3.trustTier).toBe('PRIMARY_OFFICIAL');
    expect(res3.domainVerification).toBe('OFFICIAL_DOMAIN');
  });

  // Test 9: Valid material omission with candidate ID citation (CRYPTOGRAPHICALLY_VERIFIED, MISLEADING_OMISSION)
  it('9. Valid material omission citing candidate ID is cryptographically verified and yields MISLEADING_OMISSION', async () => {
    const snapshotText =
      'Official Board of Trade inquiry findings: The 20 lifeboats provided accommodations for only 1,178 individuals aboard the vessel.';
    const sourceId = crypto.randomUUID();
    const source: EvidenceSource = {
      id: sourceId,
      url: 'https://nationalarchives.gov.uk/titanic-inquiry',
      title: 'National Archives',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256(snapshotText),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: true,
    };

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        const match = prompt.match(/ID: (C1_\d+)/) || prompt.match(/Candidate ID: ([a-f0-9_]+)/i);
        const cId = match ? match[1]! : 'C1_1';
        return {
          proposedFraming: 'MISLEADING_OMISSION',
          materialImplication: 'Omits that lifeboat accommodation was severely insufficient.',
          hasMaterialOmission: true,
          missingContext: 'The 20 lifeboats provided accommodations for only 1,178 individuals.',
          quoteSupportsMissingContext: true,
          isMaterialToStatement: true,
          explanation: 'The inquiry confirmed lifeboats held only 1,178 people.',
          citations: [
            {
              candidateId: cId,
              sourceId,
              exactQuote:
                'The 20 lifeboats provided accommodations for only 1,178 individuals aboard the vessel.',
            },
          ],
        };
      },
    });

    const stage = new StatementFramingStage(mockLLM, new Map([[sourceId, snapshotText]]));
    const claim: AtomicClaim = {
      id: crypto.randomUUID(),
      documentId: crypto.randomUUID(),
      claimText: 'The Titanic carried 20 lifeboats.',
      factualStatus: 'FACTUALLY_ACCURATE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const { assessment } = await stage.executeStage({
      statement: 'The Titanic carried 20 lifeboats.',
      claims: [claim],
      sources: [source],
      comparisons: [],
      verifications: [],
    });

    expect(assessment.framingClassification).toBe('MISLEADING_OMISSION');
    expect(assessment.evidenceOutcome).toBe('CRYPTOGRAPHICALLY_VERIFIED');
    expect(assessment.isVerified).toBe(true);
    expect(assessment.verifiedSpans).toHaveLength(1);
    expect(assessment.verifiedSpans[0]!.exactText).toContain(
      'The 20 lifeboats provided accommodations for only 1,178 individuals aboard the vessel.',
    );
  });

  // Test 10: Unsupported materiality despite valid quotation (SEMANTIC_SUPPORT_UNVERIFIED, UNDETERMINED)
  it('10. Valid verbatim quote that does not substantiate materiality fails closed to UNDETERMINED', async () => {
    const snapshotText =
      'The Titanic carried four collapsible lifeboats alongside sixteen wooden cutters.';
    const sourceId = crypto.randomUUID();
    const source: EvidenceSource = {
      id: sourceId,
      url: 'https://nationalarchives.gov.uk/inquiry',
      title: 'Inquiry',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256(snapshotText),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: true,
    };

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'MISLEADING_OMISSION',
        materialImplication: 'Implies wood type difference.',
        hasMaterialOmission: true,
        missingContext: 'Four were collapsible lifeboats.',
        quoteSupportsMissingContext: false, // Model identifies quote does not support material alteration
        isMaterialToStatement: false,
        explanation:
          'Collapsible versus wooden cutter construction is ordinary brevity, not a misleading omission.',
        citations: [
          {
            sourceId,
            candidateId: 'C1_1',
            exactQuote:
              'The Titanic carried four collapsible lifeboats alongside sixteen wooden cutters.',
          },
        ],
      }),
    });

    const stage = new StatementFramingStage(mockLLM, new Map([[sourceId, snapshotText]]));
    const claim: AtomicClaim = {
      id: crypto.randomUUID(),
      documentId: crypto.randomUUID(),
      claimText: 'The Titanic carried 20 lifeboats.',
      factualStatus: 'FACTUALLY_ACCURATE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const { assessment } = await stage.executeStage({
      statement: 'The Titanic carried 20 lifeboats.',
      claims: [claim],
      sources: [source],
      comparisons: [],
      verifications: [],
    });

    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('SEMANTIC_SUPPORT_UNVERIFIED');
    expect(assessment.isVerified).toBe(false);
  });

  // Test 11: Accurate statement without material omission (ACCURATELY_FRAMED, NO_OMISSION_OBSERVED)
  it('11. Statement evaluated as accurate without omission yields ACCURATELY_FRAMED and NO_OMISSION_OBSERVED', async () => {
    const snapshotText =
      'The Apollo 11 lunar module Eagle touched down on the Moon on July 20, 1969 at 20:17 UTC.';
    const sourceId = crypto.randomUUID();
    const source: EvidenceSource = {
      id: sourceId,
      url: 'https://nasa.gov/apollo11',
      title: 'NASA Apollo 11 Mission Overview',
      retrievedAt: new Date().toISOString(),
      snapshotHashSha256: computeSha256(snapshotText),
      origin: 'EXTERNAL_UNTRUSTED',
      trustTier: 'PRIMARY_OFFICIAL',
      isContextual: true,
    };

    const mockLLM = new MockLLMProvider({
      structuredHandler: () => ({
        proposedFraming: 'ACCURATELY_FRAMED',
        materialImplication: 'The landing time and date are conveyed accurately without omission.',
        hasMaterialOmission: false,
        explanation:
          'The statement accurately presents all essential details without distorting context.',
      }),
    });

    const stage = new StatementFramingStage(mockLLM, new Map([[sourceId, snapshotText]]));
    const claim: AtomicClaim = {
      id: crypto.randomUUID(),
      documentId: crypto.randomUUID(),
      claimText: 'Apollo 11 landed on the Moon on July 20, 1969.',
      factualStatus: 'FACTUALLY_ACCURATE',
      framingStatus: 'UNDETERMINED',
      origin: 'USER_INPUT',
    };

    const { assessment } = await stage.executeStage({
      statement: 'Apollo 11 landed on the Moon on July 20, 1969.',
      claims: [claim],
      sources: [source],
      comparisons: [],
      verifications: [],
    });

    expect(assessment.framingClassification).toBe('ACCURATELY_FRAMED');
    expect(assessment.evidenceOutcome).toBe('NO_OMISSION_OBSERVED');
    expect(assessment.isVerified).toBe(false);
    expect(assessment.materialImplication).toContain('accurately');
  });

  // Test 12: Factual verdict invariance (claims factualStatus unchanged by framing)
  it('12. End-to-end pipeline preserves atomic claim FACTUALLY_ACCURATE status regardless of framing outcome', async () => {
    const statement = 'The Titanic was equipped with 20 lifeboats.';
    const source1Url = 'https://nationalarchives.gov.uk/inquiry-regulations';
    const source1Text =
      'Official Board of Trade records confirm the Titanic carried 20 lifeboats, exceeding the 1894 regulations requiring 16 boats.';
    const source1Hash = computeSha256(source1Text);

    const source2Url = 'https://nationalarchives.gov.uk/inquiry-manifest';
    const source2Text =
      'Board of Trade manifests confirm the 20 lifeboats had capacity for only 1,178 of the 2,224 passengers and crew aboard.';
    const source2Hash = computeSha256(source2Text);

    const mockLLM = new MockLLMProvider({
      structuredHandler: (prompt: string) => {
        // Claim extraction
        if (
          prompt.includes('extract atomic, verifiable factual claims') ||
          prompt.includes('atomic factual claims')
        ) {
          return {
            claims: [{ claimText: statement, quoteInInput: statement }],
          };
        }
        // Claim comparison
        if (
          prompt.includes('forensic evidence comparison agent') ||
          prompt.includes('COMPARE CLAIM TO SOURCE')
        ) {
          if (prompt.includes('inquiry-manifest') || prompt.includes('manifests confirm')) {
            return {
              comparisonStatus: 'VERIFIED',
              semanticStance: 'SUPPORTS',
              stance: 'SUPPORTS',
              relevance: 'DIRECTLY_RELEVANT',
              entityAlignment: 'EXACT_MATCH',
              predicateRelation: 'EQUIVALENT',
              temporalAlignment: 'EXACT_OR_CONTAINED',
              modality: 'FACTUAL_HISTORICAL',
              evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
              contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
              matchedSentenceInSource:
                'Board of Trade manifests confirm the 20 lifeboats had capacity for only 1,178',
              proposedQuote:
                'Board of Trade manifests confirm the 20 lifeboats had capacity for only 1,178',
              divergenceNotes: 'Manifest confirms lifeboat capacity context.',
              quoteSupportsVerdict: true,
              quoteSubstantiatesStance: true,
            };
          }
          return {
            comparisonStatus: 'VERIFIED',
            semanticStance: 'SUPPORTS',
            stance: 'SUPPORTS',
            relevance: 'DIRECTLY_RELEVANT',
            entityAlignment: 'EXACT_MATCH',
            predicateRelation: 'EQUIVALENT',
            temporalAlignment: 'EXACT_OR_CONTAINED',
            modality: 'FACTUAL_HISTORICAL',
            evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
            contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
            matchedSentenceInSource:
              'Official Board of Trade records confirm the Titanic carried 20 lifeboats',
            proposedQuote:
              'Official Board of Trade records confirm the Titanic carried 20 lifeboats',
            divergenceNotes: 'Verified fact.',
            quoteSupportsVerdict: true,
            quoteSubstantiatesStance: true,
          };
        }
        // Contextual search queries
        if (prompt.includes('investigative search strategist')) {
          return {
            queries: ['titanic total passenger capacity lifeboats'],
          };
        }
        // Document-level framing synthesis
        if (
          prompt.includes('epistemological framing analyst') ||
          prompt.includes('Statement Framing Synthesis')
        ) {
          const idMatch =
            /\[SOURCE [^:]+: id=([a-f0-9-]+)[^\]]*inquiry-manifest/i.exec(prompt) ||
            /id=([a-f0-9-]+)/i.exec(prompt);
          const manifestSourceId = idMatch ? idMatch[1] : 'src-2';
          return {
            proposedFraming: 'MISLEADING_OMISSION',
            materialImplication: 'Implies sufficient lifeboat provision for all aboard.',
            hasMaterialOmission: true,
            missingContext:
              'The 20 lifeboats had capacity for only 1,178 of the 2,224 persons aboard.',
            quoteSupportsMissingContext: true,
            isMaterialToStatement: true,
            explanation: 'While Titanic carried 20 lifeboats, total capacity was only 1,178.',
            citations: [
              {
                sourceId: manifestSourceId,
                exactQuote:
                  'the 20 lifeboats had capacity for only 1,178 of the 2,224 passengers and crew aboard',
              },
            ],
          };
        }
        return {};
      },
    });

    const searchProvider = new MockSearchProvider({
      defaultResults: [
        {
          url: source1Url,
          title: 'British Board of Trade Regulations',
          snippet: 'Titanic carried 20 lifeboats exceeding regulations.',
        },
        {
          url: source2Url,
          title: 'British Board of Trade Passenger Manifest',
          snippet: 'Lifeboats had capacity for only 1,178 passengers.',
        },
      ],
    });

    const fetchProvider = new MockContentFetchProvider({
      urlMap: {
        [source1Url]: {
          url: source1Url,
          body: source1Text,
          sha256: source1Hash,
          retrievedAt: new Date().toISOString(),
        },
        [source2Url]: {
          url: source2Url,
          body: source2Text,
          sha256: source2Hash,
          retrievedAt: new Date().toISOString(),
        },
      },
    });

    const pipeline = new InvestigationPipeline({
      llmProvider: mockLLM,
      searchProvider,
      fetchProvider,
    });
    const result = await pipeline.runInvestigation(statement);

    // Verify atomic claim factualStatus is FACTUALLY_ACCURATE and NEVER overridden by framing
    expect(result.report.claims).toHaveLength(1);
    expect(result.report.claims[0]!.factualStatus).toBe('FACTUALLY_ACCURATE');

    // Verify statement-framing assessment is present
    expect(result.report.statementFraming).toBeDefined();
    expect(result.report.statementFraming?.framingClassification).toBeDefined();
  });
});
