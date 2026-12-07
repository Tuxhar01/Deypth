import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../lib/jobs/http';
import { createChallenge } from '../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 4 * 1024;

/** Queues a Challenge of one claim (Idempotency-Key required). Returns 202. */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return handle(async () => ({
      status: 413,
      body: { error: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' },
      headers: { 'Cache-Control': 'private, no-store' },
    }));
  }
  const rawBody = await req.text();
  return handle(() => createChallenge({ method: 'POST', headers: req.headers, id, rawBody }));
}
