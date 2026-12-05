import { z } from 'zod';
import { ContentOriginSchema } from './provenance';

/**
 * Editorial authority and trust classification tiers.
 */
export const SourceTrustTierSchema = z.enum([
  'PRIMARY_OFFICIAL',
  'PEER_REVIEWED_ACADEMIC',
  'ESTABLISHED_RESEARCH_ORGANIZATION',
  'REPUTABLE_NEWS_AGENCY',
  'SECONDARY_REPORTING',
  'SELF_PUBLISHED_OR_SOCIAL',
  'UNKNOWN_UNVERIFIED',
]);

export type SourceTrustTier = z.infer<typeof SourceTrustTierSchema>;

/**
 * Domain-level verification tier.
 */
export const DomainVerificationStatusSchema = z.enum([
  'OFFICIAL_DOMAIN',
  'VERIFIED_OUTLET',
  'UNVERIFIED_THIRD_PARTY',
]);

export type DomainVerificationStatus = z.infer<typeof DomainVerificationStatusSchema>;

/**
 * Source independence status.
 * CRITICAL RULE: Independent corroboration is NOT inferred solely from different domain names;
 * syndication chains, wire reprints, and circular citations are rigorously distinguished.
 */
export const IndependentCorroborationStatusSchema = z.enum([
  'INDEPENDENT_PRIMARY',
  'INDEPENDENT_CORROBORATION',
  'CIRCULAR_SYNDICATION',
  'SELF_REFERENTIAL_REPRINT',
  'UNCONFIRMED_INDEPENDENCE',
]);

export type IndependentCorroborationStatus = z.infer<typeof IndependentCorroborationStatusSchema>;

/**
 * Lineage and syndication metadata for an evidence source.
 */
export const SourceLineageSchema = z.object({
  sourceId: z.string().uuid(),
  originalPublisher: z.string().optional(),
  syndicationChain: z.array(z.string()).default([]).optional(),
  citingOriginalUrl: z.string().url().optional(),
  isCircularReporting: z.boolean().default(false).optional(),
  corroborationStatus: IndependentCorroborationStatusSchema.default(
    'UNCONFIRMED_INDEPENDENCE',
  ).optional(),
  independenceAnalysisRationale: z.string().min(1),
});

export type SourceLineage = z.infer<typeof SourceLineageSchema>;

/**
 * Source quality and editorial evaluation.
 */
export const SourceQualityClassificationSchema = z.object({
  sourceId: z.string().uuid(),
  trustTier: SourceTrustTierSchema,
  domainVerification: DomainVerificationStatusSchema,
  hasEditorialProcess: z.boolean(),
  classificationRationale: z.string().min(1),
});

export type SourceQualityClassification = z.infer<typeof SourceQualityClassificationSchema>;

/**
 * Candidate URLs returned by search engines during source discovery.
 */
export const DiscoveredSourceCandidateSchema = z.object({
  id: z.string().uuid(),
  claimId: z.string().uuid().optional(),
  queryUsed: z.string().min(1),
  candidateUrl: z.string().url(),
  searchEngineRank: z.number().int().positive(),
  snippet: z.string(),
  discoveredAt: z.string().datetime(),
  origin: ContentOriginSchema.default('EXTERNAL_UNTRUSTED'),
  isContextual: z.boolean().default(false).optional(),
});

export type DiscoveredSourceCandidate = z.infer<typeof DiscoveredSourceCandidateSchema>;

/**
 * Stored evidence source and archived immutable snapshot reference.
 */
export const EvidenceSourceSchema = z.object({
  id: z.string().uuid(),
  url: z.string().url(),
  title: z.string(),
  /**
   * Publication date of the original document.
   * MUST remain null/undefined if unknown; never fabricated or defaulted to today.
   */
  publishedAt: z.string().datetime().nullable().optional(),
  retrievedAt: z.string().datetime(),
  snapshotHashSha256: z.string().regex(/^[a-f0-9]{64}$/i),
  rawContentRef: z.string().optional(),
  origin: ContentOriginSchema.default('EXTERNAL_UNTRUSTED').optional(),
  trustTier: SourceTrustTierSchema.default('UNKNOWN_UNVERIFIED').optional(),
  lineage: SourceLineageSchema.optional(),
  quality: SourceQualityClassificationSchema.optional(),
  discoveredForClaimIds: z.array(z.string().uuid()).default([]).optional(),
  isContextual: z.boolean().default(false).optional(),
  /**
   * Declarative page observations (canonical URL, outbound links). In-memory only.
   * These are signals that limit corroboration; they never prove editorial dependence.
   */
  pageMetadata: z
    .object({
      canonicalUrl: z.string().url().optional(),
      outboundLinkUrls: z.array(z.string().url()).max(200).optional(),
    })
    .optional(),
});

export type EvidenceSource = z.infer<typeof EvidenceSourceSchema>;
