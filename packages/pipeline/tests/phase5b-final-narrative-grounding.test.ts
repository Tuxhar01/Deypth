import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { AtomicClaim, EvidenceSource } from '@ghostwriter/core';
import { MockLLMProvider } from '@ghostwriter/providers';
import { StatementFramingStage } from '../src/stages/statement-framing';
import { classifySentence, groundNarrative } from '../src/narrative-grounding';

/**
 * Phase 5B final: evidence-linked framing narratives. The generic defect observed live: a verified
 * framing finding whose explanation added a figure no verified passage states. The scenario below
 * is a different, synthetic subject so that nothing is tuned to the observed case.
 */
const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');
const STATEMENT = 'The flood officially displaced only 40 households.';
const CONTEXT =
  'Survey results\nThe regional survey found that 1,250 households lost access to drinking water for more than a month.';

function setup() {
  const claimId = crypto.randomUUID();
  const sourceId = crypto.randomUUID();
  const claim: AtomicClaim = {
    id: claimId,
    documentId: crypto.randomUUID(),
    claimText: STATEMENT,
    factualStatus: 'FACTUALLY_ACCURATE',
    framingStatus: 'ACCURATELY_FRAMED',
    origin: 'USER_INPUT',
  };
  const source: EvidenceSource = {
    id: sourceId,
    url: 'https://www.water.example.gov/survey',
    title: 'Regional survey',
    retrievedAt: new Date().toISOString(),
    snapshotHashSha256: sha(CONTEXT),
    origin: 'EXTERNAL_UNTRUSTED',
    trustTier: 'PRIMARY_OFFICIAL',
    isContextual: true,
  };
  return { claim, source, snapshots: new Map([[sourceId, CONTEXT]]) };
}

function model(sourceId: string, fields: Record<string, unknown>) {
  return new MockLLMProvider({
    structuredHandler: (prompt: string) => {
      const candidateId = /\[Candidate Passage: (C\w+)\]/.exec(prompt)?.[1] ?? 'C1_1';
      return {
        proposedFraming: 'MISLEADING_OMISSION',
        hasMaterialOmission: true,
        quoteSupportsMissingContext: true,
        isMaterialToStatement: true,
        citations: [{ sourceId, candidateId }],
        ...fields,
      };
    },
  });
}

async function run(fields: Record<string, unknown>) {
  const s = setup();
  const stage = new StatementFramingStage(model(s.source.id, fields), s.snapshots);
  const { assessment } = await stage.executeStage({
    statement: STATEMENT,
    claims: [s.claim],
    sources: [s.source],
    comparisons: [],
    verifications: [],
  });
  return assessment;
}

describe('Phase 5B final: evidence-linked framing narrative', () => {
  it('removes an unsupported figure from a verified finding and keeps the supported context', async () => {
    const a = await run({
      materialImplication: 'The statement implies the flood had little impact.',
      missingContext:
        'The regional survey found that 1,250 households lost access to drinking water for more than a month.',
      explanation:
        'The statement omits that 1,250 households lost drinking water. Officials expect tens of thousands of long-term health claims.',
    });
    expect(a.evidenceOutcome).toBe('CRYPTOGRAPHICALLY_VERIFIED');
    expect(a.explanation).toContain('1,250 households');
    expect(a.explanation).not.toContain('tens of thousands');
    expect(a.unsupportedAssertionsRemoved).toBe(1);
    const removed = a.narrativeSegments!.filter((s) => s.kind === 'UNVERIFIED');
    expect(removed.map((s) => s.text)).toEqual([
      'Officials expect tens of thousands of long-term health claims.',
    ]);
    const verified = a.narrativeSegments!.filter((s) => s.kind === 'VERIFIED_CONTEXT');
    expect(verified.length).toBeGreaterThan(0);
    expect(verified.every((s) => s.spanIds.length > 0)).toBe(true);
  });

  it('fails closed when the omitted context itself is not stated by verified evidence', async () => {
    const a = await run({
      materialImplication: 'The statement implies the flood had little impact.',
      missingContext: 'About 9,000 people were later treated for waterborne illness.',
      explanation: 'The statement omits the illness toll.',
    });
    expect(a.framingClassification).toBe('UNDETERMINED');
    expect(a.evidenceOutcome).toBe('SEMANTIC_SUPPORT_UNVERIFIED');
    expect(a.missingContext ?? '').not.toContain('9,000');
  });

  it('does not let an unsupported magnitude survive in a non-finding narrative either', async () => {
    const a = await run({
      proposedFraming: 'UNDETERMINED',
      hasMaterialOmission: false,
      materialImplication: 'Unclear.',
      missingContext: 'Millions of residents were affected downstream.',
      explanation: 'Evidence is insufficient to decide.',
    });
    expect(a.framingClassification).toBe('UNDETERMINED');
    expect(a.missingContext ?? '').not.toContain('Millions');
  });
});

describe('Phase 5B final: sentence classification', () => {
  const ctx = {
    spans: [{ spanId: 'v1', exactText: CONTEXT }],
    statement: STATEMENT,
    claimTexts: [STATEMENT],
  };
  it('links a factual sentence to the span that states its figures', () => {
    expect(
      classifySentence('In total 1,250 households lost access to drinking water.', ctx),
    ).toEqual({ kind: 'VERIFIED_CONTEXT', spanIds: ['v1'] });
  });
  it('accepts a rounded restatement of a verified figure', () => {
    expect(
      classifySentence(
        'About 1,250 households lost access to drinking water for over a month.',
        ctx,
      ).kind,
    ).toBe('VERIFIED_CONTEXT');
  });
  it('labels a reading of the statement as interpretation', () => {
    expect(
      classifySentence(
        'The statement implies the flood was minor by citing only 40 households.',
        ctx,
      ).kind,
    ).toBe('INTERPRETATION');
  });
  it('rejects new facts and unsupported magnitudes', () => {
    expect(classifySentence('The flood destroyed 300 bridges.', ctx).kind).toBe('UNVERIFIED');
    expect(classifySentence('Thousands of livestock drowned in the valley.', ctx).kind).toBe(
      'UNVERIFIED',
    );
  });
  it('a magnitude word is supported by an evidence figure of that order, not by a smaller one', () => {
    const spans = [
      {
        spanId: 'w',
        exactText: 'Up to 4,000 households could eventually lose access to drinking water.',
      },
    ];
    expect(
      classifySentence('Thousands of households could lose access to drinking water.', {
        ...ctx,
        spans,
      }).kind,
    ).toBe('VERIFIED_CONTEXT');
    // 1,250 is not "thousands" (at least two thousand).
    expect(
      classifySentence('Thousands of households lost access to drinking water.', ctx).kind,
    ).toBe('UNVERIFIED');
  });

  it('groundNarrative keeps only supported and interpretive sentences', () => {
    const g = groundNarrative(
      'explanation',
      'The statement implies a minor event. The flood destroyed 300 bridges.',
      ctx,
    );
    expect(g.text).toBe('The statement implies a minor event.');
    expect(g.removed).toBe(1);
  });
});
