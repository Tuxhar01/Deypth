import type { NextRequest } from 'next/server';
import { handle } from '../../../../../lib/jobs/http';
import { renameLibraryItem } from '../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Renames an owned item: { title } (null clears it). */
export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const rawBody = await req.text();
  return handle(() => renameLibraryItem({ method: 'PATCH', headers: req.headers, id, rawBody }));
}
