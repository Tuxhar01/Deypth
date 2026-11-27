/**
 * Proxy-aware client IP extraction with explicit trusted proxy policies.
 * Prevents header spoofing attacks when running behind reverse proxies or CDNs.
 */

export interface ProxyConfig {
  trustProxy: boolean;
  trustedHops: number;
  trustCloudflare: boolean;
}

export function getProxyConfig(): ProxyConfig {
  const trustProxyEnv = process.env['TRUST_PROXY']?.toLowerCase();
  const trustProxy = trustProxyEnv === 'true' || trustProxyEnv === '1';
  const trustedHops = Math.max(1, Number(process.env['TRUSTED_PROXY_HOPS']) || 1);
  const trustCfEnv = process.env['TRUST_CLOUDFLARE']?.toLowerCase();
  const trustCloudflare = trustCfEnv === 'true' || trustCfEnv === '1';

  return { trustProxy, trustedHops, trustCloudflare };
}

/**
 * Validates whether a string resembles an IPv4 or IPv6 address.
 */
function isValidIp(ip: string): boolean {
  if (!ip) return false;
  const trimmed = ip.trim();
  // Basic IPv4 check: 4 octets 0-255
  const ipv4Regex =
    /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
  if (ipv4Regex.test(trimmed)) return true;

  // Basic IPv6 check
  const ipv6Regex = /^([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}$|^::1$|^[0-9a-fA-F:]+$/;
  return ipv6Regex.test(trimmed);
}

/**
 * Extracts client IP using a secure, configuration-aware policy.
 * When TRUST_PROXY is false (default), forwarding headers from untrusted clients
 * are ignored to prevent IP spoofing and rate-limit evasion.
 */
export function extractClientIp(headers: Headers, config: ProxyConfig = getProxyConfig()): string {
  // If we are NOT behind a trusted proxy, client-supplied forwarding headers must NOT be trusted
  if (!config.trustProxy) {
    // If the deployment environment injects a trusted connection remote address header (e.g. Node/socket),
    // or when untrusted, return a conservative identifier
    return 'untrusted-client';
  }

  // 1. If Cloudflare is trusted and cf-connecting-ip is present
  if (config.trustCloudflare) {
    const cfIp = headers.get('cf-connecting-ip');
    if (cfIp && isValidIp(cfIp)) {
      return cfIp.trim();
    }
  }

  // 2. Parse X-Forwarded-For
  const forwardedFor = headers.get('x-forwarded-for');
  if (forwardedFor) {
    const ips = forwardedFor
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    if (ips.length > 0) {
      // In a multi-hop proxy architecture, clients are at the start, proxies at the end:
      // [client, proxy_1, proxy_2, ...]
      // The rightmost `trustedHops` entries were added by our trusted proxies.
      // The client IP as seen by our trusted outer proxy is at (length - trustedHops).
      const clientIndex = Math.max(0, ips.length - config.trustedHops);
      const candidateIp = ips[clientIndex];
      if (candidateIp && isValidIp(candidateIp)) {
        return candidateIp;
      }
    }
  }

  // 3. X-Real-IP fallback (commonly set by single reverse proxies like Nginx)
  const realIp = headers.get('x-real-ip');
  if (realIp && isValidIp(realIp)) {
    return realIp.trim();
  }

  return '127.0.0.1';
}
