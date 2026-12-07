import { PassThrough } from 'node:stream';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  FetchError,
  readBoundedBody,
  SafeContentFetchProvider,
  SsrfSecurityError,
  validateUrlForSsrf,
} from '../src';

const PUBLIC_DNS = async () => [{ address: '93.184.216.34', family: 4 }];

function streamOf(buffer: Buffer, chunkSize = 16 * 1024): PassThrough {
  const s = new PassThrough();
  setImmediate(() => {
    for (let i = 0; i < buffer.length; i += chunkSize) s.write(buffer.subarray(i, i + chunkSize));
    s.end();
  });
  return s;
}

describe('Phase 7: bounded body decoding (zip-bomb protection)', () => {
  const limits = { maxBytes: 2 * 1024 * 1024, maxDecodedBytes: 1024 * 1024 };

  it('rejects a gzip bomb once decoded bytes pass the decoded limit', async () => {
    const bomb = zlib.gzipSync(Buffer.alloc(64 * 1024 * 1024, 0x41));
    expect(bomb.length).toBeLessThan(limits.maxBytes); // small on the wire
    const source = streamOf(bomb);
    await expect(readBoundedBody(source, 'gzip', limits)).rejects.toThrow(
      /Decoded response exceeded maximum permitted size of 1048576 bytes/,
    );
    expect(source.destroyed).toBe(true);
  });

  it('rejects a brotli bomb and a deflate bomb the same way', async () => {
    const big = Buffer.alloc(32 * 1024 * 1024, 0x20);
    await expect(
      readBoundedBody(streamOf(zlib.brotliCompressSync(big)), 'br', limits),
    ).rejects.toThrow(/Decoded response exceeded/);
    await expect(
      readBoundedBody(streamOf(zlib.deflateSync(big)), 'deflate', limits),
    ).rejects.toThrow(/Decoded response exceeded/);
  });

  it('rejects an uncompressed body over the received-bytes limit', async () => {
    const wide = { maxBytes: 2 * 1024 * 1024, maxDecodedBytes: 8 * 1024 * 1024 };
    await expect(
      readBoundedBody(streamOf(Buffer.alloc(3 * 1024 * 1024, 0x41)), 'identity', wide),
    ).rejects.toThrow(/^Response exceeded maximum permitted size of 2097152 bytes/);
    // With the default (decoded limit below the wire limit) the lower limit applies first.
    await expect(
      readBoundedBody(streamOf(Buffer.alloc(3 * 1024 * 1024, 0x41)), 'identity', limits),
    ).rejects.toThrow(/Decoded response exceeded maximum permitted size of 1048576 bytes/);
  });

  it('decodes gzip, deflate and br bodies within the limits', async () => {
    const html = Buffer.from('<html><body><p>Verbatim text — UTF-8 ✓</p></body></html>');
    for (const [enc, data] of [
      ['gzip', zlib.gzipSync(html)],
      ['x-gzip', zlib.gzipSync(html)],
      ['deflate', zlib.deflateSync(html)],
      ['br', zlib.brotliCompressSync(html)],
      ['identity', html],
      ['', html],
    ] as const) {
      const out = await readBoundedBody(streamOf(data), enc, limits);
      expect(out.toString('utf8')).toBe(html.toString('utf8'));
    }
  });

  it('rejects unknown encodings and corrupt compressed data', async () => {
    await expect(readBoundedBody(streamOf(Buffer.from('x')), 'compress', limits)).rejects.toThrow(
      /Unsupported content encoding/,
    );
    await expect(
      readBoundedBody(streamOf(Buffer.from('this is not gzip data at all')), 'gzip', limits),
    ).rejects.toThrow(/could not be decoded/);
  });
});

describe('Phase 7: fetchRawDocument keeps every SSRF control', () => {
  const htmlResponse = (body = '<html><body><p>Hello</p></body></html>', status = 200) =>
    new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });

  it('returns the final URL, redirect count and body, and never sends credentials', async () => {
    const seen: RequestInit[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push(init ?? {});
      if (url === 'https://example.org/a') {
        return new Response(null, { status: 301, headers: { location: '/b' } });
      }
      return htmlResponse();
    }) as unknown as typeof fetch;
    const fetcher = new SafeContentFetchProvider({ fetchFn, dnsLookupFn: PUBLIC_DNS });
    const raw = await fetcher.fetchRawDocument('https://example.org/a', 5_000);
    expect(raw.requestedUrl).toBe('https://example.org/a');
    expect(raw.finalUrl).toBe('https://example.org/b');
    expect(raw.redirectCount).toBe(1);
    expect(raw.contentType).toBe('text/html');
    expect(raw.body).toContain('Hello');
    for (const init of seen) {
      expect(init.credentials).toBe('omit');
      expect(init.redirect).toBe('manual');
      const headers = new Headers(init.headers);
      expect(headers.get('cookie')).toBeNull();
      expect(headers.get('authorization')).toBeNull();
    }
  });

  it('rejects a redirect to http, to a private address and to a host that resolves privately', async () => {
    const redirectTo = (location: string) =>
      (async () =>
        new Response(null, { status: 302, headers: { location } })) as unknown as typeof fetch;

    await expect(
      new SafeContentFetchProvider({
        fetchFn: redirectTo('http://example.org/'),
        dnsLookupFn: PUBLIC_DNS,
      }).fetchRawDocument('https://example.org/', 5_000),
    ).rejects.toBeInstanceOf(SsrfSecurityError);

    await expect(
      new SafeContentFetchProvider({
        fetchFn: redirectTo('https://169.254.169.254/latest/meta-data/'),
        dnsLookupFn: PUBLIC_DNS,
      }).fetchRawDocument('https://example.org/', 5_000),
    ).rejects.toBeInstanceOf(SsrfSecurityError);

    // DNS rebinding across hops: the first host is public, the redirect target resolves to 10/8.
    const dns = async (host: string) =>
      host === 'internal.example.net'
        ? [{ address: '10.0.0.7', family: 4 }]
        : [{ address: '93.184.216.34', family: 4 }];
    await expect(
      new SafeContentFetchProvider({
        fetchFn: redirectTo('https://internal.example.net/admin'),
        dnsLookupFn: dns,
      }).fetchRawDocument('https://example.org/', 5_000),
    ).rejects.toBeInstanceOf(SsrfSecurityError);
  });

  it('rejects addresses with embedded credentials before any request', async () => {
    let called = false;
    const fetchFn = (async () => {
      called = true;
      return htmlResponse();
    }) as unknown as typeof fetch;
    const fetcher = new SafeContentFetchProvider({ fetchFn, dnsLookupFn: PUBLIC_DNS });
    expect(validateUrlForSsrf('https://user:pass@example.org/').isSafe).toBe(false);
    await expect(
      fetcher.fetchRawDocument('https://user:pass@example.org/', 5_000),
    ).rejects.toBeInstanceOf(SsrfSecurityError);
    expect(called).toBe(false);
  });

  it('rejects non-text content, oversize bodies and too many redirects', async () => {
    const image = (async () =>
      new Response(new Uint8Array([0x89, 0x50]), {
        headers: { 'content-type': 'image/png' },
      })) as unknown as typeof fetch;
    await expect(
      new SafeContentFetchProvider({ fetchFn: image, dnsLookupFn: PUBLIC_DNS }).fetchRawDocument(
        'https://example.org/',
        5_000,
      ),
    ).rejects.toThrow(/Disallowed non-text content type/);

    const big = (async () => htmlResponse('x'.repeat(4096))) as unknown as typeof fetch;
    await expect(
      new SafeContentFetchProvider({
        fetchFn: big,
        dnsLookupFn: PUBLIC_DNS,
        maxBytes: 1024,
      }).fetchRawDocument('https://example.org/', 5_000),
    ).rejects.toThrow(/exceeded maximum permitted size/);

    let n = 0;
    const loop = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: `/r${++n}` },
      })) as unknown as typeof fetch;
    await expect(
      new SafeContentFetchProvider({
        fetchFn: loop,
        dnsLookupFn: PUBLIC_DNS,
        maxRedirects: 2,
      }).fetchRawDocument('https://example.org/', 5_000),
    ).rejects.toBeInstanceOf(FetchError);
  });

  it('passes the caller signal to the request and stops when it aborts', async () => {
    let received: AbortSignal | undefined;
    const fetchFn = ((_url: string, init?: RequestInit) => {
      received = init?.signal ?? undefined;
      return new Promise<Response>((_r, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          {
            once: true,
          },
        );
      });
    }) as unknown as typeof fetch;
    const fetcher = new SafeContentFetchProvider({ fetchFn, dnsLookupFn: PUBLIC_DNS });
    const controller = new AbortController();
    const pending = fetcher.fetchRawDocument('https://example.org/', 10_000, {
      signal: controller.signal,
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(received).toBeDefined();
    controller.abort();
    await expect(pending).rejects.toBeDefined();
    expect(received?.aborted).toBe(true);
  });

  it('reports HTTP 401/402/403 with the status code so callers do not retry or bypass', async () => {
    for (const status of [401, 402, 403]) {
      const fetchFn = (async () => htmlResponse('denied', status)) as unknown as typeof fetch;
      const err = await new SafeContentFetchProvider({ fetchFn, dnsLookupFn: PUBLIC_DNS })
        .fetchRawDocument('https://example.org/', 5_000)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(FetchError);
      expect((err as FetchError).statusCode).toBe(status);
    }
  });
});
