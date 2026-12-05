/**
 * Recognition of official government hosts.
 *
 * A host is official only if it equals, or is a subdomain of, a suffix whose registry restricts
 * registration to government bodies, or a registered institutional entry. Matching is on whole
 * DNS labels from the right. A label that merely looks governmental ("gov" inside
 * "gov.evil.com", "evil-gov.com", "government-services.org", "nasa.gov.attacker.net") never
 * qualifies.
 *
 * The list is curated. Adding a suffix requires confirming that its registry restricts
 * registration to government entities. Recognition says who published a page. It does not say the
 * page is correct, and it does not extend to a specific claim on its own.
 */

/** Suffixes whose registries restrict registration to government bodies. */
export const RESTRICTED_GOVERNMENT_SUFFIXES: readonly string[] = [
  // United States
  'gov',
  'mil',
  // Intergovernmental treaty organisations (.int registry is restricted)
  'int',
  // United Kingdom
  'gov.uk',
  'gov.scot',
  'gov.wales',
  'parliament.uk',
  'nhs.uk',
  // Ireland, France, India
  'gov.ie',
  'gouv.fr',
  'gov.in',
  'nic.in',
  // Canada, Australia, New Zealand, Singapore
  'gc.ca',
  'gov.au',
  'govt.nz',
  'gov.sg',
  // East Asia
  'go.jp',
  'go.kr',
  // Latin America and Iberia
  'gob.mx',
  'gov.br',
  'gob.es',
  // Africa
  'gov.za',
  // European Union and Switzerland
  'europa.eu',
  'admin.ch',
];

/** Exact institutional hosts that are official but sit under unrestricted namespaces. */
export const INSTITUTIONAL_OFFICIAL_HOSTS: readonly string[] = [
  'un.org',
  'canada.ca',
  // Intergovernmental organisations publishing their own data and documents
  'worldbank.org',
  'oecd.org',
  'imf.org',
];

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * Normalises a host for matching: lowercase, no trailing dot, no port.
 * Returns undefined for anything that is not a plain DNS name.
 */
function cleanHost(host: string): string | undefined {
  const h = host.trim().toLowerCase().replace(/\.$/, '');
  if (!h || !/^[a-z0-9.-]+$/.test(h) || h.startsWith('.') || h.includes('..')) return undefined;
  return h;
}

export function isOfficialGovernmentHost(host: string): boolean {
  const h = cleanHost(host);
  if (!h) return false;
  return (
    RESTRICTED_GOVERNMENT_SUFFIXES.some((s) => hostMatches(h, s)) ||
    INSTITUTIONAL_OFFICIAL_HOSTS.some((s) => hostMatches(h, s))
  );
}
