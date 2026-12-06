import {
  COMPARISON_FIXTURES_V2,
  E2E_CASES_V2,
  FRAMING_FIXTURES_V2,
} from '../../packages/evaluation/src';
import { selectPassages } from '../../packages/pipeline/src/passage-selector';
import { extractRelevantExcerpt } from '../../packages/pipeline/src/stages/claim-source-comparison';

/**
 * Deterministic retention check for passage selection. No model is involved. For every labelled
 * source, it asks whether the text a correct answer must see survives selection: the gold
 * quotation (supporting or contradicting), the labelled omitted context, and qualifier words next
 * to a figure. It compares bounded selection with the full-excerpt mode used in production.
 */

export interface RetentionRow {
  id: string;
  kind: 'GOLD_QUOTE' | 'OMITTED_CONTEXT' | 'QUALIFIER';
  stance?: string;
  bodyChars: number;
  inFull: boolean;
  inBounded: boolean;
  /** Span offsets in the original snapshot (UTF-16), and whether the bounded passages contain them. */
  span: { start: number; end: number };
}

const QUALIFIER_WORDS =
  /\b(excludes?|excluding|estimate|provisional|approximately|about|not a full count|reportedly|uncertain|before its|correction)\b/i;

function inSelection(
  passages: Array<{ start: number; end: number }>,
  start: number,
  end: number,
): boolean {
  return passages.some((p) => p.start <= start && p.end >= end);
}

export function retentionRows(maxChars = 6000): RetentionRow[] {
  const rows: RetentionRow[] = [];
  const check = (
    id: string,
    claim: string,
    body: string,
    needle: string,
    kind: RetentionRow['kind'],
    stance?: string,
  ) => {
    const start = body.indexOf(needle);
    if (start < 0) return;
    const end = start + needle.length;
    const full = extractRelevantExcerpt(body, claim, 25000);
    const bounded = selectPassages(body, claim, { maxChars });
    rows.push({
      id,
      kind,
      stance,
      bodyChars: body.length,
      inFull: full.includes(needle),
      inBounded: inSelection(bounded.passages, start, end),
      span: { start, end },
    });
  };
  for (const c of [...E2E_CASES_V2, ...FRAMING_FIXTURES_V2]) {
    for (const s of c.sources) {
      if (s.goldQuote) check(c.id, c.statement, s.body, s.goldQuote, 'GOLD_QUOTE', s.goldStance);
      if (s.goldOmission) {
        // The omitted context is a sentence in the body after the evidence repair, or a separate source.
        const sentence = s.body
          .split(/(?<=\.)\s+/)
          .find(
            (x) =>
              s.goldOmission &&
              x.includes(s.goldOmission.omittedContext.split(' ').slice(0, 4).join(' ')),
          );
        if (sentence) check(c.id, c.statement, s.body, sentence, 'OMITTED_CONTEXT');
      }
      const qual = s.body.split(/(?<=\.)\s+/).find((x) => QUALIFIER_WORDS.test(x) && /\d/.test(x));
      if (qual && s.body.length > maxChars) check(c.id, c.statement, s.body, qual, 'QUALIFIER');
    }
  }
  for (const f of COMPARISON_FIXTURES_V2) {
    if (f.goldQuote) check(f.id, f.claim, f.sourceBody, f.goldQuote, 'GOLD_QUOTE', f.goldStance);
  }
  return rows;
}

export function summarizeRetention(rows: RetentionRow[]) {
  const long = rows.filter((r) => r.bodyChars > 6000);
  const by = (xs: RetentionRow[], k: 'inFull' | 'inBounded') =>
    `${xs.filter((x) => x[k]).length}/${xs.length}`;
  const contra = long.filter((r) => r.stance === 'CONTRADICTS');
  return {
    allSources: { n: rows.length, full: by(rows, 'inFull'), bounded: by(rows, 'inBounded') },
    longSources: { n: long.length, full: by(long, 'inFull'), bounded: by(long, 'inBounded') },
    longContradicting: {
      n: contra.length,
      full: by(contra, 'inFull'),
      bounded: by(contra, 'inBounded'),
    },
    longQualifiers: {
      full: by(
        long.filter((r) => r.kind === 'QUALIFIER'),
        'inFull',
      ),
      bounded: by(
        long.filter((r) => r.kind === 'QUALIFIER'),
        'inBounded',
      ),
    },
    missedInBounded: rows.filter((r) => !r.inBounded).map((r) => `${r.id}:${r.kind}`),
    missedInFull: rows.filter((r) => !r.inFull).map((r) => `${r.id}:${r.kind}`),
  };
}
