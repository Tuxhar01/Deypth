import type {
  DomainVerificationStatus,
  EvidenceSource,
  ISourceQualityAnalyzer,
  SourceLineage,
  SourceQualityAnalysisInput,
  SourceQualityAnalysisOutput,
  SourceQualityClassification,
  SourceTrustTier,
} from '@ghostwriter/core';
import { isEstablishedTier } from '../policy/evidence-policy';

function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith('.' + domain);
}

export interface InstitutionalAuthorityEntry {
  hostname: string;
  name: string;
  jurisdiction: string;
  trustTier: SourceTrustTier;
  domainVerification: DomainVerificationStatus;
  description: string;
}

/**
 * Curated registry of verified public cultural, scientific, and archival institutions.
 *
 * Inclusion criteria:
 * 1. Statutory, parliamentary, or royal chartered public mandate (e.g. national museums, national libraries, state research archives).
 * 2. Dedicated institutional curation, non-commercial editorial governance, and preservation responsibility.
 * 3. Stable, verified, organizationally owned second-level or third-level domain.
 * 4. General commercial namespaces (.co.uk, .org, .com) are NOT granted blanket trust; only exact hostnames registered here qualify.
 */
export const INSTITUTIONAL_AUTHORITY_REGISTRY: Record<string, InstitutionalAuthorityEntry> = {
  'rmg.co.uk': {
    hostname: 'rmg.co.uk',
    name: 'Royal Museums Greenwich (National Maritime Museum, Royal Observatory, Cutty Sark)',
    jurisdiction: 'UK',
    trustTier: 'PRIMARY_OFFICIAL',
    domainVerification: 'OFFICIAL_DOMAIN',
    description:
      'UK National Museum established by the National Maritime Museum Act 1934, sponsored by DCMS.',
  },
  'bl.uk': {
    hostname: 'bl.uk',
    name: 'British Library',
    jurisdiction: 'UK',
    trustTier: 'PRIMARY_OFFICIAL',
    domainVerification: 'OFFICIAL_DOMAIN',
    description:
      'National library of the United Kingdom established by the British Library Act 1972.',
  },
  'si.edu': {
    hostname: 'si.edu',
    name: 'Smithsonian Institution',
    jurisdiction: 'US',
    trustTier: 'PRIMARY_OFFICIAL',
    domainVerification: 'OFFICIAL_DOMAIN',
    description: 'US National museum and research complex established by Act of Congress in 1846.',
  },
  'irishstatutebook.ie': {
    hostname: 'irishstatutebook.ie',
    name: 'Irish Statute Book (Office of the Attorney General of Ireland)',
    jurisdiction: 'IE',
    trustTier: 'PRIMARY_OFFICIAL',
    domainVerification: 'OFFICIAL_DOMAIN',
    description:
      'Official statutory repository of legislation published by the Office of the Attorney General of Ireland.',
  },
  'ourworldindata.org': {
    hostname: 'ourworldindata.org',
    name: 'Our World in Data (University of Oxford / Global Change Data Lab)',
    jurisdiction: 'UK/Global',
    trustTier: 'ESTABLISHED_RESEARCH_ORGANIZATION',
    domainVerification: 'VERIFIED_OUTLET',
    description:
      'Global research publication based at the University of Oxford providing empirical data and research on world problems.',
  },
  'pewresearch.org': {
    hostname: 'pewresearch.org',
    name: 'Pew Research Center',
    jurisdiction: 'US',
    trustTier: 'ESTABLISHED_RESEARCH_ORGANIZATION',
    domainVerification: 'VERIFIED_OUTLET',
    description:
      'Nonpartisan American think tank that provides information on social issues, public opinion, and demographic trends.',
  },
  'toureiffel.paris': {
    hostname: 'toureiffel.paris',
    name: 'Société d’Exploitation de la Tour Eiffel (SETE / City of Paris)',
    jurisdiction: 'FR',
    trustTier: 'PRIMARY_OFFICIAL',
    domainVerification: 'OFFICIAL_DOMAIN',
    description:
      'Official operating and management authority of the Eiffel Tower under public concession from the City of Paris.',
  },
};

/**
 * Whether a tier can establish conclusions by itself. Delegates to the centralized evidence policy.
 * Verified secondary sources return false here: they require corroboration.
 */
export function isAuthoritativeTrustTier(tier?: SourceTrustTier): boolean {
  return isEstablishedTier(tier);
}

export function classifyUrlTrustTier(url: string): {
  trustTier: SourceTrustTier;
  domainVerification: DomainVerificationStatus;
  hasEditorialProcess: boolean;
} {
  let trustTier: SourceTrustTier = 'UNKNOWN_UNVERIFIED';
  let domainVerification: DomainVerificationStatus = 'UNVERIFIED_THIRD_PARTY';
  let hasEditorialProcess = false;

  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();

    // Check curated institutional authority registry first
    const instMatch = Object.values(INSTITUTIONAL_AUTHORITY_REGISTRY).find((entry) =>
      matchesDomain(host, entry.hostname),
    );

    // Explicitly guard against third-party census aggregators/scrapers claiming official status
    const isThirdPartyCensusAggregator =
      matchesDomain(host, 'census2011.co.in') ||
      matchesDomain(host, 'indiacensus.net') ||
      (host.includes('census') &&
        !host.endsWith('.gov') &&
        !matchesDomain(host, 'gov.in') &&
        !matchesDomain(host, 'nic.in') &&
        !matchesDomain(host, 'gov.uk'));

    if (isThirdPartyCensusAggregator) {
      trustTier = 'UNKNOWN_UNVERIFIED';
      domainVerification = 'UNVERIFIED_THIRD_PARTY';
      hasEditorialProcess = false;
    } else if (instMatch) {
      trustTier = instMatch.trustTier;
      domainVerification = instMatch.domainVerification;
      hasEditorialProcess = true;
    } else if (
      host === 'gov' ||
      host.endsWith('.gov') ||
      host === 'mil' ||
      host.endsWith('.mil') ||
      host === 'int' ||
      host.endsWith('.int') ||
      matchesDomain(host, 'gov.uk') ||
      matchesDomain(host, 'gov.ie') ||
      matchesDomain(host, 'gov.in') ||
      matchesDomain(host, 'nic.in') ||
      matchesDomain(host, 'gouv.fr') ||
      matchesDomain(host, 'nhs.uk') ||
      matchesDomain(host, 'un.org')
    ) {
      trustTier = 'PRIMARY_OFFICIAL';
      domainVerification = 'OFFICIAL_DOMAIN';
      hasEditorialProcess = true;
    } else if (host === 'edu' || host.endsWith('.edu') || matchesDomain(host, 'nature.com')) {
      trustTier = 'PEER_REVIEWED_ACADEMIC';
      domainVerification = 'VERIFIED_OUTLET';
      hasEditorialProcess = true;
    } else if (
      matchesDomain(host, 'ourworldindata.org') ||
      matchesDomain(host, 'pewresearch.org')
    ) {
      trustTier = 'ESTABLISHED_RESEARCH_ORGANIZATION';
      domainVerification = 'VERIFIED_OUTLET';
      hasEditorialProcess = true;
    } else if (matchesDomain(host, 'arxiv.org')) {
      // arXiv hosts scientific preprints prior to formal peer review; verified platform but lacks peer-reviewed certification
      trustTier = 'SECONDARY_REPORTING';
      domainVerification = 'UNVERIFIED_THIRD_PARTY';
      hasEditorialProcess = false;
    } else if (
      matchesDomain(host, 'reuters.com') ||
      matchesDomain(host, 'apnews.com') ||
      matchesDomain(host, 'bbc.com') ||
      matchesDomain(host, 'bbc.co.uk') ||
      matchesDomain(host, 'nytimes.com') ||
      matchesDomain(host, 'washingtonpost.com')
    ) {
      trustTier = 'REPUTABLE_NEWS_AGENCY';
      domainVerification = 'VERIFIED_OUTLET';
      hasEditorialProcess = true;
    } else if (matchesDomain(host, 'wikipedia.org') || matchesDomain(host, 'britannica.com')) {
      trustTier = 'SECONDARY_REPORTING';
      domainVerification = 'VERIFIED_OUTLET';
      hasEditorialProcess = true;
    } else if (
      matchesDomain(host, 'twitter.com') ||
      matchesDomain(host, 'x.com') ||
      matchesDomain(host, 'reddit.com') ||
      matchesDomain(host, 'medium.com') ||
      matchesDomain(host, 'substack.com') ||
      matchesDomain(host, 'blogspot.com') ||
      matchesDomain(host, 'wordpress.com') ||
      matchesDomain(host, 'facebook.com') ||
      matchesDomain(host, 'instagram.com') ||
      matchesDomain(host, 'linkedin.com') ||
      matchesDomain(host, 'tiktok.com') ||
      matchesDomain(host, 'youtube.com')
    ) {
      trustTier = 'SELF_PUBLISHED_OR_SOCIAL';
      domainVerification = 'UNVERIFIED_THIRD_PARTY';
      hasEditorialProcess = false;
    } else {
      trustTier = 'UNKNOWN_UNVERIFIED';
      domainVerification = 'UNVERIFIED_THIRD_PARTY';
      hasEditorialProcess = false;
    }
  } catch {
    trustTier = 'UNKNOWN_UNVERIFIED';
    domainVerification = 'UNVERIFIED_THIRD_PARTY';
  }

  return { trustTier, domainVerification, hasEditorialProcess };
}

export class SourceQualityAnalysisStage implements ISourceQualityAnalyzer {
  async executeStage(input: SourceQualityAnalysisInput): Promise<SourceQualityAnalysisOutput> {
    const lineageRecords: SourceLineage[] = [];
    const qualityClassifications: SourceQualityClassification[] = [];

    for (const source of input.sources) {
      const { trustTier, domainVerification, hasEditorialProcess } = classifyUrlTrustTier(
        source.url,
      );

      const quality: SourceQualityClassification = {
        sourceId: source.id,
        trustTier,
        domainVerification,
        hasEditorialProcess,
        classificationRationale: `Evaluated domain and publication metadata for source ${source.url}`,
      };

      const lineage: SourceLineage = {
        sourceId: source.id,
        independenceAnalysisRationale: `Retrieved directly from origin URL ${source.url}`,
        corroborationStatus: 'UNCONFIRMED_INDEPENDENCE',
      };

      source.trustTier = trustTier;
      source.quality = quality;
      source.lineage = lineage;

      lineageRecords.push(lineage);
      qualityClassifications.push(quality);
    }

    return { lineageRecords, qualityClassifications };
  }

  async analyzeLineageAndQuality(sources: EvidenceSource[]): Promise<EvidenceSource[]> {
    await this.executeStage({ sources });
    return sources;
  }
}
