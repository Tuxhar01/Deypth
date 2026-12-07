import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../../lib/jobs/http';
import { removeDossierItem } from '../../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Removes a report from the dossier (the report is kept). */
export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string; investigationId: string }> },
) {
  const { id, investigationId } = await context.params;
  return handle(() =>
    removeDossierItem({ method: 'DELETE', headers: req.headers, id, investigationId }),
  );
}
