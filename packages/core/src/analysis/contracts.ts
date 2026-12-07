import { z } from 'zod';

/**
 * Phase 8 shared analysis contracts: Lens (contextual and narrative findings), Challenge
 * (counterevidence investigation) and Trace (evidence and provenance graph).
 *
 * Every record carries an epistemic class so a reader can tell what was observed, what a
 * document or source asserts, what was computed deterministically, what a model inferred and
 * what is unresolved. Quotation containment (a passage found verbatim in a snapshot) is never
 * treated as semantic support.
 */

export const ANALYSIS_VERSIONS = {
  LENS: 'lens/1',
  CHALLENGE: 'challenge/1',
  TRACE: 'trace/1',
} as const;

export const EpistemicClassSchema = z.enum([
  /** Directly observed in a preserved snapshot or the submitted text (a link, a quotation). */
  'OBSERVED',
  /** Asserted by the submitted document (the subject of the investigation). */
  'DOCUMENT_ASSERTED',
  /** Asserted by a source (an attribution statement, a declared canonical URL). */
  'SOURCE_ATTRIBUTED',
  /** Computed deterministically from stated values. */
  'COMPUTED',
  /** Proposed by a model and not independently established. */
  'MODEL_INFERRED',
  /** Not known or not resolved by the investigated evidence. */
  'UNRESOLVED',
]);
export type EpistemicClass = z.infer<typeof EpistemicClassSchema>;

export const ModuleStatusSchema = z.enum([
  /** The module ran and produced at least one finding or question. */
  'COMPLETED',
  /** The module ran over the available evidence and found nothing eligible. */
  'NO_ELIGIBLE_FINDINGS',
  /** The module ran on partial inputs (for example framing was not evaluated). */
  'PARTIAL',
  'NOT_RUN',
  'FAILED',
]);
export type ModuleStatus = z.infer<typeof ModuleStatusSchema>;

export const UncertaintyNoteSchema = z.object({
  code: z.string().min(1).max(60),
  message: z.string().min(1).max(600),
});
export type UncertaintyNote = z.infer<typeof UncertaintyNoteSchema>;

/** Offsets (UTF-16) of a passage inside the submitted statement text. */
export const StatementSpanSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  text: z.string().max(2000),
});
export type StatementSpan = z.infer<typeof StatementSpanSchema>;

/** Reference to a deterministically verified passage in a preserved snapshot. */
// Ids are report entity ids (UUIDs in live reports; curated fixtures may use other stable ids).
const EntityId = z.string().min(1).max(100);

export const EvidenceReferenceSchema = z.object({
  sourceId: EntityId,
  /** Citation id when the passage is a verified citation of the report. */
  citationId: EntityId.optional(),
  /** Evidence span id (framing spans and citation spans share this id space). */
  spanId: EntityId.optional(),
  quotation: z.string().min(1).max(4000),
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().positive(),
  /** True when the passage was verified verbatim against the snapshot. Not semantic support. */
  containmentVerified: z.boolean(),
});
export type EvidenceReference = z.infer<typeof EvidenceReferenceSchema>;

// ---------------------------------------------------------------------------
// Lens
// ---------------------------------------------------------------------------

export const LensCategorySchema = z.enum([
  'MISSING_DENOMINATOR',
  'MISSING_BASELINE',
  'SELECTIVE_TIMEFRAME',
  'SCOPE_MISMATCH',
  'ABSOLUTE_VS_RELATIVE',
  'PERCENTAGE_POINT_CONFUSION',
  'NOMINAL_VS_REAL',
  'CORRELATION_AS_CAUSATION',
  'OMITTED_QUALIFICATION',
  'SELECTIVE_EVIDENCE',
  'MISLEADING_QUOTATION_CONTEXT',
  'UNSUPPORTED_GENERALIZATION',
  'UNREPRESENTATIVE_EXAMPLE',
  'AMBIGUOUS_DEFINITION',
]);
export type LensCategory = z.infer<typeof LensCategorySchema>;

/**
 * What Lens can actually do for each category in this version. Shared by the builder (which drops
 * anything outside it), the API (stored with each Lens), the UI and the clipboard text.
 *
 * - ESTABLISHABLE: an ESTABLISHED finding is possible (verified framing over eligible established
 *   sources, or deterministic computation). Questions may also appear.
 * - QUESTION_ONLY: a deterministic text pattern may raise an unresolved question; never a finding.
 * - NOT_ANALYZED: defined in the taxonomy but no detector exists. No finding or question is ever
 *   produced, so the absence of one says nothing about the statement.
 */
export const LensCategorySupportSchema = z.enum(['ESTABLISHABLE', 'QUESTION_ONLY', 'NOT_ANALYZED']);
export type LensCategorySupport = z.infer<typeof LensCategorySupportSchema>;

export const LENS_CATEGORY_SUPPORT: Readonly<Record<LensCategory, LensCategorySupport>> = {
  MISSING_DENOMINATOR: 'ESTABLISHABLE',
  MISSING_BASELINE: 'ESTABLISHABLE',
  SELECTIVE_TIMEFRAME: 'ESTABLISHABLE',
  OMITTED_QUALIFICATION: 'ESTABLISHABLE',
  MISLEADING_QUOTATION_CONTEXT: 'ESTABLISHABLE',
  PERCENTAGE_POINT_CONFUSION: 'ESTABLISHABLE',
  ABSOLUTE_VS_RELATIVE: 'QUESTION_ONLY',
  NOMINAL_VS_REAL: 'QUESTION_ONLY',
  CORRELATION_AS_CAUSATION: 'QUESTION_ONLY',
  SCOPE_MISMATCH: 'NOT_ANALYZED',
  SELECTIVE_EVIDENCE: 'NOT_ANALYZED',
  UNSUPPORTED_GENERALIZATION: 'NOT_ANALYZED',
  UNREPRESENTATIVE_EXAMPLE: 'NOT_ANALYZED',
  AMBIGUOUS_DEFINITION: 'NOT_ANALYZED',
};

export const LensCapabilitiesSchema = z.object({
  establishable: z.array(LensCategorySchema).max(14),
  questionOnly: z.array(LensCategorySchema).max(14),
  notAnalyzed: z.array(LensCategorySchema).max(14),
});
export type LensCapabilities = z.infer<typeof LensCapabilitiesSchema>;

/** Categories grouped by support level, in taxonomy order. */
export function lensCapabilities(): LensCapabilities {
  const of = (s: LensCategorySupport) =>
    LensCategorySchema.options.filter((c) => LENS_CATEGORY_SUPPORT[c] === s);
  return {
    establishable: of('ESTABLISHABLE'),
    questionOnly: of('QUESTION_ONLY'),
    notAnalyzed: of('NOT_ANALYZED'),
  };
}

export const LensFindingStatusSchema = z.enum([
  /** Grounded by verified eligible evidence or a deterministic computation. */
  'ESTABLISHED',
  /** A question worth checking. Not proof that anything was omitted or misleading. */
  'UNRESOLVED_QUESTION',
]);

export const LensFindingBasisSchema = z.enum([
  /** Statement framing verified the omission against eligible established sources. */
  'VERIFIED_FRAMING',
  /** Deterministic arithmetic over figures stated in the submitted text. */
  'NUMERICAL_COMPUTATION',
  /** A comparison model proposed an omission with a passage; not established. */
  'MODEL_PROPOSED_CONTEXT',
  /** A deterministic pattern in the submitted text; not established. */
  'TEXT_PATTERN',
]);

export const LensFindingSchema = z.object({
  /** Deterministic id derived from category, basis and anchors. Stable across rebuilds. */
  id: z.string().regex(/^lf-[a-f0-9]{16}$/),
  category: LensCategorySchema,
  status: LensFindingStatusSchema,
  basis: LensFindingBasisSchema,
  epistemic: EpistemicClassSchema,
  claimIds: z.array(EntityId).max(50),
  statementSpans: z.array(StatementSpanSchema).max(20),
  explanation: z.string().min(1).max(1500),
  /** The missing or qualifying context, only as stated by verified evidence or computation. */
  missingContext: z.string().max(1500).optional(),
  evidence: z.array(EvidenceReferenceSchema).max(20),
  computationIds: z.array(z.string()).max(10),
  materialityRationale: z.string().max(1500).optional(),
  scope: z.string().max(600).optional(),
  uncertainty: z.array(UncertaintyNoteSchema).max(10),
  /** Suggested clarification, only when the finding is established and grounded. */
  clarification: z.string().max(800).optional(),
});
export type LensFinding = z.infer<typeof LensFindingSchema>;

export const PrecisionClassSchema = z.enum([
  'EXACT_STATED',
  'APPROXIMATE_STATED',
  'DECIMAL_STATED',
  'INTEGER_STATED',
  'ROUND_UNSPECIFIED',
  'SCALED',
  'RANGE',
  'BOUND',
]);
export type PrecisionClass = z.infer<typeof PrecisionClassSchema>;

export const NumericalQuantitySchema = z.object({
  id: z.string().regex(/^q-[a-f0-9]{12}$/),
  text: z.string().min(1).max(200),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  value: z.number(),
  dimension: z.string().max(40),
  /** Counted noun, when the text names one. */
  noun: z.string().max(60).optional(),
  precisionClass: PrecisionClassSchema,
  kind: z.enum(['POINT', 'RANGE', 'LOWER_BOUND', 'UPPER_BOUND']),
  /** True for an integer count with no stated precision: neither exact nor approximate is known. */
  precisionUnstated: z.boolean(),
  year: z.number().int().optional(),
  scope: z.string().max(60).optional(),
  per: z.string().max(60).optional(),
});
export type NumericalQuantity = z.infer<typeof NumericalQuantitySchema>;

export const NumericalComputationSchema = z.object({
  id: z.string().regex(/^nc-[a-f0-9]{12}$/),
  method: z.enum([
    'PERCENTAGE_POINT_DIFFERENCE',
    'RELATIVE_CHANGE',
    'ABSOLUTE_DIFFERENCE',
    'INTERNAL_CONSISTENCY',
  ]),
  inputs: z
    .array(
      z.object({
        quantityId: z.string(),
        text: z.string().max(200),
        value: z.number(),
        /** Where the value came from. Phase 8 computes only over the submitted text. */
        provenance: z.literal('SUBMITTED_TEXT'),
      }),
    )
    .min(1)
    .max(4),
  result: z.number(),
  unit: z.string().max(40),
  /** Result rounded for display, with the rule used. */
  displayResult: z.string().max(60),
  rounding: z.string().max(120),
  assumptions: z.array(z.string().max(300)).max(5),
  explanation: z.string().max(600),
});
export type NumericalComputation = z.infer<typeof NumericalComputationSchema>;

export const LensAnalysisSchema = z.object({
  version: z.literal(ANALYSIS_VERSIONS.LENS),
  status: ModuleStatusSchema,
  findings: z.array(LensFindingSchema).max(60),
  quantities: z.array(NumericalQuantitySchema).max(60),
  computations: z.array(NumericalComputationSchema).max(30),
  /** Statement-level framing, kept separate from atomic factual accuracy. */
  framing: z.object({
    evaluated: z.boolean(),
    classification: z.string().max(60).optional(),
    evidenceOutcome: z.string().max(60).optional(),
    verified: z.boolean(),
  }),
  coverage: z.object({
    contextualSourcesEvaluated: z.number().int().nonnegative(),
    eligibleContextualPassages: z.number().int().nonnegative(),
    modelProposedGapsConsidered: z.number().int().nonnegative(),
    limitations: z.array(z.string().max(400)).max(12),
  }),
  /** Plain-language summary. Never says that nothing was omitted. */
  notice: z.string().max(800),
  /**
   * Category support at build time (additive; absent on Lens built before the acceptance fix,
   * where readers fall back to `lensCapabilities()`).
   */
  capabilities: LensCapabilitiesSchema.optional(),
});
export type LensAnalysis = z.infer<typeof LensAnalysisSchema>;

// ---------------------------------------------------------------------------
// Source lineage (report-time signals)
// ---------------------------------------------------------------------------

export const LineageSignalKindSchema = z.enum([
  'SAME_REGISTERED_DOMAIN',
  'CANONICAL_LINK',
  'LINKS_TO_OTHER_PAGE',
  'ATTRIBUTION_STATEMENT',
  'TEXT_OVERLAP',
]);

export const SourceLineageAnalysisSchema = z.object({
  version: z.literal('lineage/1'),
  /** Observations about individual sources (what each page declares or links to). */
  sources: z
    .array(
      z.object({
        sourceId: z.string().uuid(),
        registeredDomain: z.string().max(253),
        canonicalUrlDeclared: z.string().max(2048).optional(),
        /** Other report sources this page links to (by source id). */
        linksToSourceIds: z.array(z.string().uuid()).max(50),
      }),
    )
    .max(100),
  /** Pairs with at least one possible-shared-origin signal. Absence proves nothing. */
  pairs: z
    .array(
      z.object({
        sourceIds: z.tuple([z.string().uuid(), z.string().uuid()]),
        signals: z
          .array(z.object({ kind: LineageSignalKindSchema, detail: z.string().max(300) }))
          .min(1)
          .max(10),
      }),
    )
    .max(300),
  /** Directed attribution statements: the "from" page names the "to" source as an origin. */
  attributions: z
    .array(z.object({ fromSourceId: z.string().uuid(), toSourceId: z.string().uuid() }))
    .max(300)
    .default([]),
  coverage: z.object({
    pageMetadataAvailable: z.boolean(),
    snapshotsCompared: z.number().int().nonnegative(),
    limitations: z.array(z.string().max(400)).max(8),
  }),
});
export type SourceLineageAnalysis = z.infer<typeof SourceLineageAnalysisSchema>;

// ---------------------------------------------------------------------------
// Challenge
// ---------------------------------------------------------------------------

export const ChallengeModeSchema = z.enum([
  'COUNTEREVIDENCE',
  'ALTERNATIVE_EXPLANATION',
  'SCOPE_QUALIFICATION',
]);
export type ChallengeMode = z.infer<typeof ChallengeModeSchema>;

export const ChallengeLimitsSchema = z.object({
  maxQueries: z.number().int().min(1).max(8),
  maxRounds: z.number().int().min(1).max(3),
  maxCandidateUrls: z.number().int().min(1).max(24),
  maxNewSnapshots: z.number().int().min(0).max(12),
  maxComparisons: z.number().int().min(1).max(12),
  maxHypothesisRequests: z.number().int().min(0).max(1),
});
export type ChallengeLimits = z.infer<typeof ChallengeLimitsSchema>;

export const DEFAULT_CHALLENGE_LIMITS: ChallengeLimits = {
  maxQueries: 4,
  maxRounds: 2,
  maxCandidateUrls: 12,
  maxNewSnapshots: 6,
  maxComparisons: 6,
  // Off by default: `challenge-hypotheses/v1` has no qualification record. Even when enabled, the
  // Challenge stage runs it only through a provider with a qualified route for that prompt.
  maxHypothesisRequests: 0,
};

/**
 * Model requests one Challenge attempt may make, recorded as the dispatch reservation:
 * comparisons plus the optional hypothesis request plus one retry of margin.
 */
export function challengeModelRequestReservation(limits: ChallengeLimits): number {
  return limits.maxComparisons + limits.maxHypothesisRequests + 1;
}

export const ChallengeRequestSchema = z.object({
  claimId: z.string().uuid(),
  mode: ChallengeModeSchema,
  /** CLAIM: test the claim itself. CONCLUSION: test the parent's verdict on it. */
  target: z.enum(['CLAIM', 'CONCLUSION']),
});
export type ChallengeRequest = z.infer<typeof ChallengeRequestSchema>;

export const ChallengeStrategyKindSchema = z.enum([
  'REUSE_EXISTING_SNAPSHOTS',
  'NEUTRAL_VERIFICATION',
  'PRIMARY_RECORDS',
  'CORRECTIONS_AND_RETRACTIONS',
  'SCOPE_AND_DEFINITIONS',
  'ALTERNATIVE_EXPLANATION',
  'QUALIFYING_EVIDENCE',
  'FACT_CHECKS',
]);
export type ChallengeStrategyKind = z.infer<typeof ChallengeStrategyKindSchema>;

export const ChallengeStrategySchema = z.object({
  id: z.string().min(1).max(40),
  kind: ChallengeStrategyKindSchema,
  round: z.number().int().min(0).max(3),
  /** The query actually sent (stored owner-scoped; never logged). Absent for reuse. */
  query: z.string().max(300).optional(),
  status: z.enum([
    'RUN',
    'NO_RESULTS',
    'SKIPPED_LIMIT',
    'SKIPPED_BUDGET',
    'SKIPPED_DEADLINE',
    'FAILED',
  ]),
  resultsReturned: z.number().int().nonnegative(),
  candidatesKept: z.number().int().nonnegative(),
});
export type ChallengeStrategy = z.infer<typeof ChallengeStrategySchema>;

export const CounterevidenceRelationSchema = z.enum([
  'GENUINE_CONTRADICTION',
  'SCOPE_MISMATCH',
  'METHODOLOGICAL_DISAGREEMENT',
  'DIFFERENT_PERIOD',
  'MATERIAL_QUALIFICATION',
  'UNRESOLVED_CONFLICT',
  'UNSUPPORTED_OBJECTION',
  'SUPPORTS_ORIGINAL',
  'NOT_RELEVANT',
  'NOT_COMPARED',
]);
export type CounterevidenceRelation = z.infer<typeof CounterevidenceRelationSchema>;

export const ChallengePassageSchema = z.object({
  id: z.string().uuid(),
  sourceId: z.string().uuid(),
  spanId: z.string().uuid(),
  quotation: z.string().min(1).max(4000),
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().positive(),
  spanHashSha256: z.string().regex(/^[a-f0-9]{64}$/),
  verificationStatus: z.enum(['EXACT_MATCH_VERIFIED', 'NORMALIZED_MATCH_VERIFIED']),
  stance: z.enum(['SUPPORTS', 'CONTRADICTS', 'QUALIFIES']),
  /** Whether this passage came from the parent investigation (reused) or was retrieved now. */
  origin: z.enum(['PARENT_INVESTIGATION', 'CHALLENGE_RETRIEVAL']),
});
export type ChallengePassage = z.infer<typeof ChallengePassageSchema>;

export const ChallengeSourceSchema = z.object({
  sourceId: z.string().uuid(),
  url: z.string().max(2048),
  title: z.string().max(500),
  trustTier: z.string().max(60),
  evidenceClass: z.enum(['ESTABLISHED', 'VERIFIED_SECONDARY', 'UNVERIFIED']),
  origin: z.enum(['PARENT_INVESTIGATION', 'CHALLENGE_RETRIEVAL']),
  strategyIds: z.array(z.string()).max(10),
  relation: CounterevidenceRelationSchema,
  /** Deterministic gate reasons that explain the relation (codes from the comparison gate). */
  relationBasis: z.string().max(600),
  passageIds: z.array(z.string().uuid()).max(10),
  /** Eligible to establish or qualify a conclusion under the source policy. */
  eligible: z.boolean(),
});
export type ChallengeSource = z.infer<typeof ChallengeSourceSchema>;

export const AlternativeExplanationSchema = z.object({
  id: z.string().min(1).max(40),
  text: z.string().min(1).max(400),
  epistemic: z.literal('MODEL_INFERRED'),
  status: z.enum(['UNTESTED', 'NO_ELIGIBLE_EVIDENCE_FOUND', 'RELATED_EVIDENCE_FOUND']),
  strategyId: z.string().max(40).optional(),
  passageIds: z.array(z.string().uuid()).max(10),
  note: z.string().max(400),
});
export type AlternativeExplanation = z.infer<typeof AlternativeExplanationSchema>;

export const ChallengeOutcomeSchema = z.enum([
  'MATERIAL_COUNTEREVIDENCE_IDENTIFIED',
  'MATERIAL_QUALIFICATION_IDENTIFIED',
  'CONFLICTING_ELIGIBLE_EVIDENCE',
  'NO_MATERIAL_COUNTEREVIDENCE_IN_SCOPE',
  'INSUFFICIENT_EVIDENCE',
  'INCOMPLETE_EXECUTION',
]);
export type ChallengeOutcome = z.infer<typeof ChallengeOutcomeSchema>;

export const ChallengeResultSchema = z.object({
  version: z.literal(ANALYSIS_VERSIONS.CHALLENGE),
  challengeId: z.string().uuid(),
  parentInvestigationId: z.string().uuid(),
  request: ChallengeRequestSchema,
  target: z.object({
    claimId: z.string().uuid(),
    claimText: z.string().max(5000),
  }),
  originalAssessment: z.object({
    factualStatus: z.string().max(40),
    supportingSourceIds: z.array(z.string().uuid()).max(50),
    contradictingSourceIds: z.array(z.string().uuid()).max(50),
  }),
  limits: ChallengeLimitsSchema,
  strategies: z.array(ChallengeStrategySchema).max(16),
  sources: z.array(ChallengeSourceSchema).max(40),
  passages: z.array(ChallengePassageSchema).max(60),
  alternativeExplanations: z.array(AlternativeExplanationSchema).max(4),
  /** Pairs among eligible sources with a possible-shared-origin signal (not credited twice). */
  dependenceSignals: z
    .array(
      z.object({
        sourceIds: z.tuple([z.string().uuid(), z.string().uuid()]),
        kinds: z.array(LineageSignalKindSchema).min(1).max(10),
      }),
    )
    .max(60),
  outcome: ChallengeOutcomeSchema,
  /** Policy outcome over parent and new evidence together. */
  combinedPolicyOutcome: z.enum(['SUPPORTED', 'CONTRADICTED', 'CONFLICTING', 'INSUFFICIENT']),
  combinedPolicyReason: z.string().max(60),
  /** Present only when the policy outcome over all evidence differs from the original verdict. */
  proposedAssessment: z
    .object({
      factualStatus: z.enum(['FACTUALLY_ACCURATE', 'FACTUALLY_INACCURATE', 'UNVERIFIABLE']),
      basis: z.string().max(600),
      establishingSourceIds: z.array(z.string().uuid()).max(10),
    })
    .optional(),
  unresolvedQuestions: z.array(z.string().max(400)).max(10),
  uncertainty: z.array(UncertaintyNoteSchema).max(12),
  coverage: z.object({
    queriesRun: z.number().int().nonnegative(),
    roundsRun: z.number().int().nonnegative(),
    candidateUrls: z.number().int().nonnegative(),
    snapshotsReused: z.number().int().nonnegative(),
    snapshotsFetched: z.number().int().nonnegative(),
    comparisonsRun: z.number().int().nonnegative(),
    complete: z.boolean(),
    limitations: z.array(z.string().max(400)).max(10),
  }),
  resources: z.object({
    modelRequests: z.number().int().nonnegative(),
    searchRequests: z.number().int().nonnegative(),
    fetches: z.number().int().nonnegative(),
    reservedModelRequests: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative(),
  }),
  summary: z.string().max(1500),
  generatedAt: z.string(),
});
export type ChallengeResult = z.infer<typeof ChallengeResultSchema>;

// ---------------------------------------------------------------------------
// Trace
// ---------------------------------------------------------------------------

export const TraceNodeTypeSchema = z.enum([
  'DOCUMENT',
  'DOCUMENT_REGION',
  'CLAIM',
  'SOURCE',
  'SNAPSHOT',
  'PASSAGE',
  'LENS_FINDING',
  'CHALLENGE',
  'COMPUTATION',
  // Phase 9 Compare.
  'ALIGNED_GROUP',
  'NARRATIVE_OBSERVATION',
  'LINKED_INVESTIGATION',
]);
export type TraceNodeType = z.infer<typeof TraceNodeTypeSchema>;

export const TraceEdgeTypeSchema = z.enum([
  'EXTRACTED_FROM',
  'CONTAINS',
  'SUPPORTS',
  'CONTRADICTS',
  'QUALIFIES',
  'PROVIDES_CONTEXT',
  'CITES',
  'LINKS_TO',
  'DECLARES_CANONICAL',
  'ATTRIBUTES_TO',
  'POSSIBLE_SHARED_ORIGIN',
  'COMPUTED_FROM',
  'CHALLENGES',
  'DERIVED_FROM',
  // Phase 9 Compare: relationships between claims of different submitted documents.
  'ALIGNS_WITH',
  'CONFLICTS_WITH',
  'DIFFERS_IN_SCOPE',
  'UNRESOLVED_RELATION',
  'MEMBER_OF',
  'OBSERVED_IN',
  'VERIFIES',
]);
export type TraceEdgeType = z.infer<typeof TraceEdgeTypeSchema>;

export const TraceNodeSchema = z.object({
  id: z.string().regex(/^n-[a-z_]+-[a-f0-9]{16}$/),
  type: TraceNodeTypeSchema,
  /** Id of the underlying entity (claim id, source id, citation id, finding id...). */
  refId: z.string().min(1).max(100),
  label: z.string().max(300),
  epistemic: EpistemicClassSchema,
  /** Small, display-safe attributes (plain strings). Rendered as text, never as HTML. */
  attributes: z.record(z.string().max(40), z.string().max(2000)),
});
export type TraceNode = z.infer<typeof TraceNodeSchema>;

export const TraceEdgeSchema = z.object({
  id: z.string().regex(/^e-[a-f0-9]{16}$/),
  type: TraceEdgeTypeSchema,
  from: z.string(),
  to: z.string(),
  epistemic: EpistemicClassSchema,
  derivation: z.string().max(300),
  evidenceRefs: z.array(z.string().max(100)).max(20),
  uncertainty: z.string().max(400).optional(),
  verification: z.enum([
    'VERIFIED_CONTAINMENT',
    'POLICY_ASSIGNED',
    'DECLARED',
    'SIGNAL_ONLY',
    'COMPUTED',
    'STRUCTURAL',
  ]),
});
export type TraceEdge = z.infer<typeof TraceEdgeSchema>;

export const TRACE_LIMITS = { maxNodes: 400, maxEdges: 1200 } as const;

export const TraceGraphSchema = z.object({
  version: z.literal(ANALYSIS_VERSIONS.TRACE),
  investigationId: z.string().uuid(),
  nodes: z.array(TraceNodeSchema).max(TRACE_LIMITS.maxNodes),
  edges: z.array(TraceEdgeSchema).max(TRACE_LIMITS.maxEdges),
  coverage: z.object({
    truncated: z.boolean(),
    omittedNodes: z.number().int().nonnegative(),
    omittedEdges: z.number().int().nonnegative(),
    challengesIncluded: z.number().int().nonnegative(),
    lineageAvailable: z.boolean(),
    limitations: z.array(z.string().max(400)).max(10),
  }),
});
export type TraceGraph = z.infer<typeof TraceGraphSchema>;
