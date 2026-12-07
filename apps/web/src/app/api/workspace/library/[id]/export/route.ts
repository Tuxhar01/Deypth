import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../lib/jobs/http';
import { exportLibraryItem } from '../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Owner-only Markdown (format=md) or print-friendly HTML (format=html) export. */
export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle(() =>
    exportLibraryItem({ headers: req.headers, id, format: req.nextUrl.searchParams.get('format') }),
  );
}
