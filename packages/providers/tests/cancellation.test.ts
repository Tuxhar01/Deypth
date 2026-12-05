import { describe, expect, it } from 'vitest';
import {
  createSearchProvider,
  extractPageMetadata,
  FetchTimeoutError,
  SafeContentFetchProvider,
  SearchProviderError,
  SsrfSecurityError,
} from '../src';

const PUBLIC_DNS = async () => [{ address: '93.184.216.34', family: 4 }];

/** A fetch that never answers until its signal aborts. */
function hangingFetch(): { fetchFn: typeof fetch; started: () => boolean } {
  let started = false;
  const fetchFn = ((_url: unknown, init?: RequestInit) => {
    started = true;
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) return;
      const fail = () => {
        const reason: unknown = signal.reason;
        reject(reason instanceof Error ? reason : new DOMException('Aborted', 'AbortError'));
      };
      if (signal.aborted) fail();
      else signal.addEventListener('abort', fail, { once: true });
    });
  }) as typeof fetch;
  return { fetchFn, started: () => started };
}

describe('Phase 5A: search cancellation propagates after dispatch', () => {
  for (const provider of ['brave', 'tavily', 'serper'] as const) {
    it(`${provider}: aborting an in-flight search rejects with the abort reason, not a provider error`, async () => {
      const { fetchFn, started } = hangingFetch();
      const search = createSearchProvider({ provider, apiKey: 'test-key', fetchFn });
      const controller = new AbortController();
      const deadlineError = new Error('Investigation exceeded the service deadline.');
      deadlineError.name = 'InvestigationDeadlineExceededError';

      const pending = search.search('query', 3, { signal: controller.signal });
      await new Promise((r) => setTimeout(r, 10));
      expect(started()).toBe(true);
      controller.abort(deadlineError);

      const err = await pending.catch((e) => e);
      expect(err).toBe(deadlineError);
      expect(err).not.toBeInstanceOf(SearchProviderError);
    });

    it(`${provider}: a signal that is already aborted never dispatches a request`, async () => {
      const { fetchFn, started } = hangingFetch();
      const search = createSearchProvider({ provider, apiKey: 'test-key', fetchFn });
      const controller = new AbortController();
      controller.abort();
      await expect(search.search('query', 3, { signal: controller.signal })).rejects.toBeDefined();
      expect(started()).toBe(false);
    });
  }
});

describe('Phase 5A: fetch cancellation and total deadline', () => {
  it('aborting during a fetch rejects promptly with the abort reason', async () => {
    const { fetchFn } = hangingFetch();
    const fetcher = new SafeContentFetchProvider({ fetchFn, dnsLookupFn: PUBLIC_DNS });
    const controller = new AbortController();
    const reason = new Error('cancelled by caller');
    reason.name = 'AbortError';

    const pending = fetcher.fetchUrl('https://example.org/page', 30_000, {
      signal: controller.signal,
    });
    await new Promise((r) => setTimeout(r, 10));
    const startedAbort = Date.now();
    controller.abort(reason);

    const err = await pending.catch((e) => e);
    expect(err).toBe(reason);
    expect(Date.now() - startedAbort).toBeLessThan(500);
  });

  it('aborting during DNS resolution cancels the fetch', async () => {
    const neverResolves = () => new Promise<Array<{ address: string; family: number }>>(() => {});
    const fetcher = new SafeContentFetchProvider({
      fetchFn: (async () => new Response('x')) as typeof fetch,
      dnsLookupFn: neverResolves,
    });
    const controller = new AbortController();
    const pending = fetcher.fetchUrl('https://example.org/', 30_000, {
      signal: controller.signal,
    });
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    await expect(pending).rejects.toBeDefined();
  });

  it('enforces one total deadline across the whole redirect chain', async () => {
    let hops = 0;
    const slowRedirects = (async (url: string | URL | Request) => {
      hops++;
      await new Promise((r) => setTimeout(r, 70));
      return new Response(null, {
        status: 302,
        headers: { location: `https://hop${hops}.example.org/next` },
      });
      void url;
    }) as typeof fetch;

    const fetcher = new SafeContentFetchProvider({
      fetchFn: slowRedirects,
      dnsLookupFn: PUBLIC_DNS,
      maxRedirects: 10,
    });

    const started = Date.now();
    const err = await fetcher.fetchUrl('https://example.org/start', 200).catch((e) => e);
    const elapsed = Date.now() - started;

    expect(err).toBeInstanceOf(FetchTimeoutError);
    // Each hop alone is under the per-request limit. The chain as a whole is not allowed to exceed it.
    expect(elapsed).toBeLessThan(400);
    expect(hops).toBeLessThanOrEqual(4);
  });

  it('honors an absolute deadline passed by the caller', async () => {
    // A real fetch honors its signal. The provider must derive that signal from the absolute deadline.
    const { fetchFn } = hangingFetch();
    const fetcher = new SafeContentFetchProvider({ fetchFn, dnsLookupFn: PUBLIC_DNS });
    const started = Date.now();
    const err = await fetcher
      .fetchUrl('https://example.org/', 30_000, { deadlineEpochMs: Date.now() + 60 })
      .catch((e) => e);
    expect(err).toBeInstanceOf(FetchTimeoutError);
    expect(Date.now() - started).toBeLessThan(300);
  });

  it('still blocks SSRF redirect targets when a signal and deadline are supplied', async () => {
    const redirectToMetadata = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://169.254.169.254/latest/meta-data' },
      })) as typeof fetch;
    const fetcher = new SafeContentFetchProvider({
      fetchFn: redirectToMetadata,
      dnsLookupFn: PUBLIC_DNS,
    });
    const controller = new AbortController();
    await expect(
      fetcher.fetchUrl('https://example.org/', 5_000, {
        signal: controller.signal,
        deadlineEpochMs: Date.now() + 5_000,
      }),
    ).rejects.toBeInstanceOf(SsrfSecurityError);
  });

  it('still blocks a hostname that resolves to a private address when a signal is supplied', async () => {
    const privateDns = async () => [{ address: '10.0.0.5', family: 4 }];
    const fetcher = new SafeContentFetchProvider({
      fetchFn: (async () => new Response('x')) as typeof fetch,
      dnsLookupFn: privateDns,
    });
    await expect(
      fetcher.fetchUrl('https://rebind.example.org/', 5_000, {
        signal: new AbortController().signal,
      }),
    ).rejects.toBeInstanceOf(SsrfSecurityError);
  });

  it('still blocks redirects to non-https destinations', async () => {
    const toHttp = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'http://example.org/insecure' },
      })) as typeof fetch;
    const fetcher = new SafeContentFetchProvider({ fetchFn: toHttp, dnsLookupFn: PUBLIC_DNS });
    await expect(fetcher.fetchUrl('https://example.org/', 5_000)).rejects.toBeInstanceOf(
      SsrfSecurityError,
    );
  });
});

describe('Phase 5A: page metadata is observation only', () => {
  it('extracts canonical and bounded outbound links without interpreting them', () => {
    const html = `<html><head>
      <link rel="canonical" href="/articles/original" />
    </head><body>
      <a href="https://other.example.com/page">other</a>
      <a href="#fragment">skip</a>
      <a href="javascript:alert(1)">skip</a>
    </body></html>`;
    const meta = extractPageMetadata(html, 'https://site.example.org/copy');
    expect(meta.canonicalUrl).toBe('https://site.example.org/articles/original');
    expect(meta.outboundLinkUrls).toEqual(['https://other.example.com/page']);
  });

  it('caps the number of recorded outbound links', () => {
    const anchors = Array.from({ length: 500 }, (_, i) => `<a href="https://x.test/${i}">l</a>`);
    const meta = extractPageMetadata(anchors.join(''), 'https://site.example.org/');
    expect(meta.outboundLinkUrls?.length).toBe(100);
  });
});
