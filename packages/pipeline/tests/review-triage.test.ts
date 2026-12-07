import { describe, expect, it } from 'vitest';
import { DEFAULT_REVIEW_LIMITS, reviewTriageReservation } from '@ghostwriter/core';
import { GeminiProviderError, MockLLMProvider } from '@ghostwriter/providers';
import { computeSha256 } from '@ghostwriter/verification';
import {
  ReviewTriageStage,
  prioritizeClaim,
  segmentScope,
  type ReviewBlockInput,
} from '../src/review/triage';

function extraction(prompt: string) {
  const m = /<<UNTRUSTED:INPUT_TEXT:[^>]+>>\n?([\s\S]*?)\n?<<END_UNTRUSTED:INPUT_TEXT/.exec(prompt);
  const sentences = (m?.[1] ?? '')
    .split(/(?<=[.!?])\s+|\n\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3);
  return { claims: sentences.map((s) => ({ claimText: s, quoteInInput: s })) };
}

/** Paragraph blocks over the joined text, as the scope builder lays them out. */
function blocksOf(paragraphs: string[]): { text: string; blocks: ReviewBlockInput[] } {
  const blocks: ReviewBlockInput[] = [];
  let text = '';
  paragraphs.forEach((p, i) => {
    if (i > 0) text += '\n\n';
    blocks.push({
      blockId: `b${i}`,
      scopeStart: text.length,
      scopeEnd: text.length + p.length,
      heading: false,
      lowConfidenceRanges: [],
    });
    text += p;
  });
  return { text, blocks };
}

const draftMeta = (text: string) => ({
  kind: 'TEXT' as const,
  textSha256: computeSha256(text),
  scopeSha256: computeSha256(text),
  selectedChars: text.length,
  totalChars: text.length,
  excludedBlockCount: 0,
  artifactVerification: 'NOT_AVAILABLE',
});

async function triage(
  paragraphs: string[],
  handler: (p: string) => Promise<unknown>,
  limits = DEFAULT_REVIEW_LIMITS,
  signal?: AbortSignal,
) {
  const { text, blocks } = blocksOf(paragraphs);
  const prompts: string[] = [];
  const llm = new MockLLMProvider({
    structuredHandler: async (p: string) => {
      prompts.push(p);
      return handler(p);
    },
  });
  const out = await new ReviewTriageStage({
    llmProvider: llm,
    ...(signal ? { signal } : {}),
  }).execute({
    reviewId: '00000000-0000-4000-8000-000000000010',
    scopeText: text,
    blocks,
    draft: draftMeta(text),
    limits,
  });
  return { ...out, text, prompts };
}

// Paragraphs of about 1,200 characters each: 13 of them is about 16,000 characters.
const para = (i: number) =>
  `Section ${i} of the report says the Halvard plant employed ${100 + i} people in 2024. ` +
  'The surrounding text explains the background in plain words without further assertions '
    .repeat(13)
    .trim() +
  '.';

describe('Editorial Review triage', () => {
  it('segments a long draft at block boundaries, covering every character exactly once', () => {
    const { text, blocks } = blocksOf(Array.from({ length: 13 }, (_, i) => para(i)));
    expect(text.length).toBeGreaterThan(15000);
    const segs = segmentScope(text, blocks, 5000);
    expect(segs.length).toBeGreaterThanOrEqual(4);
    expect(segs[0]!.start).toBe(0);
    expect(segs[segs.length - 1]!.end).toBe(text.length);
    for (let i = 1; i < segs.length; i++) expect(segs[i]!.start).toBe(segs[i - 1]!.end);
    for (const s of segs) {
      expect(s.end - s.start).toBeLessThanOrEqual(5000);
      // Cut at a block end, never inside a paragraph.
      expect(s.end === text.length || blocks.some((b) => b.scopeEnd === s.end)).toBe(true);
    }
  });

  it('splits a single block longer than a segment after a sentence, without losing text', () => {
    const one = 'The council met again. '.repeat(400).trim();
    const { text, blocks } = blocksOf([one]);
    const segs = segmentScope(text, blocks, 5000);
    expect(segs.map((s) => text.slice(s.start, s.end)).join('')).toBe(text);
    for (const s of segs.slice(0, -1)) expect(text[s.end - 1]).toBe('.');
  });

  it('extracts once per segment and keeps verified draft offsets across segments', async () => {
    const paragraphs = Array.from({ length: 13 }, (_, i) => para(i));
    const r = await triage(paragraphs, async (p) => extraction(p));
    expect(r.prompts).toHaveLength(r.report.segments.length);
    expect(r.report.segments.length).toBeLessThanOrEqual(
      reviewTriageReservation(DEFAULT_REVIEW_LIMITS) - 1,
    );
    expect(r.report.status).toBe('COMPLETED');
    for (const c of r.report.claims) {
      expect(c.span).toBeDefined();
      expect(r.text.slice(c.span!.scopeStart, c.span!.scopeEnd)).toBe(c.span!.quote);
      expect(c.span!.quoteSha256).toBe(computeSha256(c.span!.quote));
      const seg = r.report.segments[c.segmentIndex]!;
      expect(c.span!.scopeStart).toBeGreaterThanOrEqual(seg.scopeStart);
      expect(c.regions[0]!.blockId).toMatch(/^b\d+$/);
    }
    // Later-segment claims are located in the later paragraphs, not the first.
    const last = r.report.claims.find((c) => c.text.startsWith('Section 12'))!;
    expect(last.regions[0]!.blockId).toBe('b12');
  });

  it('caps listed claims with disclosure and suggests at most the selection cap', async () => {
    const paragraphs = Array.from({ length: 13 }, (_, i) => para(i));
    const r = await triage(paragraphs, async (p) => extraction(p), {
      ...DEFAULT_REVIEW_LIMITS,
      maxClaims: 10,
      maxSelectedClaims: 4,
    });
    expect(r.report.claims).toHaveLength(10);
    expect(r.report.coverage.claimsOmittedByLimit).toBeGreaterThan(0);
    expect(r.report.status).toBe('PARTIAL');
    expect(r.report.coverage.complete).toBe(false);
    expect(r.report.coverage.limitations.join(' ')).toMatch(/beyond the limit of 10/);
    expect(r.report.claims.filter((c) => c.suggestedForCheck)).toHaveLength(4);
  });

  it('discloses a failed segment, never uses the whole-text fallback, and marks it partial', async () => {
    const paragraphs = Array.from({ length: 13 }, (_, i) => para(i));
    let n = 0;
    const r = await triage(paragraphs, async (p) => {
      n++;
      if (n === 2) throw new GeminiProviderError('503 Service Unavailable', 503, true);
      if (n === 3) return { claims: [] };
      return extraction(p);
    });
    expect(r.report.status).toBe('PARTIAL');
    expect(r.report.segments[1]!.extraction).toBe('FAILED');
    expect(r.report.segments[2]!.claimsExtracted).toBe(0);
    const s1 = r.report.segments[1]!;
    expect(r.report.claims.some((c) => c.segmentIndex === 1)).toBe(false);
    // No claim equals a whole segment (the extraction stage's fallback).
    for (const s of r.report.segments) {
      const whole = r.text.slice(s.scopeStart, s.scopeEnd).trim();
      expect(r.report.claims.some((c) => c.text === whole)).toBe(false);
    }
    expect(r.report.coverage.limitations.join(' ')).toContain(
      `Characters ${s1.scopeStart + 1}–${s1.scopeEnd}`,
    );
  });

  it('stops on cancellation and reports unrun segments', async () => {
    const controller = new AbortController();
    const paragraphs = Array.from({ length: 13 }, (_, i) => para(i));
    const r = await triage(
      paragraphs,
      async (p) => {
        controller.abort('CANCELLED');
        return extraction(p);
      },
      DEFAULT_REVIEW_LIMITS,
      controller.signal,
    );
    expect(r.cancelled).toBe(true);
    expect(r.prompts).toHaveLength(1);
    expect(r.report.segments.slice(1).every((s) => s.extraction === 'NOT_RUN')).toBe(true);
    expect(r.report.coverage.complete).toBe(false);
  });

  it('prioritizes with explainable criteria and never suggests non-factual or unlocated claims', () => {
    const now = new Date('2026-12-07T00:00:00Z');
    const stat = prioritizeClaim(
      'Unemployment fell by 40% after the plant closed, the largest drop on record.',
      'Unemployment fell by 40% after the plant closed, the largest drop on record.',
      true,
      false,
      now,
    );
    expect(stat.reasons).toEqual(
      expect.arrayContaining(['STATISTIC', 'COMPARATIVE_OR_SUPERLATIVE']),
    );
    expect(stat.score).toBeGreaterThanOrEqual(5);
    // An opinion that contains a statistic still scores 0: it is not a factual assertion.
    const opinionText = 'I think 40% of the Halvard budget is wasted.';
    const opinion = prioritizeClaim(opinionText, opinionText, true, false, now);
    expect(opinion.score).toBe(0);
    expect(opinion.reasons).toContain('NOT_A_FACTUAL_ASSERTION');
    const unlocated = prioritizeClaim(
      'Exports rose 12% in 2024.',
      'Exports rose 12% in 2024.',
      false,
      false,
      now,
    );
    expect(unlocated.score).toBe(0);
    expect(unlocated.reasons).toContain('WORDING_NOT_LOCATED');
  });
});
