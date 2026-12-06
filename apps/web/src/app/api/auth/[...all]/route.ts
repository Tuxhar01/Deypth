import { toNextJsHandler } from 'better-auth/next-js';
import { NextResponse } from 'next/server';
import { getAuth } from '../../../../lib/auth/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function notConfigured() {
  return NextResponse.json(
    {
      error: 'AUTH_NOT_CONFIGURED',
      message: 'Workspace sign-in is not configured on this server.',
    },
    { status: 404, headers: { 'Cache-Control': 'no-store' } },
  );
}

/**
 * Better Auth endpoints (OAuth sign-in, callback, sign-out, session). The handler validates
 * the OAuth state, enforces trusted origins and sets the session cookie. When sign-in is not
 * configured every auth route returns 404.
 */
export async function GET(req: Request) {
  const auth = getAuth();
  if (!auth) return notConfigured();
  return toNextJsHandler(auth).GET(req);
}

export async function POST(req: Request) {
  const auth = getAuth();
  if (!auth) return notConfigured();
  return toNextJsHandler(auth).POST(req);
}
