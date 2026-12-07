import type { NextRequest } from 'next/server';
import { handle } from '../../../../lib/jobs/http';
import { createDossier, listDossiers } from '../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return handle(() => listDossiers({ headers: req.headers }));
}

/** Creates a dossier: { name }. */
export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  return handle(() => createDossier({ method: 'POST', headers: req.headers, rawBody }));
}
