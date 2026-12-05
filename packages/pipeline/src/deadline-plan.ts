/**
 * Stage deadline planning.
 *
 * The pipeline has one soft deadline (no new model request starts after it) and a tail of that
 * window reserved for statement framing. Everything before the tail is the analysis window.
 * Discovery and fetching may not use the whole analysis window, otherwise claim-source
 * comparison and framing starve.
 *
 *   start ─────── discovery ends ── fetch ends ───────── analysis ends ── soft deadline
 *          40% of analysis window     60% of window       (framing reserve follows)
 *
 * Comparison has no stage cap of its own. It uses whatever remains of the analysis window and is
 * stopped by the coordinator's framing time reserve, which reports skips accurately.
 *
 * These fractions only bound discovery and fetch. They do not change any request budget.
 */

export const DISCOVERY_WINDOW_SHARE = 0.4;
export const FETCH_WINDOW_SHARE = 0.6;
/** Even when discovery overruns, fetching keeps at least this long (bounded by the analysis end). */
export const MIN_FETCH_WINDOW_MS = 5000;
/** Framing is not started with less time than this remaining. */
export const MIN_FRAMING_START_MS = 3000;

export interface StageDeadlinePlan {
  startEpochMs: number;
  softDeadlineEpochMs?: number;
  framingReserveMs: number;
  analysisDeadlineEpochMs?: number;
  discoveryDeadlineEpochMs?: number;
  fetchDeadlineEpochMs?: number;
}

export function planStageDeadlines(params: {
  startEpochMs: number;
  softDeadlineEpochMs?: number;
  framingReserveMs: number;
}): StageDeadlinePlan {
  const { startEpochMs, softDeadlineEpochMs } = params;
  const framingReserveMs = Math.max(0, params.framingReserveMs);

  if (softDeadlineEpochMs === undefined) {
    return { startEpochMs, framingReserveMs };
  }

  const analysisDeadlineEpochMs = Math.max(startEpochMs, softDeadlineEpochMs - framingReserveMs);
  const windowMs = analysisDeadlineEpochMs - startEpochMs;

  return {
    startEpochMs,
    softDeadlineEpochMs,
    framingReserveMs,
    analysisDeadlineEpochMs,
    discoveryDeadlineEpochMs: startEpochMs + Math.floor(windowMs * DISCOVERY_WINDOW_SHARE),
    fetchDeadlineEpochMs: startEpochMs + Math.floor(windowMs * FETCH_WINDOW_SHARE),
  };
}

/**
 * The fetch deadline for a run that is already in progress. Guarantees a minimal fetch window
 * when discovery overran, without extending past the end of the analysis window.
 */
export function resolveFetchDeadline(plan: StageDeadlinePlan, nowMs: number): number | undefined {
  if (plan.fetchDeadlineEpochMs === undefined) return undefined;
  const guaranteed = nowMs + MIN_FETCH_WINDOW_MS;
  const bounded = Math.min(
    Math.max(plan.fetchDeadlineEpochMs, guaranteed),
    plan.analysisDeadlineEpochMs ?? Number.POSITIVE_INFINITY,
  );
  return bounded;
}
