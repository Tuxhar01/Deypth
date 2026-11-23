import { describe, expect, it } from 'vitest';
import { validateUrlForSsrf } from '../src/index';

describe('validateUrlForSsrf', () => {
  it('permits valid public HTTPS and HTTP URLs', () => {
    expect(validateUrlForSsrf('https://www.reuters.com/news/article-123').isSafe).toBe(true);
    expect(validateUrlForSsrf('http://archive.org/web/historical-page').isSafe).toBe(true);
  });

  it('rejects unsupported protocols', () => {
    expect(validateUrlForSsrf('ftp://example.com/file').isSafe).toBe(false);
    expect(validateUrlForSsrf('file:///etc/passwd').isSafe).toBe(false);
    expect(validateUrlForSsrf('gopher://internal-service').isSafe).toBe(false);
  });

  it('rejects localhost and loopback targets', () => {
    expect(validateUrlForSsrf('http://localhost:3000').isSafe).toBe(false);
    expect(validateUrlForSsrf('http://127.0.0.1:8080').isSafe).toBe(false);
    expect(validateUrlForSsrf('http://127.0.1.5').isSafe).toBe(false);
    expect(validateUrlForSsrf('http://app.localhost').isSafe).toBe(false);
  });

  it('rejects cloud metadata IP address (169.254.169.254)', () => {
    expect(validateUrlForSsrf('http://169.254.169.254/latest/meta-data').isSafe).toBe(false);
  });

  it('rejects RFC1918 private IP addresses', () => {
    expect(validateUrlForSsrf('http://10.0.0.1/admin').isSafe).toBe(false);
    expect(validateUrlForSsrf('http://172.16.5.10:8000').isSafe).toBe(false);
    expect(validateUrlForSsrf('http://172.31.255.1').isSafe).toBe(false);
    expect(validateUrlForSsrf('http://192.168.1.1').isSafe).toBe(false);
  });

  it('rejects malformed URLs', () => {
    expect(validateUrlForSsrf('not-a-valid-url').isSafe).toBe(false);
  });
});
