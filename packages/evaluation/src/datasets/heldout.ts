/**
 * Digest of the HELD_OUT items (see computeHeldOutDigest). A test fails if a frozen case changes.
 * Updating it requires a new DATASET_VERSION and a note in docs/evaluation.md. Never update it to
 * make a failing qualification pass: held-out cases exist so that tuning cannot reach them.
 */
export const HELD_OUT_DIGEST = 'f34ff9b5b954814c27af4e5369e129110d08f7227eadbb55dacf2075053f2d42';
