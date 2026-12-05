/**
 * Combines a request timeout with an optional external cancellation signal.
 * The returned signal aborts when either fires.
 */
export function combineRequestSignal(timeoutMs: number, external?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(Math.max(1, timeoutMs));
  if (!external) return timeout;
  return AbortSignal.any([timeout, external]);
}

/**
 * Builds the error to surface when an external signal cancelled an operation.
 * Preserves the signal's reason (for example a deadline error) so callers can classify it.
 */
export function createAbortError(signal?: AbortSignal, fallback = 'Operation cancelled'): Error {
  const reason: unknown = signal?.reason;
  if (reason instanceof Error) return reason;
  const err = new Error(fallback);
  err.name = 'AbortError';
  return err;
}
