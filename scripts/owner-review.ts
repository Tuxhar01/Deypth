/**
 * Writes docs/evaluation-owner-review.md from the datasets and the audit. Changes no dataset item.
 *   pnpm exec tsx scripts/owner-review.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { renderOwnerReview } from './lib/dataset-audit';

const out = path.resolve(process.cwd(), 'docs/evaluation-owner-review.md');
fs.writeFileSync(out, renderOwnerReview());
console.log(`Wrote ${path.relative(process.cwd(), out)}`);
