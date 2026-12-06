import * as crypto from 'node:crypto';

/**
 * Deterministic JSON: object keys sorted, undefined members dropped, array order kept.
 * JSONB does not preserve key order, so digests over stored documents must use this form.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalize(value));
}

function normalize(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value))
    return value.map((item) => (item === undefined ? null : normalize(item)));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const member = (value as Record<string, unknown>)[key];
    if (member === undefined) continue;
    out[key] = normalize(member);
  }
  return out;
}

export function canonicalDigest(value: unknown): string {
  return crypto.createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}
