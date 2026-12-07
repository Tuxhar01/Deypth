import type { NextRequest } from 'next/server';
import { handle } from '../../../../../lib/jobs/http';
import { deleteReview, getReview } from '../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** One review: triage report, selection, checks, recommendations and cost policy. */
export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle(() => getReview({ headers: req.headers, id }));
}

/** Deletes a review, its draft, selection, decisions and linked check investigations. */
export async function DELETE(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle(() => deleteReview({ method: 'DELETE', headers: req.headers, id }));
}
