export interface UrlValidationResult {
  isSafe: boolean;
  reason?: string;
}

/**
 * Validates a target URL against strict SSRF (Server-Side Request Forgery) boundaries.
 * Enforces:
 * - http/https protocols only
 * - No localhost / loopback addresses
 * - No RFC 1918 private IPv4 ranges
 * - No cloud metadata IP ranges (169.254.169.254)
 * - Valid URL structure
 */
export function validateUrlForSsrf(urlString: string): UrlValidationResult {
  let parsed: URL;
  try {
    parsed = new URL(urlString);
  } catch {
    return { isSafe: false, reason: 'Malformed URL' };
  }

  // 1. Only allow HTTP/HTTPS
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      isSafe: false,
      reason: `Disallowed protocol: ${parsed.protocol}. Only http: and https: are permitted.`,
    };
  }

  const hostname = parsed.hostname.toLowerCase();

  // 2. Reject obvious localhost names
  if (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '0.0.0.0' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.local')
  ) {
    return { isSafe: false, reason: 'Localhost and internal hostnames are prohibited.' };
  }

  // 3. Reject direct IPv4 addresses that belong to private / link-local / cloud metadata ranges
  const ipv4Regex = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
  const match = hostname.match(ipv4Regex);

  if (match) {
    const octet1 = Number(match[1]);
    const octet2 = Number(match[2]);
    const octet3 = Number(match[3]);
    const octet4 = Number(match[4]);

    if (
      octet1 === undefined ||
      octet2 === undefined ||
      octet3 === undefined ||
      octet4 === undefined ||
      octet1 > 255 ||
      octet2 > 255 ||
      octet3 > 255 ||
      octet4 > 255
    ) {
      return { isSafe: false, reason: 'Invalid IP address format.' };
    }

    // Loopback 127.0.0.0/8
    if (octet1 === 127) {
      return { isSafe: false, reason: 'Loopback IP address is prohibited.' };
    }

    // Private 10.0.0.0/8
    if (octet1 === 10) {
      return { isSafe: false, reason: 'Private 10.0.0.0/8 IP address is prohibited.' };
    }

    // Private 172.16.0.0/12 (172.16.0.0 – 172.31.255.255)
    if (octet1 === 172 && octet2 >= 16 && octet2 <= 31) {
      return { isSafe: false, reason: 'Private 172.16.0.0/12 IP address is prohibited.' };
    }

    // Private 192.168.0.0/16
    if (octet1 === 192 && octet2 === 168) {
      return { isSafe: false, reason: 'Private 192.168.0.0/16 IP address is prohibited.' };
    }

    // Link-local / Cloud metadata 169.254.0.0/16
    if (octet1 === 169 && octet2 === 254) {
      return { isSafe: false, reason: 'Link-local / cloud metadata IP address is prohibited.' };
    }

    // Carrier-grade NAT 100.64.0.0/10 (100.64.0.0 – 100.127.255.255)
    if (octet1 === 100 && octet2 >= 64 && octet2 <= 127) {
      return { isSafe: false, reason: 'CGNAT IP address is prohibited.' };
    }
  }

  return { isSafe: true };
}
