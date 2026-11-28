import https from 'node:https';
import { describe, expect, it, vi } from 'vitest';
import {
  BraveSearchProvider,
  createSearchProvider,
  extractTextFromHtml,
  FetchError,
  GeminiAuthError,
  GeminiLLMProvider,
  GeminiProviderError,
  GeminiRateLimitError,
  isPrivateOrReservedIp,
  MalformedModelOutputError,
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
  parseRetryAfter,
  SafeContentFetchProvider,
  SearchAuthError,
  SerperSearchProvider,
  SsrfSecurityError,
  TavilySearchProvider,
} from '../src';

type DnsLookupFn = (
  hostname: string,
  options: { all: boolean },
) => Promise<Array<{ address: string; family: number }>>;

describe('GeminiLLMProvider', () => {
  it('throws GeminiAuthError when API key is missing', async () => {
    const originalEnv = process.env['GEMINI_API_KEY'];
    delete process.env['GEMINI_API_KEY'];
    try {
      const provider = new GeminiLLMProvider();
      await expect(provider.generateText('hello')).rejects.toThrow(GeminiAuthError);
    } finally {
      if (originalEnv) process.env['GEMINI_API_KEY'] = originalEnv;
    }
  });

  it('generates text successfully using mock fetch', async () => {
    const mockFetch = async () => {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: 'Paris is the capital of France.' }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const provider = new GeminiLLMProvider({
      apiKey: 'test-api-key',
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const result = await provider.generateText('What is the capital of France?');
    expect(result).toBe('Paris is the capital of France.');
  });

  it('respects GEMINI_MODEL environment variable and options.model', async () => {
    let capturedUrl = '';
    const mockFetch = async (url: string | URL | Request) => {
      capturedUrl = String(url);
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'response' }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const originalModel = process.env['GEMINI_MODEL'];
    process.env['GEMINI_MODEL'] = 'gemini-2.5-pro-custom';
    try {
      const provider = new GeminiLLMProvider({
        apiKey: 'test-api-key',
        fetchFn: mockFetch as unknown as typeof fetch,
      });
      await provider.generateText('hello');
      expect(capturedUrl).toContain('models/gemini-2.5-pro-custom:generateContent');
    } finally {
      if (originalModel) process.env['GEMINI_MODEL'] = originalModel;
      else delete process.env['GEMINI_MODEL'];
    }
  });

  it('generates structured output and strips markdown codeblock fences', async () => {
    const mockFetch = async () => {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: '```json\n{"claims": ["Claim 1", "Claim 2"]}\n```' }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const provider = new GeminiLLMProvider({
      apiKey: 'test-api-key',
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const result = await provider.generateStructured<{ claims: string[] }>(
      'Extract claims',
      '{"claims": string[]}',
    );

    expect(result).toEqual({ claims: ['Claim 1', 'Claim 2'] });
  });

  it('handles HTTP 429 rate limit with GeminiRateLimitError', async () => {
    const mockFetch = async () => {
      return new Response('Rate limit reached', { status: 429 });
    };

    const provider = new GeminiLLMProvider({
      apiKey: 'test-api-key',
      fetchFn: mockFetch as unknown as typeof fetch,
      baseDelayMs: 0,
      sleepFn: async () => {},
    });

    await expect(provider.generateText('test')).rejects.toThrow(GeminiRateLimitError);
  });

  describe('parseRetryAfter', () => {
    it('parses valid integer seconds into milliseconds', () => {
      expect(parseRetryAfter('5')).toBe(5000);
      expect(parseRetryAfter(' 12 ')).toBe(12000);
      expect(parseRetryAfter('0')).toBe(0);
    });

    it('parses valid HTTP-Date into milliseconds offset from now', () => {
      const futureDate = new Date(Date.now() + 10000).toUTCString();
      const parsed = parseRetryAfter(futureDate);
      expect(parsed).not.toBeNull();
      expect(parsed).toBeGreaterThan(8000);
      expect(parsed).toBeLessThanOrEqual(10000);
    });

    it('returns null for missing, empty, or invalid headers', () => {
      expect(parseRetryAfter(undefined)).toBeNull();
      expect(parseRetryAfter(null)).toBeNull();
      expect(parseRetryAfter('')).toBeNull();
      expect(parseRetryAfter('   ')).toBeNull();
      expect(parseRetryAfter('invalid-date-string')).toBeNull();
      expect(parseRetryAfter('-5')).toBeNull();
    });
  });

  describe('GeminiLLMProvider Retry & Error Handling', () => {
    it('retries on HTTP 429 with Retry-After header and succeeds', async () => {
      let callCount = 0;
      const sleepDelays: number[] = [];

      const mockFetch = async () => {
        callCount++;
        if (callCount === 1) {
          return new Response('Rate limit reached', {
            status: 429,
            headers: { 'Retry-After': '2' },
          });
        }
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Recovered after rate limit' }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      };

      const provider = new GeminiLLMProvider({
        apiKey: 'test-api-key',
        fetchFn: mockFetch as unknown as typeof fetch,
        maxRetries: 2,
        baseDelayMs: 50,
        sleepFn: async (ms) => {
          sleepDelays.push(ms);
        },
      });

      const result = await provider.generateText('test query');
      expect(result).toBe('Recovered after rate limit');
      expect(callCount).toBe(2);
      expect(sleepDelays).toEqual([2000]); // Respected 2 seconds Retry-After
    });

    it('exhausts retries on repeated HTTP 429 and throws GeminiRateLimitError', async () => {
      let callCount = 0;
      const sleepDelays: number[] = [];

      const mockFetch = async () => {
        callCount++;
        return new Response('Rate limit reached', { status: 429 });
      };

      const provider = new GeminiLLMProvider({
        apiKey: 'test-api-key',
        fetchFn: mockFetch as unknown as typeof fetch,
        maxRetries: 2,
        baseDelayMs: 10,
        sleepFn: async (ms) => {
          sleepDelays.push(ms);
        },
      });

      await expect(provider.generateText('test query')).rejects.toThrow(GeminiRateLimitError);
      expect(callCount).toBe(3); // Attempt 0, attempt 1, attempt 2
      expect(sleepDelays).toHaveLength(2); // Slept twice
    });

    it('retries on HTTP 503 spike and recovers on second attempt', async () => {
      let callCount = 0;
      const sleepDelays: number[] = [];

      const mockFetch = async () => {
        callCount++;
        if (callCount === 1) {
          return new Response('High demand spike', { status: 503 });
        }
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Recovered from 503' }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      };

      const provider = new GeminiLLMProvider({
        apiKey: 'test-api-key',
        fetchFn: mockFetch as unknown as typeof fetch,
        maxRetries: 2,
        baseDelayMs: 10,
        sleepFn: async (ms) => {
          sleepDelays.push(ms);
        },
      });

      const result = await provider.generateText('test query');
      expect(result).toBe('Recovered from 503');
      expect(callCount).toBe(2);
      expect(sleepDelays).toHaveLength(1);
    });

    it('exhausts retries on repeated HTTP 503 and throws GeminiProviderError with isRetryable=true', async () => {
      let callCount = 0;

      const mockFetch = async () => {
        callCount++;
        return new Response('Service Unavailable', {
          status: 503,
          statusText: 'Service Unavailable',
        });
      };

      const provider = new GeminiLLMProvider({
        apiKey: 'test-api-key',
        fetchFn: mockFetch as unknown as typeof fetch,
        maxRetries: 2,
        baseDelayMs: 0,
        sleepFn: async () => {},
      });

      await expect(provider.generateText('test query')).rejects.toThrow(GeminiProviderError);
      expect(callCount).toBe(3);
    });

    it('does NOT retry non-retryable HTTP 401, 403, 400, or standard 404', async () => {
      const nonRetryableStatuses = [400, 401, 403, 404];

      for (const status of nonRetryableStatuses) {
        let callCount = 0;
        const mockFetch = async () => {
          callCount++;
          return new Response('Client error', { status, statusText: 'Client Error' });
        };

        const provider = new GeminiLLMProvider({
          apiKey: 'test-api-key',
          fetchFn: mockFetch as unknown as typeof fetch,
          maxRetries: 2,
          baseDelayMs: 0,
          sleepFn: async () => {},
        });

        if (status === 401 || status === 403) {
          await expect(provider.generateText('test')).rejects.toThrow(GeminiAuthError);
        } else {
          await expect(provider.generateText('test')).rejects.toThrow(GeminiProviderError);
        }

        // Must fail immediately on attempt 0 without retrying!
        expect(callCount).toBe(1);
      }
    });

    it('retries on network timeout and succeeds on retry', async () => {
      let callCount = 0;

      const mockFetch = async () => {
        callCount++;
        if (callCount === 1) {
          const timeoutErr = new Error('The operation was aborted due to timeout');
          timeoutErr.name = 'TimeoutError';
          throw timeoutErr;
        }
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Recovered from timeout' }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      };

      const provider = new GeminiLLMProvider({
        apiKey: 'test-api-key',
        fetchFn: mockFetch as unknown as typeof fetch,
        maxRetries: 2,
        baseDelayMs: 0,
        sleepFn: async () => {},
      });

      const result = await provider.generateText('test');
      expect(result).toBe('Recovered from timeout');
      expect(callCount).toBe(2);
    });
  });

  it('throws MalformedModelOutputError on invalid JSON in structured generation', async () => {
    const mockFetch = async () => {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: 'This is not JSON at all' }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const provider = new GeminiLLMProvider({
      apiKey: 'test-api-key',
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    await expect(provider.generateStructured('Extract claims', 'schema')).rejects.toThrow(
      MalformedModelOutputError,
    );
  });
});

describe('Search Providers', () => {
  it('BraveSearchProvider correctly parses search results', async () => {
    const mockFetch = async () => {
      return new Response(
        JSON.stringify({
          web: {
            results: [
              {
                title: 'Eiffel Tower History',
                url: 'https://example.com/eiffel',
                description: 'The Eiffel Tower remains in Paris.',
                page_age: '2024-01-01',
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const provider = new BraveSearchProvider({
      apiKey: 'test-brave-key',
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const results = await provider.search('Eiffel Tower Paris');
    expect(results).toHaveLength(1);
    expect(results[0]?.title).toBe('Eiffel Tower History');
    expect(results[0]?.url).toBe('https://example.com/eiffel');
    expect(results[0]?.snippet).toContain('Paris');
  });

  it('TavilySearchProvider correctly parses search results', async () => {
    const mockFetch = async () => {
      return new Response(
        JSON.stringify({
          results: [
            {
              title: 'Tavily Result',
              url: 'https://example.com/tavily',
              content: 'Tavily snippet text',
              published_date: '2024-02-01',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const provider = new TavilySearchProvider({
      apiKey: 'test-tavily-key',
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const results = await provider.search('query');
    expect(results).toHaveLength(1);
    expect(results[0]?.snippet).toBe('Tavily snippet text');
  });

  it('SerperSearchProvider correctly parses search results', async () => {
    const mockFetch = async () => {
      return new Response(
        JSON.stringify({
          organic: [
            {
              title: 'Serper Result',
              link: 'https://example.com/serper',
              snippet: 'Serper snippet text',
              date: '2024-03-01',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const provider = new SerperSearchProvider({
      apiKey: 'test-serper-key',
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const results = await provider.search('query');
    expect(results).toHaveLength(1);
    expect(results[0]?.url).toBe('https://example.com/serper');
  });

  it('createSearchProvider throws SearchAuthError if key is absent', async () => {
    const originalBrave = process.env['BRAVE_SEARCH_API_KEY'];
    delete process.env['BRAVE_SEARCH_API_KEY'];
    try {
      const provider = createSearchProvider({ provider: 'brave' });
      await expect(provider.search('test')).rejects.toThrow(SearchAuthError);
    } finally {
      if (originalBrave) process.env['BRAVE_SEARCH_API_KEY'] = originalBrave;
    }
  });
});

describe('SafeContentFetchProvider & SSRF Protection', () => {
  it('correctly identifies private or reserved IP ranges', () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('10.0.1.5')).toBe(true);
    expect(isPrivateOrReservedIp('172.20.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true); // Cloud metadata
    expect(isPrivateOrReservedIp('100.64.0.1')).toBe(true); // CGNAT
    expect(isPrivateOrReservedIp('0.0.0.0')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
    expect(isPrivateOrReservedIp('fc00::1')).toBe(true);
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);
    expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);
  });

  it('extracts readable text from HTML cleanly', () => {
    const html = `
      <html>
        <head><title>Test Page</title><style>.hidden { display: none; }</style></head>
        <body>
          <script>console.log("ignore me");</script>
          <h1>Headline Title</h1>
          <p>Paragraph one with &amp; entity.</p>
          <noscript>Please enable JS</noscript>
          <div>Paragraph two with <strong>bold</strong> words.</div>
        </body>
      </html>
    `;

    const text = extractTextFromHtml(html);
    expect(text).toContain('Headline Title');
    expect(text).toContain('Paragraph one with & entity.');
    expect(text).toContain('Paragraph two with bold words.');
    expect(text).not.toContain('console.log');
    expect(text).not.toContain('.hidden');
    expect(text).not.toContain('Please enable JS');
  });

  it('strictly rejects non-HTTPS protocols (HTTP rejection)', async () => {
    const fetcher = new SafeContentFetchProvider();
    await expect(fetcher.fetchUrl('http://example.com/page')).rejects.toThrow(SsrfSecurityError);
    await expect(fetcher.fetchUrl('ftp://example.com/file')).rejects.toThrow(SsrfSecurityError);
  });

  it('rejects SSRF attempts directly in URL', async () => {
    const fetcher = new SafeContentFetchProvider();
    await expect(fetcher.fetchUrl('https://127.0.0.1/admin')).rejects.toThrow(SsrfSecurityError);
    await expect(fetcher.fetchUrl('https://169.254.169.254/latest/meta-data')).rejects.toThrow(
      SsrfSecurityError,
    );
    await expect(fetcher.fetchUrl('https://localhost:8080/secret')).rejects.toThrow(
      SsrfSecurityError,
    );
  });

  it('rejects IPv6 loopback, link-local, and IPv4-mapped IPv6 targets', async () => {
    const fetcher = new SafeContentFetchProvider();
    await expect(fetcher.fetchUrl('https://[::1]/')).rejects.toThrow(SsrfSecurityError);
    await expect(fetcher.fetchUrl('https://[fe80::1]/')).rejects.toThrow(SsrfSecurityError);
    await expect(fetcher.fetchUrl('https://[fc00::1]/')).rejects.toThrow(SsrfSecurityError);
    await expect(fetcher.fetchUrl('https://[::ffff:127.0.0.1]/')).rejects.toThrow(
      SsrfSecurityError,
    );
  });

  it('rejects hostnames that resolve to private IPs via DNS', async () => {
    const fakeDns: DnsLookupFn = async () => [{ address: '10.0.0.1', family: 4 }];
    const fetcher = new SafeContentFetchProvider({
      dnsLookupFn: fakeDns,
    });

    await expect(fetcher.fetchUrl('https://evil-internal-rebinding.com/')).rejects.toThrow(
      SsrfSecurityError,
    );
  });

  it('enforces connection-time DNS rebinding prevention', async () => {
    // Simulate DNS rebinding: first lookup returns public IP, second lookup returns 127.0.0.1
    let lookupCount = 0;
    const rebindingDns: DnsLookupFn = async () => {
      lookupCount++;
      if (lookupCount === 1) {
        return [{ address: '93.184.216.34', family: 4 }]; // Public IP on initial check
      }
      return [{ address: '127.0.0.1', family: 4 }]; // Private IP on socket connection!
    };

    const fetcher = new SafeContentFetchProvider({
      dnsLookupFn: rebindingDns,
    });

    // Connection must be aborted at socket connection time by connection hook
    await expect(fetcher.fetchUrl('https://rebinding-attack.com/')).rejects.toThrow(
      SsrfSecurityError,
    );
  });

  it('rejects redirects that point to private IPs or non-HTTPS destinations', async () => {
    const fakeDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];
    const mockFetch = async (url: string) => {
      if (url === 'https://public-site.com/redirect-to-metadata') {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://169.254.169.254/meta-data' },
        });
      }
      if (url === 'https://public-site.com/redirect-to-http') {
        return new Response(null, {
          status: 302,
          headers: { Location: 'http://insecure-site.com/data' },
        });
      }
      return new Response('OK', { status: 200, headers: { 'Content-Type': 'text/plain' } });
    };

    const fetcher = new SafeContentFetchProvider({
      dnsLookupFn: fakeDns,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    await expect(fetcher.fetchUrl('https://public-site.com/redirect-to-metadata')).rejects.toThrow(
      SsrfSecurityError,
    );
    await expect(fetcher.fetchUrl('https://public-site.com/redirect-to-http')).rejects.toThrow(
      SsrfSecurityError,
    );
  });

  it('rejects redirects pointing to hostnames resolving to private IPs via DNS', async () => {
    const mockDns: DnsLookupFn = async (host: string) => {
      if (host === 'public-domain.com') {
        return [{ address: '93.184.216.34', family: 4 }];
      }
      if (host === 'internal-pivot.corp') {
        return [{ address: '10.0.0.1', family: 4 }];
      }
      return [{ address: '93.184.216.34', family: 4 }];
    };

    const mockFetch = async (url: string) => {
      if (url === 'https://public-domain.com/start') {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://internal-pivot.corp/secret' },
        });
      }
      return new Response('OK', { status: 200, headers: { 'Content-Type': 'text/plain' } });
    };

    const fetcher = new SafeContentFetchProvider({
      dnsLookupFn: mockDns,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    await expect(fetcher.fetchUrl('https://public-domain.com/start')).rejects.toThrow(
      SsrfSecurityError,
    );
  });

  it('preserves TLS hostname verification and rejects certificate validation failures', async () => {
    const fakeDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];
    let capturedOptions: https.RequestOptions | undefined;

    const spy = vi
      .spyOn(https, 'request')
      .mockImplementation((options: unknown, _callback?: unknown) => {
        capturedOptions = options as https.RequestOptions;
        const fakeReq = {
          setTimeout: vi.fn(),
          on: vi.fn((event: string, handler: (err?: unknown) => void) => {
            if (event === 'error') {
              // Simulate TLS certificate hostname verification error from Node.js TLS stack
              setTimeout(() => {
                handler(
                  new Error(
                    "Hostname/IP does not match certificate's altnames: Hostname: example.com is not in the cert's list: other.com (code: ERR_TLS_CERT_ALTNAME_INVALID)",
                  ),
                );
              }, 5);
            }
            return fakeReq;
          }),
          destroy: vi.fn(),
          end: vi.fn(),
        };
        return fakeReq as unknown as ReturnType<typeof https.request>;
      });

    try {
      const fetcher = new SafeContentFetchProvider({
        dnsLookupFn: fakeDns,
      });

      await expect(fetcher.fetchUrl('https://example.com/secure-data')).rejects.toThrow(
        /ERR_TLS_CERT_ALTNAME_INVALID/,
      );

      // Verify request options passed to https.request
      expect(capturedOptions).toBeDefined();
      expect(capturedOptions?.protocol).toBe('https:');
      expect(capturedOptions?.hostname).toBe('example.com'); // Must use domain name for SNI and SAN verification
      expect(capturedOptions?.rejectUnauthorized).not.toBe(false); // TLS certificate validation is never disabled
    } finally {
      spy.mockRestore();
    }
  });

  it('rejects redirects exceeding maximum limit of 3', async () => {
    const fakeDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];
    let redirectHop = 0;
    const mockFetch = async () => {
      redirectHop++;
      return new Response(null, {
        status: 302,
        headers: { Location: `https://public-site.com/redirect-${redirectHop}` },
      });
    };

    const fetcher = new SafeContentFetchProvider({
      maxRedirects: 3,
      dnsLookupFn: fakeDns,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    await expect(fetcher.fetchUrl('https://public-site.com/redirect-0')).rejects.toThrow(
      FetchError,
    );
  });

  it('rejects streamed responses exceeding max bytes', async () => {
    const fakeDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];

    // Create a mock stream that yields 3 chunks of 50 bytes (total 150 bytes)
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(50));
        controller.enqueue(new Uint8Array(50));
        controller.enqueue(new Uint8Array(50));
        controller.close();
      },
    });

    const mockFetch = async () => {
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/plain' }, // No content-length header (chunked stream)
      });
    };

    const fetcher = new SafeContentFetchProvider({
      maxBytes: 100, // Small limit: 100 bytes
      dnsLookupFn: fakeDns,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    await expect(fetcher.fetchUrl('https://public-site.com/stream')).rejects.toThrow(
      /Response exceeded maximum permitted size of 100 bytes/,
    );
  });

  it('rejects disallowed binary content types', async () => {
    const fakeDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];
    const mockFetch = async () => {
      return new Response('binary-data', {
        status: 200,
        headers: { 'Content-Type': 'application/zip' },
      });
    };

    const fetcher = new SafeContentFetchProvider({
      dnsLookupFn: fakeDns,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    await expect(fetcher.fetchUrl('https://public-site.com/archive.zip')).rejects.toThrow(
      FetchError,
    );
  });

  it('fetches valid public text and computes accurate SHA-256 hash', async () => {
    const fakeDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];
    const expectedText = 'Official report: The Eiffel Tower was designed by Gustave Eiffel.';
    const mockFetch = async () => {
      return new Response(expectedText, {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      });
    };

    const fetcher = new SafeContentFetchProvider({
      dnsLookupFn: fakeDns,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const result = await fetcher.fetchUrl('https://example.com/report.txt');
    expect(result.status).toBe(200);
    expect(result.body).toBe(expectedText);
    expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe('Mock Providers', () => {
  it('MockLLMProvider records calls and yields configured responses', async () => {
    const mock = new MockLLMProvider({
      textResponses: ['Response 1', 'Response 2'],
      structuredResponses: [{ key: 'val' }],
    });

    const t1 = await mock.generateText('Prompt 1');
    const t2 = await mock.generateText('Prompt 2');
    const s1 = await mock.generateStructured('Prompt 3', 'schema');

    expect(t1).toBe('Response 1');
    expect(t2).toBe('Response 2');
    expect(s1).toEqual({ key: 'val' });
    expect(mock.recordedCalls).toHaveLength(3);
  });

  it('MockSearchProvider records queries and yields query matches', async () => {
    const mock = new MockSearchProvider({
      queryMap: {
        'eiffel tower': [{ title: 'Eiffel', url: 'https://example.com', snippet: 'paris' }],
      },
      defaultResults: [{ title: 'Default', url: 'https://default.com', snippet: 'none' }],
    });

    const r1 = await mock.search('where is eiffel tower?');
    const r2 = await mock.search('random unknown topic');

    expect(r1[0]?.title).toBe('Eiffel');
    expect(r2[0]?.title).toBe('Default');
    expect(mock.recordedQueries).toHaveLength(2);
  });

  it('MockContentFetchProvider returns mocked body and computed hash', async () => {
    const mock = new MockContentFetchProvider({
      urlMap: {
        'https://example.com/data': { body: 'sample text content' },
      },
    });

    const res = await mock.fetchUrl('https://example.com/data');
    expect(res.body).toBe('sample text content');
    expect(res.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(mock.recordedFetches).toHaveLength(1);
  });
});
