import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../lib/jobs/http';
import { getInvestigationReport } from '../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The stored report (same contract as the live response), after integrity checks. */
export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle(() => getInvestigationReport({ headers: req.headers, id }));
}
