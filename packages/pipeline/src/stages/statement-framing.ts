import { createHash } from 'node:crypto';
import type {
  ProposedFramingCategory,
  StatementContextualSpanRef,
  StatementFramingAssessment,
  StatementFramingClassification,
  StatementFramingInput,
  StatementFramingOutput,
} from '@ghostwriter/core';
import {
  StatementFramingAssessmentSchema,
  StatementFramingClassificationSchema,
} from '@ghostwriter/core';
import type { ILLMProvider } from '@ghostwriter/providers';
import { findAllExactOccurrences } from '@ghostwriter/verification';

interface FramingLLMCitation {
  sourceId: string;
  exactQuote: string;
}

interface FramingLLMResponse {
  proposedFraming: string;
  materialImplication: string;
  hasMaterialOmission: boolean;
  missingContext?: string | null;
  explanation: string;
  citations?: FramingLLMCitation[];
  uncertaintyNotes?: string | null;
}

export function computeSha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export class StatementFramingStage {
  constructor(
    private llmProvider: ILLMProvider,
    public snapshotsBySourceId: Map<string, string>,
  ) {}

  async executeStage(input: StatementFramingInput): Promise<StatementFramingOutput> {
    const assessmentId = crypto.randomUUID();

    // 1. Guard against empty statement or zero evidence sources
    if (!input.statement || input.statement.trim().length === 0) {
      const assessment: StatementFramingAssessment = {
        id: assessmentId,
        statement: input.statement || '',
        documentId: input.documentId,
        proposedFraming: 'UNDETERMINED',
        materialImplication: 'Statement content is empty.',
        evidenceOutcome: 'INSUFFICIENT_EVIDENCE',
        supportingSourceIds: [],
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'UNDETERMINED',
        explanation: 'Cannot evaluate statement framing for empty statement.',
        isVerified: false,
      };
      return { assessment };
    }

    if (input.sources.length === 0) {
      const assessment: StatementFramingAssessment = {
        id: assessmentId,
        statement: input.statement,
        documentId: input.documentId,
        proposedFraming: 'UNDETERMINED',
        materialImplication: 'Insufficient evidence to verify underlying subclaims.',
        evidenceOutcome: 'INSUFFICIENT_EVIDENCE',
        supportingSourceIds: [],
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'UNDETERMINED',
        explanation:
          'Statement framing cannot be evaluated because no evidence sources were discovered.',
        isVerified: false,
      };
      return { assessment };
    }

    // 2. Check if all underlying factual claims are completely unverified
    const allUnverifiable =
      input.claims.length > 0 &&
      input.verifications.length > 0 &&
      input.verifications.every((v) => !v.status.includes('VERIFIED'));

    if (allUnverifiable) {
      const assessment: StatementFramingAssessment = {
        id: assessmentId,
        statement: input.statement,
        documentId: input.documentId,
        proposedFraming: 'UNDETERMINED',
        materialImplication: 'Insufficient evidence to verify underlying factual claims.',
        evidenceOutcome: 'INSUFFICIENT_EVIDENCE',
        supportingSourceIds: [],
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'UNDETERMINED',
        explanation:
          'Statement framing cannot be evaluated because underlying factual subclaims lack verifiable evidence.',
        isVerified: false,
      };
      return { assessment };
    }

    // 3. Check if any atomic claim is directly contradicted / refuted
    // If an atomic claim is false, factual inaccuracy takes precedence
    const hasContradictedClaim = input.comparisons.some(
      (c) => c.semanticStance === 'CONTRADICTS' || c.comparisonStatus === 'REJECTED',
    );

    if (hasContradictedClaim) {
      const assessment: StatementFramingAssessment = {
        id: assessmentId,
        statement: input.statement,
        documentId: input.documentId,
        proposedFraming: 'UNDETERMINED',
        materialImplication: 'One or more atomic subclaims were refuted by evidence.',
        evidenceOutcome: 'CRYPTOGRAPHICALLY_VERIFIED',
        supportingSourceIds: [],
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'UNDETERMINED',
        explanation:
          'Statement framing analysis deferred because one or more atomic factual claims are refuted by evidence; factual inaccuracy takes precedence.',
        isVerified: false,
      };
      return { assessment };
    }

    // 4. Multi-Source Evidence Synthesis: build context for LLM
    const claimsSummary = input.claims
      .map((c, i) => {
        const comps = input.comparisons.filter((comp) => comp.claimId === c.id);
        const stances = comps.map((comp) => comp.semanticStance).join(', ');
        return `[Claim ${i + 1}] (ID: ${c.id}): "${c.claimText}" (Stance: ${stances || 'UNVERIFIED'})`;
      })
      .join('\n');

    const sourcesSummary = input.sources
      .map((s, i) => {
        const text = this.snapshotsBySourceId.get(s.id) ?? '';
        const excerpt =
          text.length > 5000 ? text.slice(0, 5000) + '\n[... content truncated ...]' : text;
        return `[Source ${i + 1}] ID: ${s.id}\nURL: ${s.url}\nTitle: ${s.title}\nContextual: ${s.isContextual ? 'YES' : 'NO'}\nContent:\n${excerpt}`;
      })
      .join('\n\n---\n\n');

    const prompt = `You are a rigorous epistemological framing analyst.
Evaluate whether the following original statement conveys a materially misleading implication, omission, or framing distortion, despite whether its individual atomic claims are literally accurate.

ORIGINAL STATEMENT:
"${input.statement}"

EXTRACTED ATOMIC CLAIMS:
${claimsSummary}

AVAILABLE EVIDENCE SOURCES:
${sourcesSummary}

INSTRUCTIONS:
1. Determine if the original statement is ACCURATELY_FRAMED or if it suffers from a material defect:
   - MISLEADING_OMISSION: omits crucial qualifiers, baselines, or total denominators (e.g. asserting regulatory compliance or a raw count while omitting that capacity was grossly insufficient for total passengers).
   - DISTORTED_DENOMINATOR: presents a numerator without its denominator, creating a false impression of scale.
   - DECONTEXTUALIZED: accurate in an isolated context but misleading when presented without surrounding operational or historical realities.
   - EXAGGERATED_MAGNITUDE: implies a dramatic outcome when absolute figures show negligible impact.
   - ACCURATELY_FRAMED: complete, balanced, and fair framing.
2. If there is a misleading omission or distortion, you MUST provide exact verbatim quotes from the available sources that substantiate the missing context (e.g. the total denominator, the actual capacity, or the omitted qualifiers). Quotes must be verbatim from the provided sources.
3. If the statement is accurately framed, set proposedFraming to "ACCURATELY_FRAMED" and hasMaterialOmission to false.
4. If the evidence is contradictory or insufficient to draw a firm conclusion, set proposedFraming to "UNDETERMINED".`;

    const schemaDescription = `{
  "proposedFraming": "ACCURATELY_FRAMED | MISLEADING_OMISSION | DECONTEXTUALIZED | EXAGGERATED_MAGNITUDE | DISTORTED_DENOMINATOR | UNDETERMINED",
  "materialImplication": "string (the overarching implication conveyed by the statement)",
  "hasMaterialOmission": boolean,
  "missingContext": "string or null (the vital context, denominator, or baseline omitted)",
  "explanation": "string (clear reasoning grounded in the evidence)",
  "citations": [
    {
      "sourceId": "string (UUID matching one of the provided Source IDs)",
      "exactQuote": "string (verbatim quote from that source's content)"
    }
  ],
  "uncertaintyNotes": "string or null (any residual limitations or conflicting evidence)"
}`;

    let llmRes: FramingLLMResponse;
    try {
      llmRes = await this.llmProvider.generateStructured<FramingLLMResponse>(
        prompt,
        schemaDescription,
        { temperature: 0 },
      );
    } catch (err: unknown) {
      // Fail closed on LLM provider errors (e.g., 429 quota, 503, timeout)
      const assessment: StatementFramingAssessment = {
        id: assessmentId,
        statement: input.statement,
        documentId: input.documentId,
        proposedFraming: 'UNDETERMINED',
        materialImplication: 'Evaluation incomplete due to provider failure.',
        evidenceOutcome: 'UNVERIFIED',
        supportingSourceIds: [],
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'UNDETERMINED',
        explanation: `Statement framing synthesis failed due to provider error: ${(err as Error).message}`,
        uncertaintyNotes: 'LLM provider failure during framing synthesis.',
        isVerified: false,
      };
      return { assessment };
    }

    // 5. Deterministic Safety Boundary Verification
    let parsedProposedCategory: ProposedFramingCategory = 'UNDETERMINED';
    if (
      llmRes.proposedFraming === 'MISLEADING_OMISSION' ||
      llmRes.proposedFraming === 'DISTORTED_DENOMINATOR' ||
      llmRes.proposedFraming === 'DECONTEXTUALIZED' ||
      llmRes.proposedFraming === 'EXAGGERATED_MAGNITUDE'
    ) {
      parsedProposedCategory = 'MISLEADING_OMISSION';
    } else if (llmRes.proposedFraming === 'ACCURATELY_FRAMED') {
      parsedProposedCategory = 'ACCURATELY_FRAMED';
    }

    const proposedClassificationParsed = StatementFramingClassificationSchema.safeParse(
      llmRes.proposedFraming,
    );
    const targetClassification: StatementFramingClassification =
      proposedClassificationParsed.success ? proposedClassificationParsed.data : 'UNDETERMINED';

    const citations = llmRes.citations ?? [];

    // Case A: Statement is accurately framed
    if (!llmRes.hasMaterialOmission || targetClassification === 'ACCURATELY_FRAMED') {
      const supportingSourceIds = input.sources.filter((s) => !s.isContextual).map((s) => s.id);
      const assessment: StatementFramingAssessment = {
        id: assessmentId,
        statement: input.statement,
        documentId: input.documentId,
        proposedFraming: 'ACCURATELY_FRAMED',
        materialImplication:
          llmRes.materialImplication || 'Statement is accurately contextualized.',
        missingContext: undefined,
        evidenceOutcome: 'CRYPTOGRAPHICALLY_VERIFIED',
        supportingSourceIds,
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'ACCURATELY_FRAMED',
        explanation:
          llmRes.explanation ||
          'Evidence confirms the statement is accurately and completely framed.',
        uncertaintyNotes: llmRes.uncertaintyNotes ?? undefined,
        isVerified: true,
      };
      return { assessment };
    }

    // Case B: Material omission / framing distortion claimed
    // Deterministic validation: must have at least one citation
    if (citations.length === 0) {
      const assessment: StatementFramingAssessment = {
        id: assessmentId,
        statement: input.statement,
        documentId: input.documentId,
        proposedFraming: parsedProposedCategory,
        materialImplication:
          llmRes.materialImplication || 'Material omission asserted without citations.',
        missingContext: llmRes.missingContext ?? undefined,
        evidenceOutcome: 'QUOTE_NOT_IN_SNAPSHOT',
        supportingSourceIds: [],
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'UNDETERMINED',
        explanation:
          'Framing assessment claimed a material omission but provided zero citations to substantiate it.',
        uncertaintyNotes: 'Missing source citations for alleged omission.',
        isVerified: false,
      };
      return { assessment };
    }

    const verifiedSpans: StatementContextualSpanRef[] = [];

    // Rigorously verify each citation against immutable source snapshot
    for (const cit of citations) {
      const source = input.sources.find((s) => s.id === cit.sourceId);
      if (!source) {
        const assessment: StatementFramingAssessment = {
          id: assessmentId,
          statement: input.statement,
          documentId: input.documentId,
          proposedFraming: parsedProposedCategory,
          materialImplication: llmRes.materialImplication,
          missingContext: llmRes.missingContext ?? undefined,
          evidenceOutcome: 'QUOTE_NOT_IN_SNAPSHOT',
          supportingSourceIds: [],
          contextualSourceIds: [],
          verifiedSpans: [],
          framingClassification: 'UNDETERMINED',
          explanation: `Framing citation referenced non-existent source ID: ${cit.sourceId}.`,
          isVerified: false,
        };
        return { assessment };
      }

      const snapshotText = this.snapshotsBySourceId.get(source.id);
      if (!snapshotText) {
        const assessment: StatementFramingAssessment = {
          id: assessmentId,
          statement: input.statement,
          documentId: input.documentId,
          proposedFraming: parsedProposedCategory,
          materialImplication: llmRes.materialImplication,
          missingContext: llmRes.missingContext ?? undefined,
          evidenceOutcome: 'SOURCE_UNREACHABLE',
          supportingSourceIds: [],
          contextualSourceIds: [],
          verifiedSpans: [],
          framingClassification: 'UNDETERMINED',
          explanation: `Snapshot text missing or unreachable for source ID: ${source.id}.`,
          isVerified: false,
        };
        return { assessment };
      }

      // Check cryptographic hash of snapshot
      const actualHash = computeSha256(snapshotText);
      if (actualHash.toLowerCase() !== source.snapshotHashSha256.toLowerCase()) {
        const assessment: StatementFramingAssessment = {
          id: assessmentId,
          statement: input.statement,
          documentId: input.documentId,
          proposedFraming: parsedProposedCategory,
          materialImplication: llmRes.materialImplication,
          missingContext: llmRes.missingContext ?? undefined,
          evidenceOutcome: 'SPAN_HASH_MISMATCH',
          supportingSourceIds: [],
          contextualSourceIds: [],
          verifiedSpans: [],
          framingClassification: 'UNDETERMINED',
          explanation: `Snapshot hash mismatch for source ID: ${source.id}. Expected ${source.snapshotHashSha256}, got ${actualHash}.`,
          isVerified: false,
        };
        return { assessment };
      }

      // Check exact verbatim quote presence in snapshot
      const trimmedQuote = cit.exactQuote.trim();
      const matches = findAllExactOccurrences(snapshotText, trimmedQuote);
      if (matches.length === 0) {
        const assessment: StatementFramingAssessment = {
          id: assessmentId,
          statement: input.statement,
          documentId: input.documentId,
          proposedFraming: parsedProposedCategory,
          materialImplication: llmRes.materialImplication,
          missingContext: llmRes.missingContext ?? undefined,
          evidenceOutcome: 'QUOTE_NOT_IN_SNAPSHOT',
          supportingSourceIds: [],
          contextualSourceIds: [],
          verifiedSpans: [],
          framingClassification: 'UNDETERMINED',
          explanation: `Cited quote "${trimmedQuote.slice(0, 60)}..." not found verbatim in source snapshot.`,
          isVerified: false,
        };
        return { assessment };
      }

      const match = matches[0]!;
      // Verify offset integrity
      if (snapshotText.slice(match.startOffset, match.endOffset) !== match.extractedSlice) {
        const assessment: StatementFramingAssessment = {
          id: assessmentId,
          statement: input.statement,
          documentId: input.documentId,
          proposedFraming: parsedProposedCategory,
          materialImplication: llmRes.materialImplication,
          missingContext: llmRes.missingContext ?? undefined,
          evidenceOutcome: 'OFFSET_MISMATCH',
          supportingSourceIds: [],
          contextualSourceIds: [],
          verifiedSpans: [],
          framingClassification: 'UNDETERMINED',
          explanation: `Computed offset bounds [${match.startOffset}, ${match.endOffset}] do not match exact quote.`,
          isVerified: false,
        };
        return { assessment };
      }

      verifiedSpans.push({
        sourceId: source.id,
        sourceUrl: source.url,
        spanId: crypto.randomUUID(),
        exactText: match.extractedSlice,
        startOffset: match.startOffset,
        endOffset: match.endOffset,
        isVerified: true,
        verificationAuditLog: `Cryptographically verified against snapshot SHA-256 ${actualHash.slice(0, 16)}... at offsets [${match.startOffset}, ${match.endOffset}].`,
      });
    }

    // All citations cryptographically verified!
    const contextualSourceIds = Array.from(new Set(verifiedSpans.map((s) => s.sourceId)));
    const supportingSourceIds = input.sources
      .filter((s) => !contextualSourceIds.includes(s.id))
      .map((s) => s.id);

    const assessment: StatementFramingAssessment = {
      id: assessmentId,
      statement: input.statement,
      documentId: input.documentId,
      proposedFraming: parsedProposedCategory,
      materialImplication:
        llmRes.materialImplication ||
        'Original statement creates a materially misleading impression through omitted context.',
      missingContext: llmRes.missingContext ?? undefined,
      evidenceOutcome: 'CRYPTOGRAPHICALLY_VERIFIED',
      supportingSourceIds,
      contextualSourceIds,
      verifiedSpans,
      framingClassification: targetClassification,
      explanation: llmRes.explanation,
      uncertaintyNotes: llmRes.uncertaintyNotes ?? undefined,
      isVerified: true,
    };

    // Schema validation assertion
    StatementFramingAssessmentSchema.parse(assessment);

    return { assessment };
  }
}
