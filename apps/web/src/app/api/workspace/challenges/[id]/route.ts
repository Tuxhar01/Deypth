import type { NextRequest } from 'next/server';
import { handle } from '../../../../../lib/jobs/http';
import { getChallenge } from '../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A Challenge's job state and verified result. Cancel through the investigation cancel route. */
export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle(() => getChallenge({ headers: req.headers, id }));
}
