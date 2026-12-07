import net from 'node:net';

export interface UrlValidationResult {
  isSafe: boolean;
  reason?: string;
}

/**
 * Checks if a given IP address belongs to private, loopback, link-local,
 * cloud metadata, documentation, multicast, broadcast, or reserved ranges.
 * Supports IPv4, IPv6, and IPv4-mapped IPv6 formats.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp
    .replace(/^\[|\]$/g, '')
    .trim()
    .toLowerCase();

  // 1. IPv4 Validation
  const ipv4Match = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const o1 = Number(ipv4Match[1]);
    const o2 = Number(ipv4Match[2]);
    const o3 = Number(ipv4Match[3]);
    const o4 = Number(ipv4Match[4]);

    if (
      o1 === undefined ||
      o2 === undefined ||
      o3 === undefined ||
      o4 === undefined ||
      o1 > 255 ||
      o2 > 255 ||
      o3 > 255 ||
      o4 > 255
    ) {
      return true; // Invalid format treated as unsafe
    }

    // 0.0.0.0/8 - Current network ("this" network)
    if (o1 === 0) return true;

    // 10.0.0.0/8 - Private-Use (RFC 1918)
    if (o1 === 10) return true;

    // 100.64.0.0/10 - Shared Address Space / Carrier-Grade NAT (RFC 6598: 100.64.0.0 – 100.127.255.255)
    if (o1 === 100 && o2 >= 64 && o2 <= 127) return true;

    // 127.0.0.0/8 - Loopback (RFC 1122)
    if (o1 === 127) return true;

    // 169.254.0.0/16 - Link-Local & Cloud Metadata (RFC 3927, includes 169.254.169.254)
    if (o1 === 169 && o2 === 254) return true;

    // 172.16.0.0/12 - Private-Use (RFC 1918: 172.16.0.0 – 172.31.255.255)
    if (o1 === 172 && o2 >= 16 && o2 <= 31) return true;

    // 192.0.0.0/24 - IETF Protocol Assignments (RFC 6890)
    if (o1 === 192 && o2 === 0 && o3 === 0) return true;

    // 192.0.2.0/24 - Documentation (TEST-NET-1, RFC 5737)
    if (o1 === 192 && o2 === 0 && o3 === 2) return true;

    // 192.88.99.0/24 - 6to4 Relay Anycast (RFC 7526)
    if (o1 === 192 && o2 === 88 && o3 === 99) return true;

    // 192.168.0.0/16 - Private-Use (RFC 1918)
    if (o1 === 192 && o2 === 168) return true;

    // 198.18.0.0/15 - Network Interconnect Device Benchmark Testing (RFC 2544: 198.18.0.0 – 198.19.255.255)
    if (o1 === 198 && (o2 === 18 || o2 === 19)) return true;

    // 198.51.100.0/24 - Documentation (TEST-NET-2, RFC 5737)
    if (o1 === 198 && o2 === 51 && o3 === 100) return true;

    // 203.0.113.0/24 - Documentation (TEST-NET-3, RFC 5737)
    if (o1 === 203 && o2 === 0 && o3 === 113) return true;

    // 224.0.0.0/4 - Multicast (RFC 5771: 224.0.0.0 – 239.255.255.255)
    if (o1 >= 224 && o1 <= 239) return true;

    // 240.0.0.0/4 - Reserved for Future Use (RFC 1112: 240.0.0.0 – 255.255.255.254)
    if (o1 >= 240) return true;

    // 255.255.255.255 - Limited Broadcast (RFC 8190)
    if (o1 === 255 && o2 === 255 && o3 === 255 && o4 === 255) return true;

    return false;
  }

  // 2. IPv6 Validation
  const isV6 = net.isIPv6(ip) || ip.includes(':');
  if (isV6) {
    // Unspecified :: or 0:0:0:0:0:0:0:0
    if (ip === '::' || ip === '0:0:0:0:0:0:0:0') return true;

    // Loopback ::1 or 0:0:0:0:0:0:0:1
    if (ip === '::1' || ip.endsWith(':0001') || ip === '0:0:0:0:0:0:0:1') return true;

    // Unique Local Addresses (ULA) fc00::/7 (fc00:: - fdff::)
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;

    // Link-Local fe80::/10 (fe80:: - febf::)
    if (
      ip.startsWith('fe8') ||
      ip.startsWith('fe9') ||
      ip.startsWith('fea') ||
      ip.startsWith('feb')
    ) {
      return true;
    }

    // Multicast ff00::/8 (ff00:: - ffff::)
    if (ip.startsWith('ff')) return true;

    // Documentation 2001:db8::/32
    if (ip.startsWith('2001:db8') || ip.startsWith('2001:0db8')) return true;

    // ORCHIDv2 2001:20::/28 or 2001:10::/28
    if (ip.startsWith('2001:10:') || ip.startsWith('2001:20:')) return true;

    // 6to4 2002::/16
    if (ip.startsWith('2002:')) return true;

    // IPv4-mapped IPv6 ::ffff:x.x.x.x or ::ffff:0:x.x.x.x
    if (ip.startsWith('::ffff:')) {
      const rest = ip.slice(7);
      // Dotted-decimal e.g. ::ffff:127.0.0.1
      if (rest.includes('.')) {
        return isPrivateOrReservedIp(rest);
      }
      // Hex representation e.g. ::ffff:7f00:1 (127.0.0.1)
      const parts = rest.split(':');
      if (parts.length === 2) {
        const p1 = parseInt(parts[0] || '0', 16);
        const p2 = parseInt(parts[1] || '0', 16);
        const o1 = (p1 >> 8) & 0xff;
        const o2 = p1 & 0xff;
        const o3 = (p2 >> 8) & 0xff;
        const o4 = p2 & 0xff;
        return isPrivateOrReservedIp(`${o1}.${o2}.${o3}.${o4}`);
      }
      return true; // Unknown mapped format, fail closed
    }

    // IPv4-compatible IPv6 e.g. ::127.0.0.1
    if (ip.startsWith('::') && ip.includes('.')) {
      const v4Part = ip.slice(2);
      return isPrivateOrReservedIp(v4Part);
    }
  }

  return false;
}

/**
 * Validates a target URL against strict SSRF boundaries.
 * Enforces:
 * - HTTPS ONLY (plain HTTP is rejected)
 * - Valid URL structure
 * - Rejection of localhost, internal domains, and numeric IP encodings
 * - Rejection of private, loopback, link-local, cloud metadata, and reserved IP ranges
 */
export function validateUrlForSsrf(urlString: string): UrlValidationResult {
  let parsed: URL;
  try {
    parsed = new URL(urlString);
  } catch {
    return { isSafe: false, reason: 'Malformed URL structure.' };
  }

  // 1. Enforce HTTPS ONLY
  if (parsed.protocol !== 'https:') {
    return {
      isSafe: false,
      reason: `Disallowed protocol "${parsed.protocol}". Source retrieval strictly requires https: to protect evidence integrity.`,
    };
  }

  // Embedded credentials (https://user:pass@host) are never forwarded or accepted.
  if (parsed.username || parsed.password) {
    return { isSafe: false, reason: 'URLs containing embedded credentials are prohibited.' };
  }

  const rawHostname = parsed.hostname;
  const hostname = rawHostname.replace(/^\[|\]$/g, '').toLowerCase();

  if (!hostname || hostname.length === 0) {
    return { isSafe: false, reason: 'URL missing valid hostname.' };
  }

  // 2. Reject obvious localhost, internal, and special top-level domains
  if (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '0.0.0.0' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.lan') ||
    hostname.endsWith('.home') ||
    hostname.endsWith('.corp')
  ) {
    return {
      isSafe: false,
      reason: `Localhost and internal hostname "${hostname}" is prohibited.`,
    };
  }

  // 3. Reject integer / hexadecimal / octal IP obfuscation tricks
  // Pure numeric string e.g. "2130706433" (127.0.0.1 in dword integer)
  if (/^\d+$/.test(hostname)) {
    return { isSafe: false, reason: 'Numeric integer IP address representation is prohibited.' };
  }

  // Hexadecimal notation e.g. "0x7f000001"
  if (/^0x[0-9a-f]+$/i.test(hostname)) {
    return { isSafe: false, reason: 'Hexadecimal IP address representation is prohibited.' };
  }

  // Dotted notation containing octal or hex segments (e.g. 0177.0.0.1, 0x7f.0.0.1)
  if (hostname.split('.').some((part) => /^0[0-9]+$/.test(part) || /^0x/i.test(part))) {
    return {
      isSafe: false,
      reason: 'Obfuscated octal or hex IP address representation is prohibited.',
    };
  }

  // 4. Direct IP address check (IPv4 or IPv6)
  if (net.isIP(hostname) || isPrivateOrReservedIp(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      return {
        isSafe: false,
        reason: `Target address "${hostname}" belongs to private, loopback, link-local, or cloud metadata range.`,
      };
    }
  }

  return { isSafe: true };
}
