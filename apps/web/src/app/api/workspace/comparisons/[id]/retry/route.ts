import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../lib/jobs/http';
import { retryComparison } from '../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Re-runs an incomplete comparison from its stored documents (Idempotency-Key required). */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle(() => retryComparison({ method: 'POST', headers: req.headers, id }));
}
