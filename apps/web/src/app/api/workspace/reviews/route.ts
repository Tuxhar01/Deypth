import type { NextRequest } from 'next/server';
import { MAX_INGESTION_BODY_BYTES } from '../../../../lib/api-types';
import { handle } from '../../../../lib/jobs/http';
import { listReviews, submitReview } from '../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The owner's reviews, newest first, with the cost policy. */
export async function GET(req: NextRequest) {
  return handle(() => listReviews({ headers: req.headers }));
}

/** Queues triage of a draft (Idempotency-Key required). Returns 202. */
export async function POST(req: NextRequest) {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_INGESTION_BODY_BYTES) {
    return handle(async () => ({
      status: 413,
      body: { error: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' },
      headers: { 'Cache-Control': 'private, no-store' },
    }));
  }
  const rawBody = await req.text();
  return handle(() => submitReview({ method: 'POST', headers: req.headers, rawBody }));
}
