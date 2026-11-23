import { createHash } from 'node:crypto';
import dns from 'node:dns';
import type { IContentFetchProvider, IFetchedContent } from './interfaces';
import { validateUrlForSsrf } from './ssrf-guard';
import { FetchError, FetchTimeoutError, SsrfSecurityError } from './errors';

export interface SafeContentFetchProviderOptions {
  maxBytes?: number; // default 2MB (2 * 1024 * 1024)
  maxRedirects?: number; // default 3
  defaultTimeoutMs?: number; // default 15000ms
  fetchFn?: typeof fetch;
  dnsLookupFn?: (
    hostname: string,
    options: { all: boolean },
  ) => Promise<Array<{ address: string; family: number }>>;
}

/**
 * Checks if a given IP address belongs to private, loopback, link-local,
 * cloud metadata, or reserved ranges.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  // IPv4 check
  const ipv4Match = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const o1 = Number(ipv4Match[1]);
    const o2 = Number(ipv4Match[2]);
    const o3 = Number(ipv4Match[3]);
    const o4 = Number(ipv4Match[4]);

    if (o1 === 0) return true; // 0.0.0.0/8 current network
    if (o1 === 10) return true; // 10.0.0.0/8 private
    if (o1 === 127) return true; // 127.0.0.0/8 loopback
    if (o1 === 169 && o2 === 254) return true; // 169.254.0.0/16 link-local & cloud metadata (169.254.169.254)
    if (o1 === 172 && o2 >= 16 && o2 <= 31) return true; // 172.16.0.0/12 private
    if (o1 === 192 && o2 === 168) return true; // 192.168.0.0/16 private
    if (o1 === 100 && o2 >= 64 && o2 <= 127) return true; // 100.64.0.0/10 carrier-grade NAT
    if (o1 >= 224) return true; // Multicast (224.0.0.0/4) and reserved (240.0.0.0/4)
    if (o1 === 255 && o2 === 255 && o3 === 255 && o4 === 255) return true; // Broadcast
    return false;
  }

  // IPv6 check
  const lowerIp = ip.toLowerCase();
  if (lowerIp === '::1' || lowerIp === '::') return true; // Loopback or unspecified
  if (
    lowerIp.startsWith('fe80:') ||
    lowerIp.startsWith('fe8') ||
    lowerIp.startsWith('fe9') ||
    lowerIp.startsWith('fea') ||
    lowerIp.startsWith('feb')
  ) {
    return true; // Link-local fe80::/10
  }
  if (lowerIp.startsWith('fc') || lowerIp.startsWith('fd')) {
    return true; // Unique local fc00::/7
  }
  // Check IPv4-mapped IPv6 ::ffff:x.x.x.x
  if (lowerIp.startsWith('::ffff:')) {
    const mappedIpv4 = lowerIp.slice(7);
    return isPrivateOrReservedIp(mappedIpv4);
  }

  return false;
}

/**
 * Extracts clean readable text from HTML by removing non-text tags,
 * inserting spacing around block tags, and unescaping common HTML entities.
 */
export function extractTextFromHtml(html: string): string {
  // 1. Remove script, style, and noscript elements including content
  let text = html.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ');
  text = text.replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ');
  text = text.replace(/<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi, ' ');

  // 2. Add newlines around block elements for readability
  text = text.replace(
    /<\/(p|div|h[1-6]|li|blockquote|pre|tr|article|section|header|footer)>/gi,
    '\n',
  );
  text = text.replace(/<(br|hr)\s*\/?>/gi, '\n');

  // 3. Strip remaining tags
  text = text.replace(/<[^>]+>/g, ' ');

  // 4. Decode common HTML entities
  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–');

  // 5. Clean up redundant whitespace while preserving paragraph structure
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0);

  return lines.join('\n\n');
}

export class SafeContentFetchProvider implements IContentFetchProvider {
  readonly name = 'safe-fetch';
  private maxBytes: number;
  private maxRedirects: number;
  private defaultTimeoutMs: number;
  private fetchFn: typeof fetch;
  private dnsLookupFn: (
    hostname: string,
    options: { all: boolean },
  ) => Promise<Array<{ address: string; family: number }>>;

  constructor(options: SafeContentFetchProviderOptions = {}) {
    this.maxBytes = options.maxBytes ?? 2 * 1024 * 1024; // 2MB
    this.maxRedirects = options.maxRedirects ?? 3;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 15000;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.dnsLookupFn =
      options.dnsLookupFn ??
      ((h: string, o: { all: boolean }) => dns.promises.lookup(h, o as { all: true }));
  }

  private async assertSafeTarget(targetUrl: string): Promise<void> {
    const ssrfCheck = validateUrlForSsrf(targetUrl);
    if (!ssrfCheck.isSafe) {
      throw new SsrfSecurityError(targetUrl, ssrfCheck.reason ?? 'URL violates SSRF boundaries');
    }

    const parsed = new URL(targetUrl);
    const hostname = parsed.hostname;

    // Direct IP or domain resolution
    if (isPrivateOrReservedIp(hostname)) {
      throw new SsrfSecurityError(
        targetUrl,
        `Direct connection to private/reserved IP "${hostname}" is prohibited.`,
      );
    }

    // Resolve DNS to verify that domain does not map to private IP (anti-DNS-rebinding)
    try {
      const addresses = await this.dnsLookupFn(hostname, { all: true });
      if (Array.isArray(addresses)) {
        for (const addr of addresses) {
          if (isPrivateOrReservedIp(addr.address)) {
            throw new SsrfSecurityError(
              targetUrl,
              `Hostname "${hostname}" resolved to prohibited internal IP "${addr.address}".`,
            );
          }
        }
      }
    } catch (err: unknown) {
      if (err instanceof SsrfSecurityError) {
        throw err;
      }
      // DNS resolution failure
      throw new FetchError(
        targetUrl,
        `DNS resolution failed for hostname "${hostname}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async fetchUrl(url: string, timeoutMs?: number): Promise<IFetchedContent> {
    const effectiveTimeout = timeoutMs ?? this.defaultTimeoutMs;
    let currentUrl = url;
    let redirectCount = 0;

    while (redirectCount <= this.maxRedirects) {
      await this.assertSafeTarget(currentUrl);

      let response: Response;
      try {
        response = await this.fetchFn(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          headers: {
            'User-Agent': 'Ghostwriter-Investigator/2.0 (Security & Context Verification)',
            Accept: 'text/html,text/plain,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5',
          },
          signal: AbortSignal.timeout(effectiveTimeout),
        });
      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'TimeoutError') {
          throw new FetchTimeoutError(currentUrl, effectiveTimeout);
        }
        throw new FetchError(
          currentUrl,
          `Failed to connect to ${currentUrl}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      // Handle redirects manually to validate destination URLs against SSRF
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        redirectCount++;
        if (redirectCount > this.maxRedirects) {
          throw new FetchError(url, `Exceeded maximum redirect limit of ${this.maxRedirects}`);
        }

        const location = response.headers.get('location');
        if (!location) {
          throw new FetchError(
            currentUrl,
            `Redirect response (HTTP ${response.status}) missing Location header`,
          );
        }

        try {
          currentUrl = new URL(location, currentUrl).href;
        } catch {
          throw new FetchError(currentUrl, `Invalid redirect Location header: "${location}"`);
        }

        continue;
      }

      // Validate HTTP status
      if (!response.ok) {
        throw new FetchError(
          currentUrl,
          `Server responded with HTTP ${response.status}: ${response.statusText}`,
          response.status,
        );
      }

      // Validate Content-Type
      const rawContentType = response.headers.get('content-type') || 'text/plain';
      const contentType = rawContentType.split(';')[0]?.trim().toLowerCase() || 'text/plain';

      const isTextType =
        contentType.startsWith('text/') ||
        contentType === 'application/json' ||
        contentType === 'application/xhtml+xml' ||
        contentType === 'application/xml';

      if (!isTextType) {
        throw new FetchError(
          currentUrl,
          `Disallowed non-text content type "${contentType}". Only textual content is supported.`,
        );
      }

      // Validate Content-Length if present
      const contentLengthHeader = response.headers.get('content-length');
      if (contentLengthHeader) {
        const length = parseInt(contentLengthHeader, 10);
        if (!isNaN(length) && length > this.maxBytes) {
          throw new FetchError(
            currentUrl,
            `Content length ${length} exceeds maximum permitted size of ${this.maxBytes} bytes`,
          );
        }
      }

      // Read content body with size limit guard
      const rawText = await response.text();
      if (Buffer.byteLength(rawText, 'utf8') > this.maxBytes) {
        throw new FetchError(
          currentUrl,
          `Response size exceeds maximum permitted size of ${this.maxBytes} bytes`,
        );
      }

      // Process textual content
      let snapshotText: string;
      if (
        contentType === 'text/html' ||
        contentType === 'application/xhtml+xml' ||
        rawText.includes('<html')
      ) {
        snapshotText = extractTextFromHtml(rawText);
      } else {
        snapshotText = rawText;
      }

      const retrievedAt = new Date().toISOString();
      const sha256 = createHash('sha256').update(snapshotText, 'utf8').digest('hex');

      return {
        url: currentUrl,
        status: response.status,
        contentType,
        body: snapshotText,
        sha256,
        retrievedAt,
      };
    }

    throw new FetchError(url, `Exceeded maximum redirect limit of ${this.maxRedirects}`);
  }
}
