import { NextResponse } from 'next/server';
import { resolveDeploymentCommit } from '@ghostwriter/pipeline';
import { checkDatabaseHealth } from '../../../lib/db-client';

export const runtime = 'nodejs';

export async function GET() {
  const dbStatus = await checkDatabaseHealth();

  return NextResponse.json(
    {
      status: 'healthy',
      service: 'deypth-web',
      version: '0.1.0',
      // Deployed commit when the platform provides one (hexadecimal only). Never a secret.
      commit: resolveDeploymentCommit() ?? null,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      database: dbStatus,
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    },
  );
}
