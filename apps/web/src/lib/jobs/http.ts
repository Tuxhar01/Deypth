import { NextResponse } from 'next/server';
import type { ServiceResponse } from './workspace-service';

/** Converts a service response into a Next.js response. Internal errors never leak details. */
export function toNextResponse(res: ServiceResponse): NextResponse {
  if (res.status === 204) return new NextResponse(null, { status: 204, headers: res.headers });
  // Exports (Phase 11) carry a text body with their own content type.
  if (typeof res.body === 'string' && res.headers?.['Content-Type']) {
    return new NextResponse(res.body, { status: res.status, headers: res.headers });
  }
  return NextResponse.json(res.body, { status: res.status, headers: res.headers });
}

export async function handle(fn: () => Promise<ServiceResponse>): Promise<NextResponse> {
  try {
    return toNextResponse(await fn());
  } catch (err) {
    console.error(
      JSON.stringify({
        level: 'ERROR',
        event: 'WORKSPACE_REQUEST_FAILED',
        errorClass: err instanceof Error ? err.name : 'UnknownError',
      }),
    );
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: 'The request could not be completed.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
