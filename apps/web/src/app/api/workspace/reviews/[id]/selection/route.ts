import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../lib/jobs/http';
import { updateReviewSelection } from '../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Replaces the claim selection (refused once checks were queued). */
export async function PUT(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const rawBody = await req.text();
  return handle(() => updateReviewSelection({ method: 'PUT', headers: req.headers, id, rawBody }));
}
