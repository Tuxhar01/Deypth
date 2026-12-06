import type { NextRequest } from 'next/server';
import { handle } from '../../../lib/jobs/http';
import { getSharedReport } from '../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Report for a share token sent in the X-Share-Token header (never in the URL). */
export async function GET(req: NextRequest) {
  return handle(() => getSharedReport({ headers: req.headers }));
}
