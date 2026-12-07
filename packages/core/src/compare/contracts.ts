import { z } from 'zod';
import {
  EpistemicClassSchema,
  LensAnalysisSchema,
  UncertaintyNoteSchema,
} from '../analysis/contracts';

/**
 * Phase 9 Narrative Compare contracts (`compare/1`).
 *
 * A comparison analyses relationships between submitted documents. It never establishes which
 * document is correct: several documents asserting the same thing does not make it true, and
 * document agreement is kept separate from external factual verification. Every relationship and
 * observation references claim ids and verified spans in the submitted documents.
 */

export const COMPARE_VERSION = 'compare/1' as const;

const Id = z.string().min(1).max(100);
const Uuid = z.string().uuid();
const Sha = z.string().regex(/^[a-f0-9]{64}$/);

// ---------------------------------------------------------------------------
// Limits and request
// ---------------------------------------------------------------------------

export const CompareLimitsSchema = z.object({
  minDocuments: z.literal(2),
  maxDocuments: z.number().int().min(2).max(4),
  maxCharsPerDocument: z.number().int().min(500).max(5000),
  maxClaimsPerDocument: z.number().int().min(1).max(12),
  maxTotalClaims: z.number().int().min(2).max(48),
  maxCandidatePairs: z.number().int().min(1).max(48),
  maxAdjudications: z.number().int().min(0).max(6),
});
export type CompareLimits = z.infer<typeof CompareLimitsSchema>;

export const DEFAULT_COMPARE_LIMITS: CompareLimits = {
  minDocuments: 2,
  maxDocuments: 4,
  maxCharsPerDocument: 5000,
  maxClaimsPerDocument: 12,
  maxTotalClaims: 48,
  maxCandidatePairs: 48,
  maxAdjudications: 6,
};

/**
 * Model requests one comparison attempt may make, recorded as the dispatch reservation: one
 * extraction per document, the adjudication cap and one retry of margin.
 */
export function compareModelRequestReservation(limits: CompareLimits): number {
  return limits.maxDocuments + limits.maxAdjudications + 1;
}

export const CompareDocumentLabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((s) => !/[\p{Cc}<>]/u.test(s), { message: 'Label contains disallowed characters.' });

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

export const CompareDocumentSchema = z.object({
  documentId: Uuid,
  /** 0-based slot order chosen by the user. */
  position: z.number().int().min(0).max(3),
  /** User-visible label, chosen by the user. Not a publication identity. */
  label: z.string().min(1).max(80),
  kind: z.enum(['TEXT', 'URL', 'PDF', 'IMAGE']),
  /** Only metadata the document supplied or the extractor read. Never inferred. */
  metadata: z.object({
    title: z.string().max(500).optional(),
    author: z.string().max(300).optional(),
    publishedAt: z.string().max(40).optional(),
    siteName: z.string().max(200).optional(),
    filename: z.string().max(200).optional(),
    finalUrl: z.string().max(2048).optional(),
    canonicalUrlDeclared: z.string().max(2048).optional(),
  }),
  provenance: z.object({
    extractionLocation: z.enum(['SERVER', 'CLIENT']),
    method: z.string().max(40),
    extractorVersion: z.string().max(100),
    /** SERVER_VERIFIED only for content the server fetched; client files are CLIENT_REPORTED. */
    artifactVerification: z.enum(['SERVER_VERIFIED', 'CLIENT_REPORTED', 'NOT_AVAILABLE']),
    metadataVerification: z.enum(['SERVER_VERIFIED', 'CLIENT_REPORTED', 'NOT_AVAILABLE']),
    /** A URL preview signed by this server for this owner was presented at submission. */
    serverAttested: z.boolean(),
  }),
  textSha256: Sha,
  extractedTextSha256: Sha,
  /** SHA-256 of the selected scope text the claims were extracted from. */
  scopeSha256: Sha,
  selectedChars: z.number().int().nonnegative(),
  totalChars: z.number().int().nonnegative(),
  selectedBlockCount: z.number().int().nonnegative(),
  excludedBlockCount: z.number().int().nonnegative(),
  correctedBlockCount: z.number().int().nonnegative(),
  lowConfidenceOcrBlocks: z.number().int().nonnegative(),
  confirmedByUser: z.boolean(),
  truncatedAtExtraction: z.boolean(),
  warningCodes: z.array(z.string().max(60)).max(30),
  extraction: z.object({
    status: z.enum(['COMPLETE', 'FAILED', 'NOT_RUN']),
    /** Claims the extractor returned. */
    claimsExtracted: z.number().int().nonnegative(),
    /** Claims kept after the per-document and total caps. */
    claimsKept: z.number().int().nonnegative(),
    /** Claims excluded by the caps (disclosed, never silently dropped). */
    claimsOmitted: z.number().int().nonnegative(),
    /** Kept claims whose wording could not be located verbatim in the document. */
    claimsUnlocated: z.number().int().nonnegative(),
    failureCategory: z.string().max(60).optional(),
  }),
});
export type CompareDocument = z.infer<typeof CompareDocumentSchema>;

// ---------------------------------------------------------------------------
// Claims and scope
// ---------------------------------------------------------------------------

export const ClaimModalitySchema = z.enum([
  'FACTUAL',
  'PREDICTION',
  'OPINION',
  'ATTRIBUTED',
  'HYPOTHETICAL',
  'CONDITIONAL',
]);
export type ClaimModality = z.infer<typeof ClaimModalitySchema>;

export const ScopeDimensionSchema = z.enum([
  'ENTITY',
  'PREDICATE',
  'METRIC',
  'UNIT',
  'POPULATION',
  'GEOGRAPHY',
  'TIME_PERIOD',
  'DEFINITION',
  'CONDITIONS',
  'MODALITY',
  'ATTRIBUTION',
]);
export type ScopeDimension = z.infer<typeof ScopeDimensionSchema>;

/** One scope dimension of a claim. `null` means the claim does not state it (unknown). */
export const NormalizedScopeSchema = z.record(ScopeDimensionSchema, z.string().max(200).nullable());
export type NormalizedScope = Partial<Record<ScopeDimension, string | null>>;

/** A span of a submitted document, verified on write and on read. */
export const CompareSpanSchema = z.object({
  documentId: Uuid,
  claimId: Id,
  /** UTF-16 offsets in the document's selected scope text. */
  scopeStart: z.number().int().nonnegative(),
  scopeEnd: z.number().int().positive(),
  /** UTF-16 offsets in the document's normalized text (block-mapped). */
  documentStart: z.number().int().nonnegative().optional(),
  documentEnd: z.number().int().nonnegative().optional(),
  quote: z.string().min(1).max(2000),
  quoteSha256: Sha,
});
export type CompareSpan = z.infer<typeof CompareSpanSchema>;

export const CompareQuantitySchema = z.object({
  text: z.string().max(200),
  value: z.number(),
  dimension: z.string().max(40),
  noun: z.string().max(60).optional(),
  precisionClass: z.string().max(40),
  year: z.number().int().optional(),
});

export const CompareClaimSchema = z.object({
  id: Id,
  documentId: Uuid,
  /** Claim text as extracted (model output). */
  text: z.string().min(1).max(1000),
  /** The original wording in the document, when located verbatim. */
  span: CompareSpanSchema.optional(),
  located: z.boolean(),
  regions: z
    .array(
      z.object({
        blockId: z.string().max(64),
        page: z.number().int().positive().optional(),
        documentStart: z.number().int().nonnegative(),
        documentEnd: z.number().int().nonnegative(),
        method: z.string().max(40),
        lowConfidenceOcr: z.boolean(),
        heading: z.boolean(),
      }),
    )
    .max(10),
  modality: ClaimModalitySchema,
  /** True when the claim's wording is negated. */
  negated: z.boolean(),
  /** The named speaker or source of an attributed statement, as written. */
  attribution: z.string().max(200).optional(),
  scope: NormalizedScopeSchema,
  quantities: z.array(CompareQuantitySchema).max(12),
  lowConfidenceOcr: z.boolean(),
  ambiguous: z.boolean(),
});
export type CompareClaim = z.infer<typeof CompareClaimSchema>;

// ---------------------------------------------------------------------------
// Candidates and relationships
// ---------------------------------------------------------------------------

export const CompareCandidateSchema = z.object({
  id: z.string().regex(/^cp-[a-f0-9]{16}$/),
  claimIds: z.tuple([Id, Id]),
  score: z.number().min(0).max(1),
  signals: z.array(z.string().max(60)).max(10),
});
export type CompareCandidate = z.infer<typeof CompareCandidateSchema>;

export const CrossDocRelationTypeSchema = z.enum([
  'EQUIVALENT',
  'COMPATIBLE',
  'DIRECT_CONTRADICTION',
  'NUMERICAL_INCONSISTENCY',
  'SCOPE_DIFFERENCE',
  'TEMPORAL_DIFFERENCE',
  'DEFINITION_DIFFERENCE',
  'QUALIFICATION',
  'ADDITIONAL_CONTEXT',
  'DIFFERENT_ATTRIBUTION',
  'DIFFERENT_MODALITY',
  'UNRESOLVED',
]);
export type CrossDocRelationType = z.infer<typeof CrossDocRelationTypeSchema>;

export const ScopeComparisonSchema = z.record(
  ScopeDimensionSchema,
  z.enum(['MATCH', 'DIFFERENT', 'UNKNOWN']),
);
export type ScopeComparison = Partial<Record<ScopeDimension, 'MATCH' | 'DIFFERENT' | 'UNKNOWN'>>;

export const NumericalComparisonSchema = z.object({
  status: z.enum([
    /** Same quantity at the stated precision, and every known scope dimension matches. */
    'ESTABLISHED_COMPATIBLE',
    /** The arithmetic agrees, but at least one scope dimension is unknown on one side. */
    'CONDITIONALLY_COMPATIBLE',
    /** Disjoint at the stated precision, and every scope dimension either document states matches. */
    'INCONSISTENT',
    /** Disjoint, but a dimension neither document states (period, place, population) is assumed shared. */
    'CONDITIONALLY_INCONSISTENT',
    /** Different or unestablished scope, unit or precision: no conclusion. */
    'INDETERMINATE',
  ]),
  method: z.enum(['POINT_COMPARISON', 'RELATIVE_CHANGE', 'PERCENTAGE_POINT_CHANGE', 'DIRECTION']),
  operands: z
    .array(
      z.object({
        claimId: Id,
        text: z.string().max(200),
        value: z.number(),
        unit: z.string().max(60),
      }),
    )
    .min(1)
    .max(4),
  formula: z.string().max(300),
  result: z.string().max(200),
  assumptions: z.array(z.string().max(300)).max(6),
  reason: z.string().max(400),
});
export type NumericalComparison = z.infer<typeof NumericalComparisonSchema>;

export const ExternalVerificationStatusSchema = z.enum([
  'NOT_EXTERNALLY_VERIFIED',
  'VERIFICATION_QUEUED',
  'VERIFICATION_IN_PROGRESS',
  'VERIFIED_ASSESSMENT_AVAILABLE',
  'INSUFFICIENT_EVIDENCE',
  'CONFLICTING_EVIDENCE',
  'INCOMPLETE_VERIFICATION',
]);
export type ExternalVerificationStatus = z.infer<typeof ExternalVerificationStatusSchema>;

export const RelationshipDerivationSchema = z.enum([
  'DETERMINISTIC_NUMERICAL',
  'DETERMINISTIC_SCOPE',
  'DETERMINISTIC_LEXICAL',
  'DETERMINISTIC_MODALITY',
  'MODEL_ADJUDICATED',
  'NOT_ADJUDICATED',
]);

export const CrossDocRelationshipSchema = z.object({
  id: z.string().regex(/^cr-[a-f0-9]{16}$/),
  type: CrossDocRelationTypeSchema,
  claimIds: z.tuple([Id, Id]),
  documentIds: z.tuple([Uuid, Uuid]),
  /** One verified span per participating claim (claims without a located span abstain). */
  spans: z.array(CompareSpanSchema).max(2),
  scopeComparison: ScopeComparisonSchema,
  epistemic: EpistemicClassSchema,
  derivation: RelationshipDerivationSchema,
  explanation: z.string().min(1).max(800),
  uncertainty: z.array(UncertaintyNoteSchema).max(8),
  numerical: NumericalComparisonSchema.optional(),
  /** Always NOT_EXTERNALLY_VERIFIED in the stored report; read-time status is in `verifications`. */
  externalVerification: ExternalVerificationStatusSchema,
});
export type CrossDocRelationship = z.infer<typeof CrossDocRelationshipSchema>;

export const AlignedGroupSchema = z.object({
  id: z.string().regex(/^cg-[a-f0-9]{16}$/),
  claimIds: z.array(Id).min(2).max(4),
  documentIds: z.array(Uuid).min(2).max(4),
  /** COMPATIBLE when any member pair is only compatible. */
  agreement: z.enum(['EQUIVALENT', 'COMPATIBLE']),
  relationshipIds: z.array(z.string()).max(6),
});
export type AlignedGroup = z.infer<typeof AlignedGroupSchema>;

export const MatrixCellStatusSchema = z.enum([
  'EQUIVALENT_OR_COMPATIBLE',
  'CONTRADICTORY',
  'QUALIFICATION',
  'DIFFERENT_SCOPE',
  'NOT_IDENTIFIED_IN_SELECTED_CONTENT',
  'UNRESOLVED',
  'NOT_EVALUATED',
  /** The row's anchor claim belongs to this document. */
  'ASSERTED',
]);
export type MatrixCellStatus = z.infer<typeof MatrixCellStatusSchema>;

export const ClaimMatrixSchema = z.object({
  rows: z
    .array(
      z.object({
        id: z.string().max(40),
        label: z.string().max(300),
        kind: z.enum(['GROUP', 'RELATIONSHIP', 'UNMATCHED_CLAIM']),
        cells: z
          .array(
            z.object({
              documentId: Uuid,
              status: MatrixCellStatusSchema,
              claimIds: z.array(Id).max(4),
              relationshipIds: z.array(z.string()).max(6),
            }),
          )
          .min(2)
          .max(4),
      }),
    )
    .max(120),
});
export type ClaimMatrix = z.infer<typeof ClaimMatrixSchema>;

// ---------------------------------------------------------------------------
// Narrative, lineage, coverage
// ---------------------------------------------------------------------------

export const NarrativeKindSchema = z.enum([
  'RELATIVE_VS_ABSOLUTE_EMPHASIS',
  'DIFFERENT_BASELINE',
  'ADDITIONAL_QUALIFICATION',
  'DIFFERENT_TIME_WINDOW',
  'DIFFERENT_POPULATION',
  'HEADLINE_VS_BODY',
  'ATTRIBUTION_DIFFERENCE',
  'CONSEQUENCE_EMPHASIS',
  'CONTEXT_PRESENT_IN_ONE',
]);
export type NarrativeKind = z.infer<typeof NarrativeKindSchema>;

export const NarrativeObservationSchema = z.object({
  id: z.string().regex(/^cn-[a-f0-9]{16}$/),
  kind: NarrativeKindSchema,
  documentIds: z.array(Uuid).min(1).max(4),
  claimIds: z.array(Id).min(1).max(4),
  spans: z.array(CompareSpanSchema).min(1).max(4),
  explanation: z.string().min(1).max(800),
  epistemic: EpistemicClassSchema,
  /**
   * PRESENT_NOT_IDENTIFIED: context present in one selection and not identified in another
   * (never an omission finding). Other kinds are PRESENTATION_DIFFERENCE.
   */
  level: z.enum(['PRESENTATION_DIFFERENCE', 'PRESENT_NOT_IDENTIFIED']),
  uncertainty: z.array(UncertaintyNoteSchema).max(6),
  relationshipIds: z.array(z.string()).max(6),
});
export type NarrativeObservation = z.infer<typeof NarrativeObservationSchema>;

export const CompareLineageSignalKindSchema = z.enum([
  'TEXT_OVERLAP',
  'ATTRIBUTION_STATEMENT',
  'SYNDICATION_NOTICE',
  'CANONICAL_LINK',
  'SAME_REGISTERED_DOMAIN',
]);

export const CompareLineageSchema = z.object({
  pairs: z
    .array(
      z.object({
        documentIds: z.tuple([Uuid, Uuid]),
        signals: z
          .array(
            z.object({
              kind: CompareLineageSignalKindSchema,
              detail: z.string().max(300),
              epistemic: EpistemicClassSchema,
            }),
          )
          .min(1)
          .max(8),
      }),
    )
    .max(6),
  /** Publication dates as stated by the documents. Order never establishes copying direction. */
  publicationDates: z.array(z.object({ documentId: Uuid, publishedAt: z.string().max(40) })).max(4),
  limitations: z.array(z.string().max(400)).max(8),
});
export type CompareLineage = z.infer<typeof CompareLineageSchema>;

export const CapabilityStatusSchema = z.enum([
  'AVAILABLE',
  /** The prompt exists but no qualified model may run it; nothing was executed. */
  'QUALIFICATION_BLOCKED',
  'NOT_REQUIRED',
  'NOT_IMPLEMENTED',
]);

export const CompareCoverageSchema = z.object({
  documentsSubmitted: z.number().int().min(0).max(4),
  documentsProcessed: z.number().int().min(0).max(4),
  charactersSelected: z.number().int().nonnegative(),
  charactersExcluded: z.number().int().nonnegative(),
  claimsExtracted: z.number().int().nonnegative(),
  claimsKept: z.number().int().nonnegative(),
  claimsOmittedByLimit: z.number().int().nonnegative(),
  claimsUnlocated: z.number().int().nonnegative(),
  candidatePairsScored: z.number().int().nonnegative(),
  candidatesGenerated: z.number().int().nonnegative(),
  candidatesEvaluated: z.number().int().nonnegative(),
  candidatesOmittedByLimit: z.number().int().nonnegative(),
  adjudicationsRequested: z.number().int().nonnegative(),
  adjudicationsRun: z.number().int().nonnegative(),
  adjudicationsSkipped: z.number().int().nonnegative(),
  unresolvedRelationships: z.number().int().nonnegative(),
  complete: z.boolean(),
  limitations: z.array(z.string().max(400)).max(16),
  capabilities: z.object({
    perDocumentExtraction: CapabilityStatusSchema,
    deterministicAlignment: CapabilityStatusSchema,
    numericalComparison: CapabilityStatusSchema,
    semanticAdjudication: CapabilityStatusSchema,
    narrativeObservations: CapabilityStatusSchema,
    lineageSignals: CapabilityStatusSchema,
    hyperlinkLineage: CapabilityStatusSchema,
    externalVerification: z.literal('USER_TRIGGERED'),
  }),
});
export type CompareCoverage = z.infer<typeof CompareCoverageSchema>;

export const CompareReportSchema = z.object({
  version: z.literal(COMPARE_VERSION),
  comparisonId: Uuid,
  status: z.enum(['COMPLETED', 'PARTIAL', 'FAILED']),
  limits: CompareLimitsSchema,
  documents: z.array(CompareDocumentSchema).min(2).max(4),
  claims: z.array(CompareClaimSchema).max(48),
  candidates: z.array(CompareCandidateSchema).max(48),
  relationships: z.array(CrossDocRelationshipSchema).max(48),
  groups: z.array(AlignedGroupSchema).max(48),
  matrix: ClaimMatrixSchema,
  narrative: z.array(NarrativeObservationSchema).max(60),
  lens: z.array(z.object({ documentId: Uuid, lens: LensAnalysisSchema })).max(4),
  lineage: CompareLineageSchema,
  coverage: CompareCoverageSchema,
  resources: z.object({
    modelRequests: z.number().int().nonnegative(),
    reservedModelRequests: z.number().int().nonnegative(),
    extractionCalls: z.number().int().nonnegative(),
    adjudicationCalls: z.number().int().nonnegative(),
    searchRequests: z.literal(0),
    durationMs: z.number().int().nonnegative(),
  }),
  /** Deterministic plain-language summary. Never says which document is correct. */
  summary: z.string().max(1500),
  notices: z.array(z.string().max(400)).max(12),
  generatedAt: z.string(),
});
export type CompareReport = z.infer<typeof CompareReportSchema>;

// ---------------------------------------------------------------------------
// External verification (read-time)
// ---------------------------------------------------------------------------

export const CompareVerificationRequestSchema = z.object({
  claimIds: z.array(Id).min(1).max(4),
});

export const CompareVerificationSchema = z.object({
  investigationId: Uuid,
  claimIds: z.array(Id).min(1).max(4),
  status: ExternalVerificationStatusSchema,
  createdAt: z.string(),
  /** Per-claim verdicts of the linked investigation, when it produced a report. */
  verdicts: z
    .array(z.object({ claimText: z.string().max(1000), factualStatus: z.string().max(40) }))
    .max(20)
    .optional(),
});
export type CompareVerification = z.infer<typeof CompareVerificationSchema>;
