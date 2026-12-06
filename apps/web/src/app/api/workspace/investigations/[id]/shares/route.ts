import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../lib/jobs/http';
import { createShare, listShares } from '../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, context: Ctx) {
  const { id } = await context.params;
  return handle(() => listShares({ headers: req.headers, id }));
}

/** Creates an expiring share token. The token is returned once and stored only as a hash. */
export async function POST(req: NextRequest, context: Ctx) {
  const { id } = await context.params;
  const rawBody = await req.text();
  return handle(() => createShare({ method: 'POST', headers: req.headers, id, rawBody }));
}
