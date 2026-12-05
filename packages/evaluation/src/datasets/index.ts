import { createHash } from 'node:crypto';
import { COMPARISON_FIXTURES } from './comparison-fixtures';
import { E2E_CASES } from './e2e-cases';
import { FRAMING_FIXTURES } from './framing-fixtures';

export { COMPARISON_FIXTURES, E2E_CASES, FRAMING_FIXTURES };

/** Dataset version. Any change to a dataset item requires a new version and a new held-out digest. */
export const DATASET_VERSION = '2026-12-06.1';

/** Review state of the labels. Authored by the implementer, not yet reviewed by the owner. */
export const DATASET_STATUS = 'DRAFT_PENDING_OWNER_REVIEW' as const;

function canonical(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)),
        )
      : v,
  );
}

/** SHA-256 over the HELD_OUT items of every dataset, in id order. Detects edits to frozen cases. */
export function computeHeldOutDigest(): string {
  const held = [
    ...E2E_CASES.filter((c) => c.split === 'HELD_OUT'),
    ...COMPARISON_FIXTURES.filter((c) => c.split === 'HELD_OUT'),
    ...FRAMING_FIXTURES.filter((c) => c.split === 'HELD_OUT'),
  ].sort((a, b) => a.id.localeCompare(b.id));
  return createHash('sha256').update(canonical(held), 'utf8').digest('hex');
}
