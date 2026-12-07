import type { NextRequest } from 'next/server';
import { handle } from '../../../../../lib/jobs/http';
import {
  deleteDossier,
  getDossier,
  renameDossier,
} from '../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle(() => getDossier({ headers: req.headers, id }));
}

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const rawBody = await req.text();
  return handle(() => renameDossier({ method: 'PATCH', headers: req.headers, id, rawBody }));
}

/** Deletes the dossier only; its reports are kept. */
export async function DELETE(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle(() => deleteDossier({ method: 'DELETE', headers: req.headers, id }));
}
