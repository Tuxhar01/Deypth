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
          host.endsWith('.gov') ||
          host.endsWith('.mil') ||
          host.endsWith('.int') ||
          host.includes('un.org')
        ) {
          trustTier = 'PRIMARY_OFFICIAL';
          domainVerification = 'OFFICIAL_DOMAIN';
          hasEditorialProcess = true;
        } else if (host.endsWith('.edu') || host.includes('nature.com')) {
          trustTier = 'PEER_REVIEWED_ACADEMIC';
          domainVerification = 'VERIFIED_OUTLET';
          hasEditorialProcess = true;
        } else if (host.includes('arxiv.org')) {
          // arXiv hosts scientific preprints prior to formal peer review; verified platform but lacks peer-reviewed certification
          trustTier = 'SECONDARY_REPORTING';
          domainVerification = 'UNVERIFIED_THIRD_PARTY';
          hasEditorialProcess = false;
        } else if (
          host.includes('reuters.com') ||
          host.includes('apnews.com') ||
          host.includes('bbc.com') ||
          host.includes('nytimes.com') ||
          host.includes('washingtonpost.com')
        ) {
          trustTier = 'REPUTABLE_NEWS_AGENCY';
          domainVerification = 'VERIFIED_OUTLET';
          hasEditorialProcess = true;
        } else if (host.includes('wikipedia.org') || host.includes('britannica.com')) {
          trustTier = 'SECONDARY_REPORTING';
          domainVerification = 'VERIFIED_OUTLET';
          hasEditorialProcess = true;
        } else if (
          host.includes('twitter.com') ||
          host.includes('x.com') ||
          host.includes('reddit.com') ||
          host.includes('medium.com') ||
          host.includes('substack.com') ||
          host.includes('blogspot.com') ||
          host.includes('wordpress.com') ||
          host.includes('facebook.com') ||
          host.includes('instagram.com') ||
          host.includes('linkedin.com') ||
          host.includes('tiktok.com') ||
          host.includes('youtube.com')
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
