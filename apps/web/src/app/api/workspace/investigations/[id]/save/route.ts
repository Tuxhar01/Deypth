import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../lib/jobs/http';
import { setInvestigationSaved } from '../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** Save: keep the investigation until the owner deletes it. */
export async function POST(req: NextRequest, context: Ctx) {
  const { id } = await context.params;
  return handle(() =>
    setInvestigationSaved({ method: 'POST', headers: req.headers, id, saved: true }),
  );
}

/** Unsave: the investigation expires after the unsaved retention period from its creation. */
export async function DELETE(req: NextRequest, context: Ctx) {
  const { id } = await context.params;
  return handle(() =>
    setInvestigationSaved({ method: 'DELETE', headers: req.headers, id, saved: false }),
  );
}
