/**
 * Deterministic text matching and Unicode normalization engine for Ghostwriter v2.
 *
 * OFFSET CONVENTION:
 * Offsets are strictly indexed by UTF-16 code units (native ECMAScript String length/slice/indexOf).
 * Non-BMP characters (such as emojis like 📈 or ⚠️) occupy two UTF-16 code units (surrogate pairs).
 * This convention is applied uniformly across all contracts and verifiers.
 */

export interface NormalizedTextMapping {
  normalizedText: string;
  /**
   * Maps each UTF-16 code unit index in `normalizedText` back to the exact
   * UTF-16 code unit index in the original source string.
   */
  indexMap: number[];
}

/**
 * Builds a normalized string along with an exact character-by-character index map
 * back to the original text.
 *
 * Handles:
 * - Smart quotes (“ ” « » „ -> ", ‘ ’ ‹ › -> ')
 * - Typographical dashes (– — ― -> -)
 * - Non-breaking and special spaces (\u00A0, \u202F, etc. -> ' ')
 * - Unicode canonical composition (NFC)
 * - Whitespace collapsing (multiple consecutive spaces, tabs, newlines collapsed to a single space)
 * - Non-BMP characters / surrogate pairs (e.g. emoji) preserved correctly in index mapping
 */
export function buildNormalizedIndexMap(originalText: string): NormalizedTextMapping {
  let normalizedText = '';
  const indexMap: number[] = [];

  let i = 0;
  let inWhitespace = false;

  while (i < originalText.length) {
    const char = originalText[i]!;

    // Detect standard and non-breaking spaces or whitespace characters
    const isWhitespace = /\s/.test(char) || char === '\u00A0' || char === '\u202F';

    if (isWhitespace) {
      if (!inWhitespace) {
        if (normalizedText.length > 0) {
          // Collapse multiple whitespaces into a single space
          normalizedText += ' ';
          indexMap.push(i);
        }
        inWhitespace = true;
      }
      i++;
      continue;
    }

    inWhitespace = false;

    // Normalize quotes and dashes
    let mappedChar = char;
    if (char === '“' || char === '”' || char === '«' || char === '»' || char === '„') {
      mappedChar = '"';
    } else if (char === '‘' || char === '’' || char === '‹' || char === '›') {
      mappedChar = "'";
    } else if (char === '–' || char === '—' || char === '―') {
      mappedChar = '-';
    }

    // Check if high surrogate for non-BMP character (e.g. emoji like 📈 \uD83D\uDCC8)
    const code = char.charCodeAt(0);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < originalText.length) {
      const nextChar = originalText[i + 1]!;
      normalizedText += mappedChar + nextChar;
      indexMap.push(i);
      indexMap.push(i + 1);
      i += 2;
      continue;
    }

    normalizedText += mappedChar;
    indexMap.push(i);
    i++;
  }

  // Trim trailing space if any was appended
  if (normalizedText.endsWith(' ') && normalizedText.length > 0) {
    normalizedText = normalizedText.slice(0, -1);
    indexMap.pop();
  }

  return {
    normalizedText: normalizedText.normalize('NFC'),
    indexMap,
  };
}

/**
 * Checks whether the substring at [start, end] is bounded by non-word characters.
 * Prevents partial-word false positive matches (e.g. "part" inside "department").
 */
export function isAtWordBoundaries(text: string, start: number, end: number): boolean {
  if (start < 0 || end > text.length || start >= end) {
    return false;
  }

  const isWordChar = (char: string) => /[\p{L}\p{N}_]/u.test(char);

  // Check character immediately preceding the start offset
  if (start > 0) {
    const prevChar = text[start - 1]!;
    if (isWordChar(prevChar)) {
      return false;
    }
  }

  // Check character immediately following the end offset
  if (end < text.length) {
    const nextChar = text[end]!;
    if (isWordChar(nextChar)) {
      return false;
    }
  }

  return true;
}

export interface TextMatchOccurrence {
  startOffset: number;
  endOffset: number;
  extractedSlice: string;
  isWordBoundary: boolean;
}

/**
 * Finds all exact byte-for-byte UTF-16 occurrences of a target string in the source.
 */
export function findAllExactOccurrences(
  sourceText: string,
  targetText: string,
): TextMatchOccurrence[] {
  const occurrences: TextMatchOccurrence[] = [];
  if (!targetText || !sourceText) return occurrences;

  let pos = 0;
  while ((pos = sourceText.indexOf(targetText, pos)) !== -1) {
    const end = pos + targetText.length;
    occurrences.push({
      startOffset: pos,
      endOffset: end,
      extractedSlice: targetText,
      isWordBoundary: isAtWordBoundaries(sourceText, pos, end),
    });
    pos += 1;
  }
  return occurrences;
}

/**
 * Finds all occurrences of a target string in the source under Unicode and whitespace normalization,
 * mapping matched regions back to exact original text UTF-16 offsets.
 */
export function findAllNormalizedOccurrences(
  sourceText: string,
  targetText: string,
): TextMatchOccurrence[] {
  const occurrences: TextMatchOccurrence[] = [];
  const sourceMapping = buildNormalizedIndexMap(sourceText);
  const targetMapping = buildNormalizedIndexMap(targetText);

  if (!targetMapping.normalizedText || !sourceMapping.normalizedText) {
    return occurrences;
  }

  let pos = 0;
  while ((pos = sourceMapping.normalizedText.indexOf(targetMapping.normalizedText, pos)) !== -1) {
    const normEnd = pos + targetMapping.normalizedText.length;
    const originalStart = sourceMapping.indexMap[pos];
    const lastIndex = sourceMapping.indexMap[normEnd - 1];

    if (originalStart !== undefined && lastIndex !== undefined) {
      const originalEnd = lastIndex + 1;
      occurrences.push({
        startOffset: originalStart,
        endOffset: originalEnd,
        extractedSlice: sourceText.slice(originalStart, originalEnd),
        isWordBoundary: isAtWordBoundaries(sourceText, originalStart, originalEnd),
      });
    }
    pos += 1;
  }
  return occurrences;
}
