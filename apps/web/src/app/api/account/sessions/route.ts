import type { NextRequest } from 'next/server';
import { handle } from '../../../../lib/jobs/http';
import { signOutEverywhere } from '../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Revokes every session of the caller (sign out everywhere). */
export async function DELETE(req: NextRequest) {
  return handle(() => signOutEverywhere({ method: 'DELETE', headers: req.headers }));
}
