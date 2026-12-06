import type { NextRequest } from 'next/server';
import { handle } from '../../../lib/jobs/http';
import { deleteAccount, getAccount } from '../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Sign-in state, configured providers and the caller's 24-hour usage. */
export async function GET(req: NextRequest) {
  return handle(() => getAccount({ headers: req.headers }));
}

/** Deletes the account and all its data. Requires a fresh session and explicit confirmation. */
export async function DELETE(req: NextRequest) {
  return handle(() => deleteAccount({ method: 'DELETE', headers: req.headers }));
}
