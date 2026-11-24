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

function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith('.' + domain);
}

export class SourceQualityAnalysisStage implements ISourceQualityAnalyzer {
  async executeStage(input: SourceQualityAnalysisInput): Promise<SourceQualityAnalysisOutput> {
    const lineageRecords: SourceLineage[] = [];
    const qualityClassifications: SourceQualityClassification[] = [];

    for (const source of input.sources) {
      let trustTier: SourceTrustTier = 'UNKNOWN_UNVERIFIED';
      let domainVerification: DomainVerificationStatus = 'UNVERIFIED_THIRD_PARTY';
      let hasEditorialProcess = false;

      try {
        const parsed = new URL(source.url);
        const host = parsed.hostname.toLowerCase();

        if (
          host === 'gov' ||
          host.endsWith('.gov') ||
          host === 'mil' ||
          host.endsWith('.mil') ||
          host === 'int' ||
          host.endsWith('.int') ||
          matchesDomain(host, 'gov.uk') ||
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
