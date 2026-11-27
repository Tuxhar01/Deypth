import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getStoredInvestigation } from '../../../../lib/investigation-retrieval';

export const runtime = 'nodejs';

const ParamsSchema = z.object({
  id: z.string().uuid({ message: 'Investigation ID must be a valid UUID.' }),
});

export async function GET(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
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

  const investigation = await getStoredInvestigation(parsed.data.id);
  if (!investigation) {
    return NextResponse.json(
      {
        error: 'INVESTIGATION_NOT_FOUND',
        message: `Investigation with ID "${id}" was not found or has expired.`,
      },
      { status: 404 },
    );
  }

  return NextResponse.json(investigation, {
    status: 200,
    headers: {
      'Cache-Control': investigation.isDemoExample
        ? 'public, max-age=3600, stale-while-revalidate=86400'
        : 'private, no-cache',
    },
  });
}
