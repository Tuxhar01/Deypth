import { createHash } from 'node:crypto';

/**
 * Deterministic fingerprints for qualification records.
 *
 * A qualification is evidence about one behavior contract: the prompt a model is given, the shape
 * it must answer in, and what passage selection shows it. If any of those change, the evidence no
 * longer describes the system, so the record stops being valid. The fingerprint is how that is
 * noticed without anyone remembering to bump a version.
 */

/** Stable JSON: object keys sorted, undefined dropped. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([, x]) => x !== undefined)
          .sort(([a], [b]) => a.localeCompare(b)),
      );
    }
    return v;
  });
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const ISO_TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;
const HEX64 = /\b[0-9a-f]{64}\b/gi;
/** Untrusted-content fences carry a per-request random nonce, for example <<UNTRUSTED:LABEL:9f2c...>>. */
const FENCE_NONCE = /(UNTRUSTED:[A-Z_]+:)[0-9a-f]{8,}/g;

/** Removes values that differ on every run (ids, timestamps, hashes) so equal prompts hash equally. */
export function normalizeForFingerprint(text: string): string {
  return text
    .replace(FENCE_NONCE, '$1<nonce>')
    .replace(UUID, '<uuid>')
    .replace(ISO_TIME, '<time>')
    .replace(HEX64, '<sha256>');
}

/**
 * Serializes a Zod schema structurally: type names, object keys, enum values and checks. Two
 * schemas that accept different outputs serialize differently. Functions are not hashed by value.
 */
export function describeSchema(schema: unknown, depth = 0): unknown {
  if (depth > 14) return '<deep>';
  if (schema === null || schema === undefined) return null;
  if (typeof schema === 'function') return '<fn>';
  if (Array.isArray(schema)) return schema.map((s) => describeSchema(s, depth + 1));
  if (typeof schema !== 'object') return schema;
  const obj = schema as Record<string, unknown>;
  const def = obj['_def'];
  if (def && typeof def === 'object') {
    const d = def as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(d)) {
      if (k === 'errorMap' || k === 'description') continue;
      out[k] =
        k === 'shape' && typeof v === 'function'
          ? describeSchema((v as () => unknown)(), depth + 1)
          : describeSchema(v, depth + 1);
    }
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) out[k] = describeSchema(v, depth + 1);
  return out;
}

/** What one task's behavior contract is made of. */
export interface ContractParts {
  task: string;
  promptVersion: string;
  /** Normalized prompt text(s) and schema description sent for this task, from a canary run. */
  prompts: string[];
  schemaDescriptions: string[];
  /** The Zod output schema used to validate replies. */
  outputSchema: unknown;
  /** Model-facing parameters that change behavior. */
  temperature?: number;
  /** Passage-selection configuration and the digest of what the selector shows on a canary document. */
  passage: { mode: string; maxChars: number; selectorDigest: string };
}

export function behaviorFingerprint(parts: ContractParts): string {
  return sha256Hex(
    canonicalJson({
      v: 1,
      task: parts.task,
      promptVersion: parts.promptVersion,
      prompts: [...parts.prompts].map(normalizeForFingerprint).sort(),
      schemaDescriptions: [...parts.schemaDescriptions].sort(),
      outputSchema: describeSchema(parts.outputSchema),
      temperature: parts.temperature ?? null,
      passage: parts.passage,
    }),
  );
}

export const contractKey = (task: string, promptVersion: string) => `${task}|${promptVersion}`;
