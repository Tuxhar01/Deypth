import { type NextRequest, NextResponse } from 'next/server';
import { MAX_RAW_BODY_BYTES } from '../../../lib/api-types';
import { executeInvestigationRequest } from '../../../lib/investigation-service';

export const runtime = 'nodejs';
export const maxDuration = 120;

/**
 * Next.js App Router POST handler for /api/investigations.
 */
export async function POST(req: NextRequest) {
  const requestId = req.headers.get('x-request-id') ?? crypto.randomUUID();
  const contentType = req.headers.get('content-type');

  // Enforce Content-Length header check upfront if present
  const contentLength = req.headers.get('content-length');
  if (contentLength && Number(contentLength) > MAX_RAW_BODY_BYTES) {
    return NextResponse.json(
      {
        error: 'PAYLOAD_TOO_LARGE',
        message: `Request body exceeds maximum size limit of ${MAX_RAW_BODY_BYTES / 1024} KB.`,
        requestId,
      },
      { status: 413 },
    );
  }

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return NextResponse.json(
      {
        error: 'BAD_REQUEST',
        message: 'Could not read request body.',
        requestId,
      },
      { status: 400 },
    );
  }

  const forwardedFor = req.headers.get('x-forwarded-for');
  const clientIp = forwardedFor
    ? forwardedFor.split(',')[0]!.trim()
    : (req.headers.get('x-real-ip') ?? '127.0.0.1');
  const demoAccessKey = req.headers.get('x-demo-access-key') ?? undefined;

  const result = await executeInvestigationRequest(rawBody, contentType, requestId, {
    signal: req.signal,
    clientIp,
    demoAccessKey,
  });

  return NextResponse.json(result.body, {
    status: result.status,
    headers: {
      'x-request-id': requestId,
      ...(result.headers ?? {}),
    },
  });
}
