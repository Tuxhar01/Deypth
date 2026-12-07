import type { DraftBlock } from './assemble';
import type { BlockKind, BoundingBox, ExtractionMethod, ExtractionWarning } from './schema';

/** A positioned line in normalized top-left page coordinates. */
export interface PositionedLine {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Line height in normalized units (font size proxy). */
  height: number;
  /** OCR words on this line (confidence 0-1, normalized boxes). */
  ocrWords?: Array<{ text: string; confidence: number; bbox: BoundingBox }>;
}

const median = (xs: number[]): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

const unionBox = (lines: PositionedLine[]): BoundingBox => ({
  x0: clamp(Math.min(...lines.map((l) => l.x0))),
  y0: clamp(Math.min(...lines.map((l) => l.y0))),
  x1: clamp(Math.max(...lines.map((l) => l.x1))),
  y1: clamp(Math.max(...lines.map((l) => l.y1))),
});

const clamp = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));

export interface LayoutResult {
  blocks: DraftBlock[];
  warnings: ExtractionWarning[];
  columns: number;
}

/**
 * Two-column detection: a gutter near the middle of the page that no line crosses, with enough
 * lines on each side. Lines that span the gutter (titles, full-width figures) are kept in place
 * above or below the columns. Pages with more than two columns, sidebars or interleaved figures
 * are not modelled; they are flagged LAYOUT_AMBIGUOUS when lines overlap the gutter mid-page.
 */
function splitColumns(lines: PositionedLine[]): {
  ordered: PositionedLine[][];
  columns: number;
  ambiguous: boolean;
} {
  const narrow = lines.filter((l) => l.x1 - l.x0 < 0.55);
  let best: { gutter: number; left: number; right: number } | null = null;
  for (let g = 0.4; g <= 0.6001; g += 0.02) {
    const left = narrow.filter((l) => l.x1 <= g + 0.01).length;
    const right = narrow.filter((l) => l.x0 >= g - 0.01).length;
    const crossing = lines.filter((l) => l.x0 < g - 0.01 && l.x1 > g + 0.01);
    if (left >= 3 && right >= 3 && crossing.length <= Math.max(2, lines.length * 0.15)) {
      if (!best || Math.min(left, right) > Math.min(best.left, best.right))
        best = { gutter: g, left, right };
    }
  }
  if (!best) return { ordered: [sortReading(lines)], columns: 1, ambiguous: false };

  const g = best.gutter;
  const spanning = lines.filter((l) => l.x0 < g - 0.01 && l.x1 > g + 0.01);
  const leftCol = lines.filter((l) => !spanning.includes(l) && l.x1 <= g + 0.05);
  const rightCol = lines.filter((l) => !spanning.includes(l) && !leftCol.includes(l));
  const colTop = Math.min(...[...leftCol, ...rightCol].map((l) => l.y0));
  const colBottom = Math.max(...[...leftCol, ...rightCol].map((l) => l.y1));
  const above = spanning.filter((l) => l.y1 <= colTop + 0.005);
  const below = spanning.filter((l) => l.y0 >= colBottom - 0.005);
  const middle = spanning.filter((l) => !above.includes(l) && !below.includes(l));
  return {
    ordered: [above, leftCol, rightCol, below, middle].filter((c) => c.length > 0).map(sortReading),
    columns: 2,
    ambiguous: middle.length > 0,
  };
}

const sortReading = (ls: PositionedLine[]) =>
  [...ls].sort((a, b) => (Math.abs(a.y0 - b.y0) < 0.004 ? a.x0 - b.x0 : a.y0 - b.y0));

/**
 * Groups positioned lines into paragraph-like blocks. A new block starts on a vertical gap
 * larger than 1.6x the median line pitch, a line-height change of more than 20% (OCR line height is the median word height, so descenders do not count), or a left-edge
 * jump. Heading: short block at least 1.3x the median line height. Footnote: small text in the
 * bottom 12% of the page. These are heuristics; they do not understand layout.
 */
export function linesToBlocks(
  lines: PositionedLine[],
  page: number,
  method: ExtractionMethod,
  lowConfidence = 0.6,
): LayoutResult {
  const warnings: ExtractionWarning[] = [];
  const usable = lines.filter((l) => l.text.trim().length > 0);
  if (usable.length === 0) return { blocks: [], warnings, columns: 0 };
  const { ordered, columns, ambiguous } = splitColumns(usable);
  if (columns === 2) {
    warnings.push({
      code: 'MULTI_COLUMN_LAYOUT',
      message: 'Two text columns detected; reading order is left column, then right column.',
      page,
    });
  }
  if (ambiguous) {
    warnings.push({
      code: 'LAYOUT_AMBIGUOUS',
      message: 'Some lines cross the column gutter mid-page; their reading order may be wrong.',
      page,
    });
  }
  const medianHeight = median(usable.map((l) => l.height)) || 0.01;
  const blocks: DraftBlock[] = [];
  for (const column of ordered) {
    let current: PositionedLine[] = [];
    const flush = () => {
      if (current.length === 0) return;
      const avgHeight = current.reduce((s, l) => s + l.height, 0) / current.length;
      const box = unionBox(current);
      let kind: BlockKind = 'PARAGRAPH';
      if (avgHeight >= medianHeight * 1.3 && current.length <= 3) kind = 'HEADING';
      else if (box.y0 > 0.88 && avgHeight < medianHeight * 0.9) kind = 'FOOTNOTE';
      const words = current.flatMap((l) => l.ocrWords ?? []);
      const ocr =
        words.length > 0
          ? {
              meanConfidence: words.reduce((s, w) => s + w.confidence, 0) / words.length,
              lowConfidenceWords: words
                .filter((w) => w.confidence < lowConfidence)
                .slice(0, 2000)
                .map((w) => ({ ...w, start: 0, end: 0 })),
            }
          : undefined;
      blocks.push({
        kind,
        method,
        page,
        text: joinLines(current.map((l) => l.text)),
        bbox: box,
        ...(ocr ? { ocr } : {}),
      });
      current = [];
    };
    // Typical line pitch inside this column; most consecutive lines belong to one paragraph.
    const pitches = column
      .slice(1)
      .map((l, i) => l.y0 - column[i]!.y0)
      .filter((p) => p > 0);
    // Lower quartile: robust to the few larger paragraph and heading gaps in the column.
    const sortedPitches = [...pitches].sort((a, b) => a - b);
    const typicalPitch =
      sortedPitches.length >= 2
        ? sortedPitches[Math.floor((sortedPitches.length - 1) / 4)]!
        : Number.POSITIVE_INFINITY;
    for (const line of column) {
      const prev = current[current.length - 1];
      if (prev) {
        const gap = line.y0 - prev.y1;
        const pitch = line.y0 - prev.y0;
        const sizeJump = Math.abs(line.height - prev.height) / Math.max(prev.height, 1e-6) > 0.2;
        const indentJump = Math.abs(line.x0 - prev.x0) > 0.15 && pitch > prev.height * 0.5;
        const largePitch = pitch > typicalPitch * 1.4;
        const largeGap = gap > Math.max(prev.height, line.height, medianHeight) * 1.2;
        if (largePitch || largeGap || sizeJump || indentJump) flush();
      }
      current.push(line);
    }
    flush();
  }
  return { blocks, warnings, columns };
}

/** Joins wrapped lines; a trailing hyphen before a lowercase continuation is removed. */
export function joinLines(lines: string[]): string {
  let out = '';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (!out) out = line;
    else if (/[A-Za-z]-$/.test(out) && /^[a-z]/.test(line)) out = out.slice(0, -1) + line;
    else out += ' ' + line;
  }
  return out;
}
