/**
 * Digest of the HELD_OUT items (see computeHeldOutDigest). A test fails if a frozen case changes.
 * Updating it requires a new DATASET_VERSION and a note in docs/evaluation.md. Never update it to
 * make a failing qualification pass: held-out cases exist so that tuning cannot reach them.
 */
export const HELD_OUT_DIGEST = 'f34ff9b5b954814c27af4e5369e129110d08f7227eadbb55dacf2075053f2d42';

/**
 * Digest of the version 2 HELD_OUT items. Same rules as above: never update it to make a run pass.
 * Revised once on 2026-12-06, before any held-out item was used, to include the mechanical
 * omission-evidence repair (REPAIRED_EVIDENCE in REPLACEMENT_LOG).
 */
export const HELD_OUT_DIGEST_V2 =
  'ca9f5bb48b38ffd7b075d4585b2c87e41577532e281dc8c77418b20aec9bfc4e';
