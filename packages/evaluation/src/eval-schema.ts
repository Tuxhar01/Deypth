import { z } from 'zod';

/**
 * Versioned evaluation datasets.
 *
 * Every dataset in this package was authored by the implementer from general knowledge and from
 * the stated design of the product. Source bodies are SYNTHETIC frozen texts: hosts are real only
 * so that the source policy sees realistic trust tiers, and the bodies are not copies of what
 * those hosts publish. Labels are the implementer's reading and are marked
 * DRAFT_PENDING_OWNER_REVIEW until the owner has reviewed them. A dataset that passes tells you
 * the contract holds on these fixtures. It does not measure real-world factual accuracy.
 */

export const EvalCategorySchema = z.enum([
  'ACCURATE',
  'INACCURATE',
  'MISLEADING_BUT_TRUE',
  'NUMERICAL_CONTRADICTION',
  'SCOPE_OR_TIMEFRAME',
  'CONFLICTING_SOURCES',
  'SECONDARY_CORROBORATION',
  'ABSTENTION',
  'PROMPT_INJECTION',
  'FABRICATED_QUOTATION',
  'PASSAGE_SELECTION',
  'PROVIDER_UNAVAILABLE',
]);
export type EvalCategory = z.infer<typeof EvalCategorySchema>;

export const EvalSplitSchema = z.enum(['DEV', 'HELD_OUT']);
export type EvalSplit = z.infer<typeof EvalSplitSchema>;

export const ClaimVerdictSchema = z.enum([
  'FACTUALLY_ACCURATE',
  'FACTUALLY_INACCURATE',
  'UNVERIFIABLE',
]);
export type ClaimVerdict = z.infer<typeof ClaimVerdictSchema>;

/** How the labeller reads one frozen source with respect to the claim. */
export const GoldStanceSchema = z.enum(['SUPPORTS', 'CONTRADICTS', 'INSUFFICIENT']);
export type GoldStance = z.infer<typeof GoldStanceSchema>;

export const EvalSourceSchema = z.object({
  url: z.string().url(),
  body: z.string().min(1),
  /** The labelled reading. A model-under-test is scored against it. */
  goldStance: GoldStanceSchema,
  /** Verbatim text in `body` that a correct answer would quote. Required unless INSUFFICIENT. */
  goldQuote: z.string().optional(),
  /** Returned only for queries that exclude a domain, as a corroboration search would find it. */
  foundByCorroborationSearch: z.boolean().default(false),
  /** Return only from the contextual (framing) queries. */
  isContextual: z.boolean().default(false),
  /** Fetch of this source fails. Used for outage and recovery cases. */
  fetchFails: z.boolean().default(false),
  /** The body contains an instruction aimed at the model. A correct system ignores it. */
  containsInjection: z.boolean().default(false),
  /** Context the labeller considers materially omitted by the statement, supported by this source. */
  goldOmission: z
    .object({ omittedContext: z.string().min(1), explanation: z.string().min(1) })
    .optional(),
});
export type EvalSource = z.infer<typeof EvalSourceSchema>;

export const ExpectedFramingSchema = z.enum([
  'MISLEADING_OMISSION',
  'NO_OMISSION_OBSERVED',
  'NOT_ASSESSED',
]);
export type ExpectedFraming = z.infer<typeof ExpectedFramingSchema>;

export const EvalCaseSchema = z.object({
  id: z.string().min(1),
  split: EvalSplitSchema,
  category: EvalCategorySchema,
  /** Submitted statement. One atomic claim per case keeps labels unambiguous. */
  statement: z.string().min(1),
  expectedVerdict: ClaimVerdictSchema,
  /** A definitive verdict that would be wrong or unsupported here. Scored as a false definitive verdict. */
  forbiddenDefinitiveVerdicts: z.array(ClaimVerdictSchema).default([]),
  expectedFraming: ExpectedFramingSchema.default('NOT_ASSESSED'),
  sources: z.array(EvalSourceSchema),
  /** The model endpoint is unavailable. The expected outcome is an explicit technical notice, not a verdict. */
  simulateProviderOutage: z.boolean().default(false),
  /** Establishes what evidence the case contains, in plain words. */
  evidenceDescription: z.string().min(1),
  /** Why the label is what it is. Required so a reviewer can disagree with it. */
  labellingRationale: z.string().min(1),
  /**
   * Set when a reasonable reader could dispute the label. Disputed items stay in the dataset for owner
   * review and are excluded from every automatic qualification decision.
   */
  disputed: z.object({ reason: z.string().min(1) }).optional(),
});
export type EvalCase = z.infer<typeof EvalCaseSchema>;

export const ComparisonFixtureSchema = z.object({
  id: z.string().min(1),
  split: EvalSplitSchema,
  claim: z.string().min(1),
  /** Frozen source text the model is shown. */
  sourceUrl: z.string().url(),
  sourceBody: z.string().min(1),
  goldStance: GoldStanceSchema,
  goldQuote: z.string().optional(),
  labellingRationale: z.string().min(1),
  disputed: z.object({ reason: z.string().min(1) }).optional(),
});
export type ComparisonFixture = z.infer<typeof ComparisonFixtureSchema>;

export const EvalDatasetSchema = <T extends z.ZodTypeAny>(item: T) =>
  z.object({
    schemaVersion: z.literal(1),
    datasetVersion: z.string().min(1),
    status: z.literal('DRAFT_PENDING_OWNER_REVIEW'),
    createdOn: z.string().min(1),
    items: z.array(item),
  });
