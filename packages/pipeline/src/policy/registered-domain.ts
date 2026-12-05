import { parse as parseDomain } from 'tldts';

/**
 * Resolves the effective registered domain (eTLD+1) for a URL using the Public Suffix List.
 *
 * Design and integrity rules:
 * 1. Uses the maintained Public Suffix List (`tldts`) with `allowPrivateDomains: true` so separate
 *    private tenants (for example distinct user sites on github.io or blogspot.com) are not collapsed.
 * 2. Handles multi-label public suffixes (bbc.co.uk, sydney.edu.au) and exceptions natively.
 * 3. Falls back to the hostname for IP addresses and localhost.
 * 4. Falls back to the trimmed, lowercased input for malformed values.
 * 5. A shared registered domain is a scheduling and corroboration-limiting signal. DIFFERENT
 *    registered domains do NOT establish editorial independence.
 */
export function getRegisteredDomain(url: string): string {
  try {
    const parsed = parseDomain(url, { allowPrivateDomains: true });
    if (parsed.domain) {
      return parsed.domain.toLowerCase();
    }
    if (parsed.hostname) {
      return parsed.hostname.toLowerCase();
    }
  } catch {
    // fall through to the safe fallback
  }
  return url.trim().toLowerCase();
}
