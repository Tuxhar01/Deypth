import type { NextRequest } from 'next/server';
import { handle } from '../../../../../lib/jobs/http';
import { deleteComparison, getComparison } from '../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** One comparison: status, verified report, verifications, Trace and cost policy. */
export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle(() => getComparison({ headers: req.headers, id }));
}

/** Deletes a comparison, its documents, result and linked verification investigations. */
export async function DELETE(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle(() => deleteComparison({ method: 'DELETE', headers: req.headers, id }));
}
