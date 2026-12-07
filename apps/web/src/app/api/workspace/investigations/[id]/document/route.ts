import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../lib/jobs/http';
import { getSubmittedDocument } from '../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The owner's submitted document (original and corrected text, blocks, provenance). */
export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle(() => getSubmittedDocument({ headers: req.headers, id }));
}
