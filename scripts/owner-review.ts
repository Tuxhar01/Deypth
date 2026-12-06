/**
 * Writes docs/evaluation-owner-review.md from the datasets and the audit. Changes no dataset item.
 *   pnpm exec tsx scripts/owner-review.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { V2_BUNDLE, renderOwnerReview } from './lib/dataset-audit';

const v2 = process.argv.includes('--v2');
const out = path.resolve(
  process.cwd(),
  v2 ? 'docs/evaluation-owner-review-v2.md' : 'docs/evaluation-owner-review.md',
);
fs.writeFileSync(out, v2 ? renderOwnerReview(V2_BUNDLE) : renderOwnerReview());
console.log(`Wrote ${path.relative(process.cwd(), out)}`);
