import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../lib/jobs/http';
import { rerunInvestigation } from '../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Reruns a saved investigation as a new linked version (Idempotency-Key required). */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle(() => rerunInvestigation({ method: 'POST', headers: req.headers, id }));
}
