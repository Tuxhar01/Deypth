import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../lib/jobs/http';
import { cancelReview } from '../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Cancels the triage and every queued or running check of the review. */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle(() => cancelReview({ method: 'POST', headers: req.headers, id }));
}
