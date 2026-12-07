import { toNextJsHandler } from 'better-auth/next-js';
import { NextResponse } from 'next/server';
import { checkSameOrigin } from '../../../../lib/auth/csrf';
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
  // Better Auth checks the origin only when cookies are present. Every POST here (sign-in,
  // sign-out) comes from our own pages, so a foreign or missing origin is refused outright.
  // This blocks login-CSRF style flows started from another site. OAuth callbacks are GETs.
  if (!checkSameOrigin('POST', req.headers).ok) {
    return NextResponse.json(
      { error: 'CSRF_REJECTED', message: 'Cross-origin request refused.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  return toNextJsHandler(auth).POST(req);
}
