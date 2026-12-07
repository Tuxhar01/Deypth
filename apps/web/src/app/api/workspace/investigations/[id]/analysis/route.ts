import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../lib/jobs/http';
import { getInvestigationAnalysis } from '../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Lens, the evidence graph (Trace), Challenges and the Challenge quota disclosure. */
export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle(() => getInvestigationAnalysis({ headers: req.headers, id }));
}
