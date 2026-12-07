import type { NextRequest } from 'next/server';
import { handle } from '../../../../../lib/jobs/http';
import { previewUrl } from '../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_PREVIEW_BODY_BYTES = 8 * 1024;

/**
 * Fetches a public https page through the SSRF-safe fetcher and returns its extracted article
 * text for preview, with a short-lived attestation. Uses no model or search quota.
 */
export async function POST(req: NextRequest) {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_PREVIEW_BODY_BYTES) {
    return handle(async () => ({
      status: 413,
      body: { error: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' },
      headers: { 'Cache-Control': 'private, no-store' },
    }));
  }
  const rawBody = await req.text();
  return handle(() =>
    previewUrl({ method: 'POST', headers: req.headers, rawBody, signal: req.signal }),
  );
}
