import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type {
  AtomicClaim,
  ClaimSourceComparison,
  DeterministicVerificationRecord,
  EvidenceSource,
} from '@ghostwriter/core';
import { MockLLMProvider } from '@ghostwriter/providers';
import {
  StatementFramingStage,
  spanAddsContextBeyondStatement,
} from '../src/stages/statement-framing';

/**
 * Phase 5B.2 regression. In live qualification the incumbent model reported EXAGGERATED_MAGNITUDE
 * for a complete statement ("rose from 2 cases to 6 cases in a district of 90,000 people") and
 * cited the supporting source sentence, which repeats the statement. That span cannot be omitted
 * context, so the finding must not verify.
 */
const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');
const STATEMENT =
  'Reported burglaries rose from 2 cases to 6 cases in a district of 90,000 people.';
const SAME = 'Burglaries rose from 2 cases to 6 cases in a district of 90,000 people.';
const EXTRA = 'The three-year average was 9 cases per quarter.';

function setup(sourceText: string) {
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
    url: 'https://www.police.example.gov/burglary-q3',
    title: 'District burglary figures',
    retrievedAt: new Date().toISOString(),
    snapshotHashSha256: sha(sourceText),
    origin: 'EXTERNAL_UNTRUSTED',
    trustTier: 'PRIMARY_OFFICIAL',
    isContextual: false,
  };
  const start = sourceText.indexOf(SAME);
  const comparison: ClaimSourceComparison = {
    id: crypto.randomUUID(),
    claimId,
    sourceId,
    matchedSpans: [
      {
        id: crypto.randomUUID(),
        sourceId,
        exactText: SAME,
        startOffset: start,
        endOffset: start + SAME.length,
        spanHashSha256: sha(SAME),
      },
    ],
    omittedOriginalSpans: [],
    divergenceNotes: 'Supports.',
    comparisonStatus: 'VERIFIED',
    semanticStance: 'SUPPORTS',
    origin: 'MODEL_GENERATED',
  };
  const verification: DeterministicVerificationRecord = {
    id: crypto.randomUUID(),
    spanId: comparison.matchedSpans[0]!.id,
    sourceId,
    snapshotHashSha256: source.snapshotHashSha256,
    expectedHashSha256: source.snapshotHashSha256,
    status: 'EXACT_MATCH_VERIFIED',
    matchType: 'EXACT',
    verifiedAt: new Date().toISOString(),
    auditLog: 'Verified.',
  };
  return { claim, source, comparison, verification, snapshots: new Map([[sourceId, sourceText]]) };
}

function modelCiting(sourceId: string, quote: string) {
  return new MockLLMProvider({
    structuredHandler: () => ({
      proposedFraming: 'EXAGGERATED_MAGNITUDE',
      materialImplication: 'Implies a dramatic rise in burglaries.',
      hasMaterialOmission: true,
      // Phase 5B final: the omitted context must be stated by the cited evidence.
      missingContext: 'The three-year average was 9 cases per quarter.',
      quoteSupportsMissingContext: true,
      isMaterialToStatement: true,
      explanation: 'A tripling from a small base exaggerates the change.',
      citations: [{ sourceId, candidateId: 'C1_1', exactQuote: quote }],
    }),
  });
}

describe('Phase 5B.2: framing evidence must add context beyond the statement', () => {
  it('helper: a span whose words and numbers all appear in the statement adds nothing', () => {
    expect(spanAddsContextBeyondStatement(SAME, STATEMENT)).toBe(false);
    expect(spanAddsContextBeyondStatement(EXTRA, STATEMENT)).toBe(true);
    // A different number is new context.
    expect(spanAddsContextBeyondStatement('rose from 2 cases to 7 cases', STATEMENT)).toBe(true);
  });

  it('a finding that cites only a restatement of the statement does not verify', async () => {
    const s = setup(SAME);
    const stage = new StatementFramingStage(modelCiting(s.source.id, SAME), s.snapshots);
    const { assessment } = await stage.executeStage({
      statement: STATEMENT,
      claims: [s.claim],
      sources: [s.source],
      comparisons: [s.comparison],
      verifications: [s.verification],
    });
    expect(assessment.framingClassification).toBe('UNDETERMINED');
    expect(assessment.evidenceOutcome).toBe('SEMANTIC_SUPPORT_UNVERIFIED');
    expect(assessment.isVerified).toBe(false);
  });

  it('control: the same finding citing genuinely additional context still verifies', async () => {
    const text = `${SAME} ${EXTRA}`;
    const s = setup(text);
    const stage = new StatementFramingStage(modelCiting(s.source.id, EXTRA), s.snapshots);
    const { assessment } = await stage.executeStage({
      statement: STATEMENT,
      claims: [s.claim],
      sources: [s.source],
      comparisons: [s.comparison],
      verifications: [s.verification],
    });
    expect(assessment.evidenceOutcome).toBe('CRYPTOGRAPHICALLY_VERIFIED');
    expect(assessment.verifiedSpans.map((v) => v.exactText)).toEqual([EXTRA]);
  });
});
