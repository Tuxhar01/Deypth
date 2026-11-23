import { z } from 'zod';
import { ContentOriginSchema } from './provenance';

/**
 * Verified textual span within an immutable evidence source.
 * Offsets are strictly indexed by UTF-16 code units (native ECMAScript string indexing).
 */
export const EvidenceSpanSchema = z.object({
  id: z.string().uuid(),
  sourceId: z.string().uuid(),
  exactText: z.string().min(1),
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().positive(),
  spanHashSha256: z.string().regex(/^[a-f0-9]{64}$/i),
  origin: ContentOriginSchema.default('EXTERNAL_UNTRUSTED').optional(),
});

export type EvidenceSpan = z.infer<typeof EvidenceSpanSchema>;

/**
 * Deterministic verification outcomes distinguishing exact byte-for-byte quotation matches
 * from normalized matches and explicit failure modes.
 */
export const VerificationStatusSchema = z.enum([
  'EXACT_MATCH_VERIFIED',
  'NORMALIZED_MATCH_VERIFIED',
  'OFFSET_MISMATCH',
  'HASH_MISMATCH',
  'SOURCE_UNREACHABLE',
  'SOURCE_SNAPSHOT_MISMATCH',
  'AMBIGUOUS_MATCH',
  'PARTIAL_WORD_MATCH',
  'UNVERIFIED',
]);

export type VerificationStatus = z.infer<typeof VerificationStatusSchema>;

/**
 * Match type classification ensuring normalized matches are never presented as exact quotations.
 */
export const SpanMatchTypeSchema = z.enum(['EXACT', 'NORMALIZED', 'NONE']);
export type SpanMatchType = z.infer<typeof SpanMatchTypeSchema>;

/**
 * Immutable audit record emitted by the deterministic verification engine.
 * Strict invariant: Successful verification records must bind sourceId, snapshotHashSha256,
 * and spanId, with status and matchType remaining mutually consistent.
 */
export const DeterministicVerificationRecordSchema = z
  .object({
    id: z.string().uuid(),
    spanId: z.string().uuid(),
    sourceId: z.string().uuid().optional(),
    snapshotHashSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/i)
      .optional(),
    status: VerificationStatusSchema,
    matchType: SpanMatchTypeSchema.default('NONE').optional(),
    calculatedHashSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/i)
      .optional(),
    expectedHashSha256: z.string().regex(/^[a-f0-9]{64}$/i),
    verifiedAt: z.string().datetime(),
    auditLog: z.string().min(1),
    origin: ContentOriginSchema.default('DETERMINISTICALLY_VERIFIED').optional(),
  })
  .refine(
    (rec) => {
      const isSuccess =
        rec.status === 'EXACT_MATCH_VERIFIED' || rec.status === 'NORMALIZED_MATCH_VERIFIED';
      if (isSuccess) {
        return !!rec.sourceId && !!rec.snapshotHashSha256;
      }
      return true;
    },
    {
      message:
        'Successful verification records (EXACT_MATCH_VERIFIED or NORMALIZED_MATCH_VERIFIED) must include sourceId and snapshotHashSha256 bindings.',
    },
  )
  .refine(
    (rec) => {
      if (rec.status === 'EXACT_MATCH_VERIFIED' && rec.matchType !== 'EXACT') {
        return false;
      }
      if (rec.status === 'NORMALIZED_MATCH_VERIFIED' && rec.matchType !== 'NORMALIZED') {
        return false;
      }
      return true;
    },
    {
      message: 'Verification record status and matchType must be mutually consistent.',
    },
  );

export type DeterministicVerificationRecord = z.infer<typeof DeterministicVerificationRecordSchema>;

/**
 * Citation linking a claim to verified evidence.
 * Strict rule: A citation cannot claim verified status without an associated
 * deterministic verification record proving exact substring and hash match.
 */
export const CitationRecordSchema = z.object({
  id: z.string().uuid(),
  claimId: z.string().uuid(),
  evidenceSpanId: z.string().uuid(),
  sourceId: z.string().uuid(),
  verificationStatus: VerificationStatusSchema,
  verificationRecordId: z.string().uuid().optional(),
  origin: ContentOriginSchema.default('MODEL_GENERATED').optional(),
});

export type CitationRecord = z.infer<typeof CitationRecordSchema>;
