import { describe, expect, it } from 'vitest';
import { extractClientIp, type ProxyConfig } from '../src/lib/proxy-utils';

describe('extractClientIp - Trusted Proxy Policy', () => {
  it('rejects client-supplied X-Forwarded-For when TRUST_PROXY is false (default)', () => {
    const headers = new Headers({
      'x-forwarded-for': '203.0.113.195, 70.41.3.18',
      'x-real-ip': '203.0.113.195',
    });

    const config: ProxyConfig = {
      trustProxy: false,
      trustedHops: 1,
      trustCloudflare: false,
    };

    const clientIp = extractClientIp(headers, config);
    expect(clientIp).toBe('untrusted-client');
  });

  it('extracts client IP from Cloudflare cf-connecting-ip when TRUST_CLOUDFLARE is enabled', () => {
    const headers = new Headers({
      'cf-connecting-ip': '198.51.100.42',
      'x-forwarded-for': '198.51.100.42, 172.68.1.1',
    });

    const config: ProxyConfig = {
      trustProxy: true,
      trustedHops: 1,
      trustCloudflare: true,
    };

    const clientIp = extractClientIp(headers, config);
    expect(clientIp).toBe('198.51.100.42');
  });

  it('extracts client IP from X-Forwarded-For based on trustedHops when TRUST_PROXY is enabled', () => {
    // Client -> Proxy1 (Reverse Proxy) -> Server
    // X-Forwarded-For: 203.0.113.50, 10.0.0.1
    // hops = 1 -> client is at index (2 - 1) = 1... wait, in XFF: [client, proxy1]
    const headers = new Headers({
      'x-forwarded-for': '203.0.113.50, 192.168.1.1',
    });

    const config: ProxyConfig = {
      trustProxy: true,
      trustedHops: 1,
      trustCloudflare: false,
    };

    // With 1 trusted reverse proxy hop, the client IP is the rightmost un-trusted IP (index 0)
    const clientIp = extractClientIp(headers, config);
    expect(clientIp).toBe('192.168.1.1');
  });

  it('falls back to X-Real-IP when X-Forwarded-For is absent and TRUST_PROXY is true', () => {
    const headers = new Headers({
      'x-real-ip': '198.51.100.77',
    });

    const config: ProxyConfig = {
      trustProxy: true,
      trustedHops: 1,
      trustCloudflare: false,
    };

    const clientIp = extractClientIp(headers, config);
    expect(clientIp).toBe('198.51.100.77');
  });

  it('returns 127.0.0.1 when TRUST_PROXY is true but no forwarding headers exist', () => {
    const headers = new Headers({});

    const config: ProxyConfig = {
      trustProxy: true,
      trustedHops: 1,
      trustCloudflare: false,
    };

    const clientIp = extractClientIp(headers, config);
    expect(clientIp).toBe('127.0.0.1');
  });
});
