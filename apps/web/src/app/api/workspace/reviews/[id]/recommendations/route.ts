import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../lib/jobs/http';
import { setReviewRecommendationState } from '../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Records accepted, dismissed or pending for one recommendation. Never changes an assessment. */
export async function PUT(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const rawBody = await req.text();
  return handle(() =>
    setReviewRecommendationState({ method: 'PUT', headers: req.headers, id, rawBody }),
  );
}
