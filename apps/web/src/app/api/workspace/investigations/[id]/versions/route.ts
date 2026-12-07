import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../lib/jobs/http';
import { getInvestigationVersions } from '../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Versions and the differences between the original and one rerun. */
export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle(() =>
    getInvestigationVersions({
      headers: req.headers,
      id,
      version: req.nextUrl.searchParams.get('version'),
    }),
  );
}
