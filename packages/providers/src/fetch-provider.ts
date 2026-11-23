import { createHash } from 'node:crypto';
import dns from 'node:dns';
import https from 'node:https';
import type { IContentFetchProvider, IFetchedContent } from './interfaces';
import { isPrivateOrReservedIp, validateUrlForSsrf } from './ssrf-guard';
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
    /<\/(p|div|h[1-6]|li|blockquote|pre|tr|td|th|dd|dt|article|section|header|footer)>/gi,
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
    .replace(/&ndash;/gi, '–')
    .replace(/&#8211;/g, '–')
    .replace(/&#8212;/g, '—')
    .replace(/&#8216;/g, '‘')
    .replace(/&#8217;/g, '’')
    .replace(/&#8220;/g, '“')
    .replace(/&#8221;/g, '”')
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        const code = parseInt(dec, 10);
        return code > 0 && code < 65536 ? String.fromCharCode(code) : ' ';
      } catch {
        return ' ';
      }
    });

  // 5. Clean up redundant whitespace while preserving paragraph structure
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0);

  return lines.join('\n\n');
}

export { isPrivateOrReservedIp };

export class SafeContentFetchProvider implements IContentFetchProvider {
  readonly name = 'safe-fetch';
  private maxBytes: number;
  private maxRedirects: number;
  private defaultTimeoutMs: number;
  private fetchFn?: typeof fetch;
  private dnsLookupFn: (
    hostname: string,
    options: { all: boolean },
  ) => Promise<Array<{ address: string; family: number }>>;

  constructor(options: SafeContentFetchProviderOptions = {}) {
    this.maxBytes = options.maxBytes ?? 2 * 1024 * 1024; // 2MB
    this.maxRedirects = options.maxRedirects ?? 3;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 15000;
    this.fetchFn = options.fetchFn;
    this.dnsLookupFn =
      options.dnsLookupFn ??
      ((h: string, o: { all: boolean }) => dns.promises.lookup(h, o as { all: true }));
  }

  private async safeDnsLookup(
    hostname: string,
    options: { all: boolean },
    timeoutMs = 4000,
  ): Promise<Array<{ address: string; family: number }>> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new FetchTimeoutError(`dns://${hostname}`, timeoutMs));
      }, timeoutMs);
    });

    try {
      return await Promise.race([this.dnsLookupFn(hostname, options), timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async assertSafeTarget(targetUrl: string): Promise<void> {
    const ssrfCheck = validateUrlForSsrf(targetUrl);
    if (!ssrfCheck.isSafe) {
      throw new SsrfSecurityError(targetUrl, ssrfCheck.reason ?? 'URL violates SSRF boundaries');
    }

    const parsed = new URL(targetUrl);
    const rawHostname = parsed.hostname;
    const hostname = rawHostname.replace(/^\[|\]$/g, '').toLowerCase();

    // Direct IP or domain resolution
    if (isPrivateOrReservedIp(hostname)) {
      throw new SsrfSecurityError(
        targetUrl,
        `Direct connection to private/reserved IP "${hostname}" is prohibited.`,
      );
    }

    // Resolve DNS to verify that domain does not map to private IP (pre-check)
    try {
      const addresses = await this.safeDnsLookup(hostname, { all: true });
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
      throw new FetchError(
        targetUrl,
        `DNS resolution failed for hostname "${hostname}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private isAllowedContentType(contentType: string): boolean {
    return (
      contentType.startsWith('text/') ||
      contentType === 'application/json' ||
      contentType === 'application/xhtml+xml' ||
      contentType === 'application/xml'
    );
  }

  /**
   * Native HTTPS request implementation enforcing connection-time DNS lookup validation
   * (anti-DNS rebinding) and stream-based byte accumulation limits.
   */
  private async executeNativeHttps(
    targetUrl: string,
    timeoutMs: number,
  ): Promise<{ status: number; contentType: string; body: string; location?: string }> {
    const parsed = new URL(targetUrl);
    if (parsed.protocol !== 'https:') {
      throw new SsrfSecurityError(targetUrl, 'Protocol must be https:');
    }

    return new Promise((resolve, reject) => {
      let isSettled = false;

      const req = https.request(
        {
          protocol: 'https:',
          hostname: parsed.hostname.replace(/^\[|\]$/g, ''),
          port: parsed.port ? Number(parsed.port) : 443,
          path: parsed.pathname + parsed.search,
          method: 'GET',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 (compatible; Ghostwriter/2.0)',
            Accept:
              'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,application/json;q=0.5,*/*;q=0.1',
            'Accept-Language': 'en-US,en;q=0.9',
            Connection: 'close',
          },
          // Connection-time socket lookup hook — enforces that the socket connects ONLY
          // to a verified public IP at the exact moment of TCP connection establishment.
          lookup: (hostname, options, callback) => {
            type DnsCb = (err: Error | null, addr?: unknown, fam?: number) => void;
            const cb = callback as DnsCb;

            this.safeDnsLookup(hostname, { all: true })
              .then((addresses) => {
                const list = Array.isArray(addresses) ? addresses : [addresses];
                if (list.length === 0 || !list[0]?.address) {
                  const err = new Error(`DNS resolution returned no addresses for ${hostname}`);
                  return cb(err);
                }
                for (const addr of list) {
                  if (isPrivateOrReservedIp(addr.address)) {
                    const err = new SsrfSecurityError(
                      targetUrl,
                      `Connection aborted: Hostname "${hostname}" resolved to prohibited address "${addr.address}" at connection time.`,
                    );
                    return cb(err);
                  }
                }
                const isAll =
                  typeof options === 'object' &&
                  options !== null &&
                  'all' in options &&
                  (options as { all?: boolean }).all;
                if (isAll) {
                  return cb(null, list);
                }
                const first = list[0]!;
                return cb(null, first.address, first.family);
              })
              .catch((err) => cb(err instanceof Error ? err : new Error(String(err))));
          },
        },
        (res) => {
          const status = res.statusCode ?? 500;

          // Check for redirect
          if ([301, 302, 303, 307, 308].includes(status)) {
            const loc = res.headers.location;
            res.resume(); // discard body
            if (!loc) {
              reject(new FetchError(targetUrl, `Redirect HTTP ${status} missing Location header`));
              return;
            }
            resolve({ status, contentType: '', body: '', location: loc });
            return;
          }

          if (status < 200 || status >= 300) {
            res.resume();
            reject(
              new FetchError(
                targetUrl,
                `Server responded with HTTP ${status}: ${res.statusMessage || ''}`,
                status,
              ),
            );
            return;
          }

          const rawContentType = res.headers['content-type'] || 'text/plain';
          const contentType = rawContentType.split(';')[0]?.trim().toLowerCase() || 'text/plain';

          if (!this.isAllowedContentType(contentType)) {
            res.resume();
            reject(
              new FetchError(
                targetUrl,
                `Disallowed non-text content type "${contentType}". Only textual content is supported.`,
              ),
            );
            return;
          }

          const contentLengthHeader = res.headers['content-length'];
          if (contentLengthHeader) {
            const len = parseInt(contentLengthHeader, 10);
            if (!isNaN(len) && len > this.maxBytes) {
              res.resume();
              reject(
                new FetchError(
                  targetUrl,
                  `Content length ${len} exceeds maximum permitted size of ${this.maxBytes} bytes`,
                ),
              );
              return;
            }
          }

          // Read streamed response chunks with strict byte counter
          let accumulatedBytes = 0;
          const chunks: Buffer[] = [];

          res.on('data', (chunk: Buffer) => {
            accumulatedBytes += chunk.length;
            if (accumulatedBytes > this.maxBytes) {
              res.destroy();
              req.destroy();
              if (!isSettled) {
                isSettled = true;
                reject(
                  new FetchError(
                    targetUrl,
                    `Response exceeded maximum permitted size of ${this.maxBytes} bytes (streamed chunk limit enforced)`,
                  ),
                );
              }
              return;
            }
            chunks.push(chunk);
          });

          res.on('end', () => {
            if (!isSettled) {
              isSettled = true;
              const fullBuffer = Buffer.concat(chunks);
              resolve({
                status,
                contentType,
                body: fullBuffer.toString('utf8'),
              });
            }
          });

          res.on('error', (err) => {
            if (!isSettled) {
              isSettled = true;
              reject(new FetchError(targetUrl, `Response stream error: ${err.message}`));
            }
          });
        },
      );

      req.setTimeout(timeoutMs, () => {
        req.destroy();
        if (!isSettled) {
          isSettled = true;
          reject(new FetchTimeoutError(targetUrl, timeoutMs));
        }
      });

      req.on('error', (err) => {
        if (!isSettled) {
          isSettled = true;
          if (err instanceof SsrfSecurityError) {
            reject(err);
          } else {
            reject(new FetchError(targetUrl, `Failed to connect to ${targetUrl}: ${err.message}`));
          }
        }
      });

      req.end();
    });
  }

  /**
   * Fetch implementation when a custom fetch function is injected (e.g. unit tests / mocks).
   */
  private async executeCustomFetch(
    targetUrl: string,
    timeoutMs: number,
  ): Promise<{ status: number; contentType: string; body: string; location?: string }> {
    if (!this.fetchFn) throw new Error('fetchFn is not defined');

    let response: Response;
    try {
      response = await this.fetchFn(targetUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'Ghostwriter-Investigator/2.0 (Security & Context Verification)',
          Accept: 'text/html,text/plain,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'TimeoutError') {
        throw new FetchTimeoutError(targetUrl, timeoutMs);
      }
      throw new FetchError(
        targetUrl,
        `Failed to connect to ${targetUrl}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const loc = response.headers.get('location');
      return { status: response.status, contentType: '', body: '', location: loc || undefined };
    }

    if (!response.ok) {
      throw new FetchError(
        targetUrl,
        `Server responded with HTTP ${response.status}: ${response.statusText}`,
        response.status,
      );
    }

    const rawContentType = response.headers.get('content-type') || 'text/plain';
    const contentType = rawContentType.split(';')[0]?.trim().toLowerCase() || 'text/plain';

    if (!this.isAllowedContentType(contentType)) {
      throw new FetchError(
        targetUrl,
        `Disallowed non-text content type "${contentType}". Only textual content is supported.`,
      );
    }

    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader) {
      const len = parseInt(contentLengthHeader, 10);
      if (!isNaN(len) && len > this.maxBytes) {
        throw new FetchError(
          targetUrl,
          `Content length ${len} exceeds maximum permitted size of ${this.maxBytes} bytes`,
        );
      }
    }

    // Read streamed chunks if response.body provides a stream reader
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      let totalBytes = 0;
      const chunks: Uint8Array[] = [];

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > this.maxBytes) {
          await reader.cancel();
          throw new FetchError(
            targetUrl,
            `Response exceeded maximum permitted size of ${this.maxBytes} bytes (streamed chunk limit enforced)`,
          );
        }
        chunks.push(value);
      }

      const totalBuffer = Buffer.concat(chunks);
      return {
        status: response.status,
        contentType,
        body: totalBuffer.toString('utf8'),
      };
    }

    // Fallback: text() method
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > this.maxBytes) {
      throw new FetchError(
        targetUrl,
        `Response exceeded maximum permitted size of ${this.maxBytes} bytes`,
      );
    }

    return {
      status: response.status,
      contentType,
      body: text,
    };
  }

  async fetchUrl(url: string, timeoutMs?: number): Promise<IFetchedContent> {
    const effectiveTimeout = timeoutMs ?? this.defaultTimeoutMs;
    let currentUrl = url;
    let redirectCount = 0;

    while (redirectCount <= this.maxRedirects) {
      await this.assertSafeTarget(currentUrl);

      const res = this.fetchFn
        ? await this.executeCustomFetch(currentUrl, effectiveTimeout)
        : await this.executeNativeHttps(currentUrl, effectiveTimeout);

      if (res.location) {
        redirectCount++;
        if (redirectCount > this.maxRedirects) {
          throw new FetchError(url, `Exceeded maximum redirect limit of ${this.maxRedirects}`);
        }

        let newTarget: string;
        try {
          newTarget = new URL(res.location, currentUrl).href;
        } catch {
          throw new FetchError(currentUrl, `Invalid redirect Location header: "${res.location}"`);
        }

        // Revalidate that redirect destination is strictly HTTPS
        const parsed = new URL(newTarget);
        if (parsed.protocol !== 'https:') {
          throw new SsrfSecurityError(
            newTarget,
            `Redirect to non-https protocol "${parsed.protocol}" is prohibited.`,
          );
        }

        currentUrl = newTarget;
        continue;
      }

      // Process textual content
      let snapshotText: string;
      if (
        res.contentType === 'text/html' ||
        res.contentType === 'application/xhtml+xml' ||
        res.body.includes('<html')
      ) {
        snapshotText = extractTextFromHtml(res.body);
      } else {
        snapshotText = res.body;
      }

      const retrievedAt = new Date().toISOString();
      const sha256 = createHash('sha256').update(snapshotText, 'utf8').digest('hex');

      return {
        url: currentUrl,
        status: res.status,
        contentType: res.contentType,
        body: snapshotText,
        sha256,
        retrievedAt,
      };
    }

    throw new FetchError(url, `Exceeded maximum redirect limit of ${this.maxRedirects}`);
  }
}
