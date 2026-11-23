import type { z } from 'zod';
import type {
  AtomicClaim,
  AtomicClaimSchema,
  ClaimRelationship,
  ClaimRelationshipSchema,
} from '../domain/claim';
import type { TimelineEvent, TimelineEventSchema } from '../domain/comparison';
import type { MissingContextGap, MissingContextGapSchema } from '../domain/context-gap';
import type { DocumentRecord } from '../domain/document';
import type { InvestigationInput } from '../domain/investigation';
import type { EvidenceSource, EvidenceSourceSchema } from '../domain/source';
import type {
  CitationRecord,
  CitationRecordSchema,
  DeterministicVerificationRecord,
  DeterministicVerificationRecordSchema,
  EvidenceSpan,
  EvidenceSpanSchema,
} from '../domain/verification';

export type ClaimStateItem = AtomicClaim | z.input<typeof AtomicClaimSchema>;
export type RelationshipStateItem = ClaimRelationship | z.input<typeof ClaimRelationshipSchema>;
export type SourceStateItem = EvidenceSource | z.input<typeof EvidenceSourceSchema>;
export type SpanStateItem = EvidenceSpan | z.input<typeof EvidenceSpanSchema>;
export type GapStateItem = MissingContextGap | z.input<typeof MissingContextGapSchema>;
export type VerificationStateItem =
  DeterministicVerificationRecord | z.input<typeof DeterministicVerificationRecordSchema>;
export type CitationStateItem = CitationRecord | z.input<typeof CitationRecordSchema>;
export type TimelineEventStateItem = TimelineEvent | z.input<typeof TimelineEventSchema>;

export interface InvestigationState {
  inputs?: InvestigationInput[];
  documents?: DocumentRecord[];
  claims?: ClaimStateItem[];
  relationships?: RelationshipStateItem[];
  sources?: SourceStateItem[];
  evidenceSpans?: SpanStateItem[];
  contextGaps?: GapStateItem[];
  verifications?: VerificationStateItem[];
  citations?: CitationStateItem[];
  timelineEvents?: TimelineEventStateItem[];
}

export interface IntegrityViolation {
  code: string;
  field: string;
  message: string;
  entityId?: string;
}

export interface IntegrityValidationResult {
  isValid: boolean;
  violations: IntegrityViolation[];
}

/**
 * Deterministically validates cross-record referential integrity across an investigation dataset.
 * Complements structural Zod schemas by verifying relational invariants that Zod alone cannot guarantee.
 */
export function validateInvestigationReferentialIntegrity(
  state: InvestigationState,
): IntegrityValidationResult {
  const violations: IntegrityViolation[] = [];

  // Index maps
  const seenIds = new Map<string, string>(); // id -> entityType
  const documentIds = new Set<string>();
  const claimIds = new Set<string>();
  const sourceIds = new Set<string>();
  const evidenceSpanIds = new Set<string>();
  const verificationIds = new Map<string, VerificationStateItem>();

  function registerId(id: string, entityType: string) {
    if (seenIds.has(id)) {
      violations.push({
        code: 'DUPLICATE_ENTITY_ID',
        field: 'id',
        message: `Duplicate entity ID detected: ${id} is used by both ${seenIds.get(id)} and ${entityType}.`,
        entityId: id,
      });
    } else {
      seenIds.set(id, entityType);
    }
  }

  // 1. Index and register entities
  for (const doc of state.documents ?? []) {
    registerId(doc.id, 'DocumentRecord');
    documentIds.add(doc.id);
  }

  for (const claim of state.claims ?? []) {
    registerId(claim.id, 'AtomicClaim');
    claimIds.add(claim.id);
  }

  for (const source of state.sources ?? []) {
    registerId(source.id, 'EvidenceSource');
    sourceIds.add(source.id);
  }

  for (const span of state.evidenceSpans ?? []) {
    registerId(span.id, 'EvidenceSpan');
    evidenceSpanIds.add(span.id);
  }

  for (const verif of state.verifications ?? []) {
    registerId(verif.id, 'DeterministicVerificationRecord');
    verificationIds.set(verif.id, verif);
  }

  for (const rel of state.relationships ?? []) {
    registerId(rel.id, 'ClaimRelationship');
  }

  for (const gap of state.contextGaps ?? []) {
    registerId(gap.id, 'MissingContextGap');
  }

  for (const citation of state.citations ?? []) {
    registerId(citation.id, 'CitationRecord');
  }

  for (const event of state.timelineEvents ?? []) {
    registerId(event.id, 'TimelineEvent');
  }

  // 2. Validate Claim -> Document references
  if (state.documents && state.documents.length > 0) {
    for (const claim of state.claims ?? []) {
      const docId = claim.documentId;
      if (docId && !documentIds.has(docId)) {
        violations.push({
          code: 'BROKEN_DOCUMENT_REFERENCE',
          field: 'documentId',
          message: `Claim ${claim.id} references non-existent documentId: ${docId}.`,
          entityId: claim.id,
        });
      }
    }
  }

  // 3. Validate Claim Relationships
  for (const rel of state.relationships ?? []) {
    if (rel.sourceClaimId === rel.targetClaimId) {
      violations.push({
        code: 'SELF_REFERENCING_RELATIONSHIP',
        field: 'targetClaimId',
        message: `ClaimRelationship ${rel.id} cannot connect a claim to itself (${rel.sourceClaimId}).`,
        entityId: rel.id,
      });
    }

    if (!claimIds.has(rel.sourceClaimId)) {
      violations.push({
        code: 'BROKEN_SOURCE_CLAIM_REFERENCE',
        field: 'sourceClaimId',
        message: `ClaimRelationship ${rel.id} references non-existent sourceClaimId: ${rel.sourceClaimId}.`,
        entityId: rel.id,
      });
    }

    if (!claimIds.has(rel.targetClaimId)) {
      violations.push({
        code: 'BROKEN_TARGET_CLAIM_REFERENCE',
        field: 'targetClaimId',
        message: `ClaimRelationship ${rel.id} references non-existent targetClaimId: ${rel.targetClaimId}.`,
        entityId: rel.id,
      });
    }
  }

  // 4. Validate Evidence Spans -> Source references and bounds
  for (const span of state.evidenceSpans ?? []) {
    if (!sourceIds.has(span.sourceId)) {
      violations.push({
        code: 'BROKEN_SOURCE_REFERENCE',
        field: 'sourceId',
        message: `EvidenceSpan ${span.id} references non-existent sourceId: ${span.sourceId}.`,
        entityId: span.id,
      });
    }

    if (span.startOffset >= span.endOffset) {
      violations.push({
        code: 'INVALID_SPAN_OFFSETS',
        field: 'startOffset',
        message: `EvidenceSpan ${span.id} has invalid offsets: startOffset (${span.startOffset}) >= endOffset (${span.endOffset}).`,
        entityId: span.id,
      });
    }
  }

  // 5. Validate Missing Context Gaps
  for (const gap of state.contextGaps ?? []) {
    if (!claimIds.has(gap.claimId)) {
      violations.push({
        code: 'BROKEN_CLAIM_REFERENCE',
        field: 'claimId',
        message: `MissingContextGap ${gap.id} references non-existent claimId: ${gap.claimId}.`,
        entityId: gap.id,
      });
    }

    const spanId = gap.originalEvidenceSpanId ?? gap.omittedEvidenceSpanId;
    if (spanId && !evidenceSpanIds.has(spanId)) {
      violations.push({
        code: 'BROKEN_EVIDENCE_SPAN_REFERENCE',
        field: 'originalEvidenceSpanId',
        message: `MissingContextGap ${gap.id} references non-existent evidenceSpanId: ${spanId}.`,
        entityId: gap.id,
      });
    }
  }

  // 6. Validate Citations and Verification Integrity
  for (const citation of state.citations ?? []) {
    if (!claimIds.has(citation.claimId)) {
      violations.push({
        code: 'BROKEN_CITATION_CLAIM_REFERENCE',
        field: 'claimId',
        message: `Citation ${citation.id} references non-existent claimId: ${citation.claimId}.`,
        entityId: citation.id,
      });
    }

    if (!evidenceSpanIds.has(citation.evidenceSpanId)) {
      violations.push({
        code: 'BROKEN_CITATION_SPAN_REFERENCE',
        field: 'evidenceSpanId',
        message: `Citation ${citation.id} references non-existent evidenceSpanId: ${citation.evidenceSpanId}.`,
        entityId: citation.id,
      });
    }

    if (!sourceIds.has(citation.sourceId)) {
      violations.push({
        code: 'BROKEN_CITATION_SOURCE_REFERENCE',
        field: 'sourceId',
        message: `Citation ${citation.id} references non-existent sourceId: ${citation.sourceId}.`,
        entityId: citation.id,
      });
    }

    // Unverified findings cannot be represented as verified
    if (citation.verificationStatus === 'EXACT_MATCH_VERIFIED') {
      if (!citation.verificationRecordId) {
        violations.push({
          code: 'UNVERIFIED_CITATION_CLAIMING_VERIFIED',
          field: 'verificationRecordId',
          message: `Citation ${citation.id} claims EXACT_MATCH_VERIFIED status but lacks a verificationRecordId.`,
          entityId: citation.id,
        });
      } else {
        const verifRecord = verificationIds.get(citation.verificationRecordId);
        if (!verifRecord) {
          violations.push({
            code: 'MISSING_VERIFICATION_RECORD',
            field: 'verificationRecordId',
            message: `Citation ${citation.id} references non-existent verificationRecordId: ${citation.verificationRecordId}.`,
            entityId: citation.id,
          });
        } else if (verifRecord.status !== 'EXACT_MATCH_VERIFIED') {
          violations.push({
            code: 'STATUS_MISMATCH_WITH_VERIFIER',
            field: 'verificationStatus',
            message: `Citation ${citation.id} claims EXACT_MATCH_VERIFIED but verification record ${verifRecord.id} has status ${verifRecord.status}.`,
            entityId: citation.id,
          });
        }
      }
    }
  }

  // 7. Validate Source Lineage & Independence Invariants
  for (const source of state.sources ?? []) {
    if (source.lineage) {
      if (
        (source.lineage.corroborationStatus === 'INDEPENDENT_PRIMARY' ||
          source.lineage.corroborationStatus === 'INDEPENDENT_CORROBORATION') &&
        (source.lineage.isCircularReporting || source.lineage.citingOriginalUrl)
      ) {
        violations.push({
          code: 'INVALID_INDEPENDENCE_ASSERTION',
          field: 'corroborationStatus',
          message: `Source ${source.id} claims independent corroboration despite circular reporting or citing an original source URL.`,
          entityId: source.id,
        });
      }
    }
  }

  // 8. Validate Timeline Event References
  for (const event of state.timelineEvents ?? []) {
    for (const cId of event.relatedClaimIds ?? []) {
      if (!claimIds.has(cId)) {
        violations.push({
          code: 'BROKEN_TIMELINE_CLAIM_REFERENCE',
          field: 'relatedClaimIds',
          message: `TimelineEvent ${event.id} references non-existent claimId: ${cId}.`,
          entityId: event.id,
        });
      }
    }

    for (const sId of event.evidenceSpanIds ?? []) {
      if (!evidenceSpanIds.has(sId)) {
        violations.push({
          code: 'BROKEN_TIMELINE_SPAN_REFERENCE',
          field: 'evidenceSpanIds',
          message: `TimelineEvent ${event.id} references non-existent evidenceSpanId: ${sId}.`,
          entityId: event.id,
        });
      }
    }
  }

  return {
    isValid: violations.length === 0,
    violations,
  };
}
