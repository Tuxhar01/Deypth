/**
 * Deterministic, synchronous identifiers for derived analysis records (Lens findings, Trace nodes
 * and edges). Two 32-bit FNV-1a hashes with different offsets give 64 bits. Used for stable ids
 * and de-duplication only. Not a cryptographic hash and never used for integrity.
 */
function fnv1a32(input: string, offset: number): number {
  let h = offset >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function stableHash(
  parts: ReadonlyArray<string | number | undefined>,
  hexLength = 16,
): string {
  const key = parts.map((p) => (p === undefined ? '' : String(p))).join('\u001f');
  const a = fnv1a32(key, 0x811c9dc5).toString(16).padStart(8, '0');
  const b = fnv1a32(key, 0x01000193 ^ 0x5bd1e995)
    .toString(16)
    .padStart(8, '0');
  return `${a}${b}`.slice(0, hexLength);
}
