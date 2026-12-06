import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getStoredInvestigation } from '../../../../lib/investigation-retrieval';

export const runtime = 'nodejs';

const ParamsSchema = z.object({
  id: z.string().uuid({ message: 'Investigation ID must be a valid UUID.' }),
});

export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const parsed = ParamsSchema.safeParse({ id });

  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'INVALID_ID',
        message: parsed.error.issues[0]?.message ?? 'Invalid investigation ID format.',
      },
      { status: 400 },
    );
  }

  // Extract access token from x-report-access-token header or Authorization: Bearer <token>
  let accessToken = req.headers.get('x-report-access-token') || undefined;
  if (!accessToken) {
    const authHeader = req.headers.get('authorization');
    if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
      accessToken = authHeader.slice(7).trim();
    }
  }

  const outcome = await getStoredInvestigation(parsed.data.id, { accessToken });

  if (outcome.status === 'NOT_FOUND') {
    return NextResponse.json(
      {
        error: 'INVESTIGATION_NOT_FOUND',
        message: outcome.message,
      },
      { status: 404 },
    );
  }

  if (outcome.status === 'UNAUTHORIZED') {
    return NextResponse.json(
      {
        error: 'UNAUTHORIZED',
        message: outcome.message,
      },
      {
        status: 401,
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate',
        },
      },
    );
  }

  if (outcome.status === 'FORBIDDEN') {
    return NextResponse.json(
      {
        error: 'FORBIDDEN',
        message: outcome.message,
      },
      {
        status: 403,
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate',
        },
      },
    );
  }

  if (outcome.status === 'NOT_RECONSTRUCTABLE' || outcome.status === 'INTEGRITY_FAILED') {
    return NextResponse.json(
      {
        error:
          outcome.status === 'NOT_RECONSTRUCTABLE'
            ? 'REPORT_NOT_RECONSTRUCTABLE'
            : 'REPORT_INTEGRITY_FAILED',
        message: outcome.message,
      },
      {
        status: outcome.status === 'NOT_RECONSTRUCTABLE' ? 409 : 500,
        headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' },
      },
    );
  }

  return NextResponse.json(outcome.investigation, {
    status: 200,
    headers: {
      'Cache-Control': outcome.isPublicDemo
        ? 'public, max-age=3600, stale-while-revalidate=86400'
        : 'private, no-store, no-cache, must-revalidate',
    },
  });
}
