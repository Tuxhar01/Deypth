import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../lib/jobs/http';
import { cancelInvestigation } from '../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle(() => cancelInvestigation({ method: 'POST', headers: req.headers, id }));
}
