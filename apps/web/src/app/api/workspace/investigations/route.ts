import type { NextRequest } from 'next/server';
import { handle } from '../../../../lib/jobs/http';
import { listInvestigations, submitInvestigation } from '../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Lists the caller's own investigations, newest first. */
export async function GET(req: NextRequest) {
  return handle(() =>
    listInvestigations({
      headers: req.headers,
      limit: req.nextUrl.searchParams.get('limit'),
      before: req.nextUrl.searchParams.get('before'),
    }),
  );
}

/** Queues a private investigation. Requires an Idempotency-Key header. Returns 202. */
export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  return handle(() => submitInvestigation({ method: 'POST', headers: req.headers, rawBody }));
}
