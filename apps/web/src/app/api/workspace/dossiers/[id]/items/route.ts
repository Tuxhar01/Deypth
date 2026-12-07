import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../lib/jobs/http';
import { addDossierItem } from '../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Adds a saved report: { investigationId }. */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const rawBody = await req.text();
  return handle(() => addDossierItem({ method: 'POST', headers: req.headers, id, rawBody }));
}
