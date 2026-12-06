import type { NextRequest } from 'next/server';
import { handle } from '../../../../../lib/jobs/http';
import {
  deleteInvestigation,
  getInvestigationStatus,
} from '../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** Job state and persisted stage progress for one of the caller's investigations. */
export async function GET(req: NextRequest, context: Ctx) {
  const { id } = await context.params;
  return handle(() => getInvestigationStatus({ headers: req.headers, id }));
}

/** Deletes the investigation with all evidence, report, job and shares. */
export async function DELETE(req: NextRequest, context: Ctx) {
  const { id } = await context.params;
  return handle(() => deleteInvestigation({ method: 'DELETE', headers: req.headers, id }));
}
