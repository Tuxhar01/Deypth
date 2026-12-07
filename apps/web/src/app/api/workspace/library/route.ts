import type { NextRequest } from 'next/server';
import { handle } from '../../../../lib/jobs/http';
import { listLibrary } from '../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Unified history: investigations, comparisons and reviews with search, filters and pages. */
export async function GET(req: NextRequest) {
  return handle(() => listLibrary({ headers: req.headers, query: req.nextUrl.searchParams }));
}
