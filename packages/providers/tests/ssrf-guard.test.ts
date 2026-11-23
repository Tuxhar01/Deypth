import { describe, expect, it } from 'vitest';
import { isPrivateOrReservedIp, validateUrlForSsrf } from '../src/index';

describe('validateUrlForSsrf', () => {
  it('permits valid public HTTPS URLs', () => {
    expect(validateUrlForSsrf('https://www.reuters.com/news/article-123').isSafe).toBe(true);
    expect(validateUrlForSsrf('https://en.wikipedia.org/wiki/Eiffel_Tower').isSafe).toBe(true);
    expect(validateUrlForSsrf('https://data.gov.uk/dataset').isSafe).toBe(true);
  });

  it('strictly rejects plain HTTP URLs (HTTPS-only requirement)', () => {
    const res = validateUrlForSsrf('http://archive.org/web/historical-page');
    expect(res.isSafe).toBe(false);
    expect(res.reason).toContain('https:');
  });

  it('rejects unsupported protocols (ftp, file, gopher)', () => {
    expect(validateUrlForSsrf('ftp://example.com/file').isSafe).toBe(false);
    expect(validateUrlForSsrf('file:///etc/passwd').isSafe).toBe(false);
    expect(validateUrlForSsrf('gopher://internal-service').isSafe).toBe(false);
  });

  it('rejects localhost, loopback, and internal top-level domains', () => {
    expect(validateUrlForSsrf('https://localhost:3000').isSafe).toBe(false);
    expect(validateUrlForSsrf('https://127.0.0.1:8080').isSafe).toBe(false);
    expect(validateUrlForSsrf('https://127.0.1.5').isSafe).toBe(false);
    expect(validateUrlForSsrf('https://app.localhost').isSafe).toBe(false);
    expect(validateUrlForSsrf('https://internal-service.local').isSafe).toBe(false);
    expect(validateUrlForSsrf('https://corp-service.internal').isSafe).toBe(false);
  });

  it('rejects cloud metadata IP address (169.254.169.254) and link-local range', () => {
    expect(validateUrlForSsrf('https://169.254.169.254/latest/meta-data').isSafe).toBe(false);
    expect(validateUrlForSsrf('https://169.254.1.1/service').isSafe).toBe(false);
  });

  it('rejects RFC1918 private IP addresses', () => {
    expect(validateUrlForSsrf('https://10.0.0.1/admin').isSafe).toBe(false);
    expect(validateUrlForSsrf('https://172.16.5.10:8000').isSafe).toBe(false);
    expect(validateUrlForSsrf('https://172.31.255.1').isSafe).toBe(false);
    expect(validateUrlForSsrf('https://192.168.1.1').isSafe).toBe(false);
  });

  it('rejects IPv6 loopback, link-local, and unique-local destinations', () => {
    expect(validateUrlForSsrf('https://[::1]/').isSafe).toBe(false);
    expect(validateUrlForSsrf('https://[fe80::1]/').isSafe).toBe(false);
    expect(validateUrlForSsrf('https://[fc00::1]/').isSafe).toBe(false);
    expect(validateUrlForSsrf('https://[fd12:3456:789a::1]/').isSafe).toBe(false);
  });

  it('rejects IPv4-mapped IPv6 representations', () => {
    expect(validateUrlForSsrf('https://[::ffff:127.0.0.1]/').isSafe).toBe(false);
    expect(validateUrlForSsrf('https://[::ffff:169.254.169.254]/').isSafe).toBe(false);
    expect(validateUrlForSsrf('https://[::ffff:7f00:1]/').isSafe).toBe(false); // 127.0.0.1 in hex
    expect(validateUrlForSsrf('https://[::ffff:a00:1]/').isSafe).toBe(false); // 10.0.0.1 in hex
  });

  it('rejects obfuscated integer, hex, and octal numeric IP tricks', () => {
    expect(validateUrlForSsrf('https://2130706433/').isSafe).toBe(false); // 127.0.0.1 as dword integer
    expect(validateUrlForSsrf('https://0x7f000001/').isSafe).toBe(false); // 127.0.0.1 as hex
    expect(validateUrlForSsrf('https://0177.0.0.1/').isSafe).toBe(false); // 127.0.0.1 with octal prefix
  });

  it('rejects CGNAT, multicast, documentation, broadcast, and 0.0.0.0 IP ranges', () => {
    expect(isPrivateOrReservedIp('0.0.0.0')).toBe(true);
    expect(isPrivateOrReservedIp('100.64.0.1')).toBe(true); // CGNAT
    expect(isPrivateOrReservedIp('192.0.2.1')).toBe(true); // TEST-NET-1
    expect(isPrivateOrReservedIp('198.51.100.1')).toBe(true); // TEST-NET-2
    expect(isPrivateOrReservedIp('203.0.113.1')).toBe(true); // TEST-NET-3
    expect(isPrivateOrReservedIp('198.18.0.1')).toBe(true); // Benchmark
    expect(isPrivateOrReservedIp('224.0.0.1')).toBe(true); // Multicast
    expect(isPrivateOrReservedIp('240.0.0.1')).toBe(true); // Reserved
    expect(isPrivateOrReservedIp('255.255.255.255')).toBe(true); // Broadcast
  });

  it('rejects malformed URLs', () => {
    expect(validateUrlForSsrf('not-a-valid-url').isSafe).toBe(false);
    expect(validateUrlForSsrf('').isSafe).toBe(false);
  });
});
