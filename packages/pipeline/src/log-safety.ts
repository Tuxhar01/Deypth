/**
 * Helpers that keep structured logs and telemetry free of user text, prompts, snapshots,
 * query strings, tokens and provider error bodies.
 */

/** Returns only the hostname of a URL. Paths, query strings and credentials are dropped. */
export function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return 'invalid-url';
  }
}
