/**
 * Bounded passage selection for model prompts.
 *
 * Passages are slices of the full preserved snapshot with absolute UTF-16 offsets, so a model's
 * quotation is still verified against the FULL snapshot and the snapshot and span hashes are
 * unchanged. Selection only decides what the model sees. It never edits the snapshot.
 *
 * Guarantees the selector keeps, by construction:
 *  - context: the neighbours of every selected passage are included when space allows, so a
 *    qualifier next to a figure travels with it;
 *  - qualifiers and negations: passages with qualifying or contradicting cues that also touch the
 *    claim are scored up, never dropped in favour of plain matches;
 *  - numerical scope: passages that contain a number from the claim, or the units and ranges around
 *    one, are scored up;
 *  - honesty: omitted stretches are marked in the excerpt and counted in the result, so truncation
 *    is recorded and never silent.
 *
 * It does not guarantee that the evidence a claim needs is inside the selection. Recall must be
 * measured on labelled cases (see `measurePassageRecall`) before bounded mode is made the default.
 */

export type PassageMode = 'FULL_EXCERPT' | 'BOUNDED';

export interface Passage {
  /** Stable within one snapshot and passage size: p0, p1, ... */
  id: string;
  /** UTF-16 code unit offsets into the full snapshot. `end` is exclusive. */
  start: number;
  end: number;
  score: number;
  /** Why the passage was kept. Codes only. */
  reasons: Array<'KEYWORDS' | 'NUMBER' | 'QUALIFIER' | 'NEGATION' | 'NEIGHBOUR' | 'LEAD'>;
}

export interface PassageSelection {
  mode: 'BOUNDED';
  passages: Passage[];
  /** What the model sees: selected slices in snapshot order, with omission markers. */
  excerptText: string;
  snapshotLength: number;
  includedChars: number;
  omittedChars: number;
  truncated: boolean;
  /** Human-readable limitation statements for diagnostics. No snapshot content. */
  limitations: string[];
}

export interface PassageSelectorOptions {
  /** Upper bound for the selected text. Default 6,000 characters. */
  maxChars?: number;
  /** Target passage size. Default 700 characters. */
  passageChars?: number;
  /** Always include the opening of the document (title, dateline). Default 400 characters. */
  leadChars?: number;
}

export const DEFAULT_PASSAGE_MAX_CHARS = 6000;
const DEFAULT_PASSAGE_CHARS = 700;
const DEFAULT_LEAD_CHARS = 400;
const OMISSION_MARKER = '\n[... passage(s) omitted ...]\n';

const QUALIFIER_CUES =
  /\b(only|except|excluding|excludes|approximately|about|around|estimated|estimate|roughly|nearly|almost|more than|less than|at least|at most|up to|per\s+(?:cent|capita|year|day)|percent|among|since|before|after|until|unless|however|although|but|while|whereas|initially|originally|later|formerly|previously|according to)\b/i;
const NEGATION_CUES =
  /\b(not|no|never|none|neither|nor|false|incorrect|inaccurate|wrong|actually|contrary|disputed|denied|denies|refuted|myth|misconception|rather than|instead of)\b/i;
const NUMBER = /\d[\d,.]*/g;
const STOP = new Set([
  'the',
  'and',
  'for',
  'that',
  'this',
  'with',
  'from',
  'was',
  'were',
  'about',
  'into',
  'been',
  'have',
  'has',
  'had',
  'are',
  'not',
  'what',
  'who',
  'which',
  'when',
  'where',
  'why',
  'how',
  'all',
  'any',
  'both',
  'each',
]);

function keywordsOf(text: string): string[] {
  return Array.from(
    new Set(
      text
        .split(/\s+/)
        .map((w) => w.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase())
        .filter((w) => w.length >= 3 && !STOP.has(w)),
    ),
  );
}

function numbersOf(text: string): string[] {
  return Array.from(
    new Set((text.match(NUMBER) ?? []).map((n) => n.replace(/[,.]+$/g, '').replace(/,/g, ''))),
  ).filter((n) => n.length > 0);
}

/**
 * Splits a snapshot into passages of about `target` characters on paragraph, then sentence, then
 * whitespace boundaries. Offsets are exact: concatenating all passages reproduces the snapshot.
 */
export function splitIntoPassages(
  snapshot: string,
  target: number = DEFAULT_PASSAGE_CHARS,
): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  let start = 0;
  const n = snapshot.length;
  while (start < n) {
    let end = Math.min(n, start + target);
    if (end < n) {
      const window = snapshot.slice(start, Math.min(n, start + Math.floor(target * 1.5)));
      const para = window.lastIndexOf('\n\n', window.length);
      const lowerBound = Math.floor(target * 0.4);
      if (para >= lowerBound && para <= target * 1.4) {
        end = start + para + 2;
      } else {
        const hardCut = snapshot.slice(start, end);
        const sentence = Math.max(
          hardCut.lastIndexOf('. '),
          hardCut.lastIndexOf('? '),
          hardCut.lastIndexOf('! '),
          hardCut.lastIndexOf('\n'),
        );
        if (sentence >= lowerBound) {
          end = start + sentence + 2;
        } else {
          const space = hardCut.lastIndexOf(' ');
          if (space >= lowerBound) end = start + space + 1;
        }
      }
    }
    // Never split a surrogate pair.
    const last = snapshot.charCodeAt(end - 1);
    if (end < n && last >= 0xd800 && last <= 0xdbff) end += 1;
    spans.push({ start, end });
    start = end;
  }
  return spans;
}

export function selectPassages(
  snapshot: string,
  claimText: string,
  options: PassageSelectorOptions = {},
): PassageSelection {
  const maxChars = Math.max(500, options.maxChars ?? DEFAULT_PASSAGE_MAX_CHARS);
  const passageChars = Math.max(200, options.passageChars ?? DEFAULT_PASSAGE_CHARS);
  const leadChars = Math.max(0, options.leadChars ?? DEFAULT_LEAD_CHARS);

  if (snapshot.length <= maxChars) {
    return {
      mode: 'BOUNDED',
      passages: [
        {
          id: 'p0',
          start: 0,
          end: snapshot.length,
          score: 0,
          reasons: ['LEAD'],
        },
      ],
      excerptText: snapshot,
      snapshotLength: snapshot.length,
      includedChars: snapshot.length,
      omittedChars: 0,
      truncated: false,
      limitations: [],
    };
  }

  const keywords = keywordsOf(claimText);
  const claimNumbers = numbersOf(claimText);
  const spans = splitIntoPassages(snapshot, passageChars);

  const scored = spans.map((span, index) => {
    const text = snapshot.slice(span.start, span.end);
    const lower = text.toLowerCase();
    const matched = keywords.filter((k) => lower.includes(k)).length;
    const reasons: Passage['reasons'] = [];
    let score = 0;
    if (matched > 0) {
      score += matched * 5;
      reasons.push('KEYWORDS');
    }
    const numbers = numbersOf(text);
    if (claimNumbers.length > 0 && claimNumbers.some((c) => numbers.includes(c))) {
      score += 12;
      reasons.push('NUMBER');
    } else if (claimNumbers.length > 0 && numbers.length > 0 && matched > 0) {
      // Different figures next to the claim's subject: keep, they may contradict it.
      score += 4;
      reasons.push('NUMBER');
    }
    if (matched > 0 && QUALIFIER_CUES.test(text)) {
      score += 6;
      reasons.push('QUALIFIER');
    }
    if (matched > 0 && NEGATION_CUES.test(text)) {
      score += 8;
      reasons.push('NEGATION');
    }
    return { index, ...span, score, reasons };
  });

  const chosen = new Map<number, Passage>();
  let used = 0;
  const add = (index: number, reason: Passage['reasons'][number], score = 0): boolean => {
    const existing = chosen.get(index);
    if (existing) {
      if (!existing.reasons.includes(reason)) existing.reasons.push(reason);
      return true;
    }
    const s = scored[index]!;
    const len = s.end - s.start;
    if (used + len > maxChars) return false;
    chosen.set(index, {
      id: `p${index}`,
      start: s.start,
      end: s.end,
      score,
      reasons: reason === 'KEYWORDS' ? [...s.reasons] : [reason],
    });
    used += len;
    return true;
  };

  // 1. The lead, for title and dateline context.
  for (const s of scored) {
    if (s.start >= leadChars) break;
    add(s.index, 'LEAD');
  }

  // 2. Highest scoring passages, best first, until the budget is spent.
  const ranked = scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const hits: number[] = [];
  for (const s of ranked) {
    if (add(s.index, 'KEYWORDS', s.score)) hits.push(s.index);
  }

  // 3. Neighbours of the best hits, so qualifiers beside a figure travel with it.
  for (const index of hits.slice(0, 6)) {
    for (const neighbour of [index - 1, index + 1]) {
      if (neighbour >= 0 && neighbour < scored.length) add(neighbour, 'NEIGHBOUR');
    }
  }

  const passages = [...chosen.values()].sort((a, b) => a.start - b.start);
  let excerptText = '';
  let cursor = 0;
  for (const p of passages) {
    if (p.start > cursor) excerptText += OMISSION_MARKER;
    excerptText += snapshot.slice(p.start, p.end);
    cursor = p.end;
  }
  if (cursor < snapshot.length) excerptText += OMISSION_MARKER;

  const includedChars = passages.reduce((sum, p) => sum + (p.end - p.start), 0);
  const omittedChars = snapshot.length - includedChars;
  const limitations: string[] = [
    `Bounded selection: ${includedChars} of ${snapshot.length} characters were shown to the model; ${omittedChars} were omitted.`,
  ];
  const unscoredHit = ranked.length > hits.length;
  if (unscoredHit) {
    limitations.push(
      `${ranked.length - hits.length} passage(s) that matched the claim did not fit the character bound.`,
    );
  }
  return {
    mode: 'BOUNDED',
    passages,
    excerptText,
    snapshotLength: snapshot.length,
    includedChars,
    omittedChars,
    truncated: true,
    limitations,
  };
}

/** Whether a half-open span `[start, end)` lies fully inside one contiguous run of selected passages. */
function spanIsVisible(passages: Passage[], start: number, end: number): boolean {
  let covered = start;
  for (const p of passages) {
    if (p.end <= covered) continue;
    if (p.start > covered) return false;
    covered = p.end;
    if (covered >= end) return true;
  }
  return covered >= end;
}

/**
 * Recall of required evidence spans: the share that a selection shows the model in full.
 * Use it on labelled cases to compare bounded selection with the full-excerpt baseline.
 */
export function measurePassageRecall(
  selection: Pick<PassageSelection, 'passages'>,
  requiredSpans: Array<{ start: number; end: number }>,
): { recall: number; visible: number; total: number } {
  if (requiredSpans.length === 0) return { recall: 1, visible: 0, total: 0 };
  const visible = requiredSpans.filter((s) =>
    spanIsVisible(selection.passages, s.start, s.end),
  ).length;
  return { recall: visible / requiredSpans.length, visible, total: requiredSpans.length };
}

/** Resolves the mode from the environment. Full-excerpt stays the default until evaluation approves bounded. */
export function resolvePassageMode(env: Record<string, string | undefined> = process.env): {
  mode: PassageMode;
  maxChars: number;
} {
  const mode = env['PASSAGE_MODE']?.toLowerCase() === 'bounded' ? 'BOUNDED' : 'FULL_EXCERPT';
  const n = Number(env['PASSAGE_MAX_CHARS']);
  const maxChars = Number.isInteger(n) && n >= 500 ? Math.min(n, 25000) : DEFAULT_PASSAGE_MAX_CHARS;
  return { mode, maxChars };
}
