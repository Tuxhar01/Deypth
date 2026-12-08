import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../lib/jobs/http';
import { queueReviewChecks } from '../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Confirms the selection and queues its checks within the owner's limits (Idempotency-Key). */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const rawBody = await req.text().catch(() => '');
  return handle(() => queueReviewChecks({ method: 'POST', headers: req.headers, id, rawBody }));
}
