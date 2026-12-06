import type { NextRequest } from 'next/server';
import { handle } from '../../../../../../../lib/jobs/http';
import { revokeShare } from '../../../../../../../lib/jobs/workspace-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string; shareId: string }> },
) {
  const { id, shareId } = await context.params;
  return handle(() => revokeShare({ method: 'DELETE', headers: req.headers, id, shareId }));
}
