import { NextResponse } from 'next/server';
import { checkDatabaseHealth } from '../../../lib/db-client';
import {
  DEFAULT_PIPELINE_DEADLINE_MS,
  DEFAULT_SERVICE_DEADLINE_MS,
  getConcurrencyState,
  getProcessAllowanceState,
} from '../../../lib/investigation-service';

export const runtime = 'nodejs';

export async function GET() {
  const dbStatus = await checkDatabaseHealth();
  const concurrency = getConcurrencyState();
  const allowance = getProcessAllowanceState();

  return NextResponse.json(
    {
      status: 'healthy',
      service: 'Deypth Epistemic Verification Engine',
      version: '0.1.0',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      database: dbStatus,
      concurrency: {
        active: concurrency.current,
        max: concurrency.max,
      },
      processAllowance: {
        used: allowance.current,
        max: allowance.max,
        exhausted: allowance.exhausted,
      },
      deadlines: {
        pipelineDeadlineMs: DEFAULT_PIPELINE_DEADLINE_MS,
        serviceDeadlineMs: DEFAULT_SERVICE_DEADLINE_MS,
        routeMaxDurationSeconds: 120,
        clientTimeoutMs: 125000,
      },
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
      },
    },
  );
}
