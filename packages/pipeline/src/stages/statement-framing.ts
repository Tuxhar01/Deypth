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
  surroundingContext?: string | null;
}

interface FramingLLMResponse {
  proposedFraming: string;
  materialImplication: string;
  hasMaterialOmission: boolean;
  missingContext?: string | null;
  quoteSupportsMissingContext?: boolean;
  isMaterialToStatement?: boolean;
  semanticReasoning?: string | null;
  contextualConflictDetected?: boolean;
  explanation: string;
  citations?: FramingLLMCitation[];
  uncertaintyNotes?: string | null;
}

export function computeSha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Deterministically extracts relevance-scored excerpt windows from a snapshot text
 * up to a bounded total character budget (default: 20,000 characters).
 * Preserves the opening lead paragraph and extracts keyword/quantity-dense segments.
 */
export function extractContextualExcerpts(
  snapshotText: string,
  statement: string,
  claimTexts: string[] = [],
  maxBudget = 20000,
): string {
  if (snapshotText.length <= maxBudget) {
    return snapshotText;
  }

  // 1. Extract query keywords and numbers
  const tokenSet = new Set<string>();
  const combinedQuery = `${statement} ${claimTexts.join(' ')}`.toLowerCase();
  const words = combinedQuery.match(/\b[a-z0-9_%.-]+\b/g) ?? [];
  const stopWords = new Set([
    'the',
    'and',
    'for',
    'that',
    'with',
    'this',
    'from',
    'have',
    'were',
    'which',
    'been',
    'they',
    'their',
    'there',
    'what',
    'when',
    'where',
    'who',
    'will',
    'more',
    'about',
    'into',
    'some',
    'than',
    'them',
    'then',
    'these',
    'could',
    'other',
  ]);

  for (const w of words) {
    if (w.length >= 3 && !stopWords.has(w)) {
      tokenSet.add(w);
    }
    if (/\d/.test(w)) {
      tokenSet.add(w);
    }
  }

  // Framing-relevant contextual terms
  const framingKeywords = [
    'total',
    'capacity',
    'baseline',
    'denominator',
    'passengers',
    'regulation',
    'regulations',
    'standard',
    'average',
    'actual',
    'percent',
    'percentage',
    'survived',
    'died',
    'lost',
    'casualty',
    'casualties',
    'population',
    'rate',
    'ratio',
    'maximum',
    'minimum',
    'shortage',
    'deficit',
    'omitted',
  ];
  for (const kw of framingKeywords) {
    tokenSet.add(kw);
  }

  const tokens = Array.from(tokenSet);

  // 2. Reserve opening lead chunk (first 2,000 characters)
  const leadLength = Math.min(2000, snapshotText.length);
  const leadChunk = snapshotText.slice(0, leadLength);

  // 3. Split the remainder into paragraph blocks
  const remainingText = snapshotText.slice(leadLength);
  const paragraphs = remainingText.split(/\n\s*\n|\n/);

  interface ScoredChunk {
    startOffset: number;
    endOffset: number;
    text: string;
    score: number;
  }

  const scoredChunks: ScoredChunk[] = [];
  let currentOffset = leadLength;

  for (const para of paragraphs) {
    const trimmed = para.trim();
    const paraLen = para.length;
    if (trimmed.length > 20) {
      let score = 0;
      const lower = trimmed.toLowerCase();
      for (const tok of tokens) {
        if (lower.includes(tok)) {
          score += /\d/.test(tok) ? 3 : 1;
        }
      }
      scoredChunks.push({
        startOffset: currentOffset,
        endOffset: currentOffset + paraLen,
        text: para,
        score,
      });
    }
    currentOffset += paraLen + 1;
  }

  scoredChunks.sort((a, b) => b.score - a.score);

  const selectedChunks: ScoredChunk[] = [];
  let usedChars = leadLength;
  const remainingBudget = maxBudget - leadLength - 500;

  for (const chunk of scoredChunks) {
    if (chunk.score <= 0) break;
    if (usedChars + chunk.text.length > remainingBudget) continue;
    selectedChunks.push(chunk);
    usedChars += chunk.text.length;
    if (usedChars >= remainingBudget) break;
  }

  // Restore chronological document order
  selectedChunks.sort((a, b) => a.startOffset - b.startOffset);

  const excerpts: string[] = [leadChunk];
  for (const chunk of selectedChunks) {
    excerpts.push(
      `\n[... Excerpt from offset ${chunk.startOffset} to ${chunk.endOffset} ...]\n${chunk.text}`,
    );
  }

  return excerpts.join('\n');
}

/**
 * Disambiguates multiple exact quote matches by scoring surrounding context
 * and preferring body text over header/navigation boilerplate.
 */
export function selectBestOccurrence(
  snapshotText: string,
  matches: Array<{ startOffset: number; endOffset: number; extractedSlice: string }>,
  surroundingHint?: string | null,
): { startOffset: number; endOffset: number; extractedSlice: string } {
  if (matches.length <= 1) {
    return matches[0]!;
  }

  // If surroundingHint is provided, score matches by overlap with surrounding text
  if (surroundingHint && surroundingHint.trim().length > 0) {
    const hintLower = surroundingHint.toLowerCase().trim();
    let bestMatch = matches[0]!;
    let bestScore = -1;

    for (const m of matches) {
      const windowStart = Math.max(0, m.startOffset - 150);
      const windowEnd = Math.min(snapshotText.length, m.endOffset + 150);
      const surroundingInSnapshot = snapshotText.slice(windowStart, windowEnd).toLowerCase();

      const hintWords = hintLower.match(/\b\w+\b/g) ?? [];
      let matchCount = 0;
      for (const hw of hintWords) {
        if (surroundingInSnapshot.includes(hw)) {
          matchCount++;
        }
      }

      if (matchCount > bestScore) {
        bestScore = matchCount;
        bestMatch = m;
      }
    }

    if (bestScore > 0) {
      return bestMatch;
    }
  }

  // Heuristic: Avoid navigation bars, headers, or breadcrumbs
  for (const m of matches) {
    const contextSnippet = snapshotText
      .slice(Math.max(0, m.startOffset - 60), Math.min(snapshotText.length, m.endOffset + 60))
      .toLowerCase();

    const isNav =
      contextSnippet.includes('<nav') ||
      contextSnippet.includes('home >') ||
      contextSnippet.includes('breadcrumb') ||
      contextSnippet.includes('menu |') ||
      contextSnippet.includes('share on');

    if (!isNav && m.startOffset > 200) {
      return m;
    }
  }

  return matches[0]!;
}

export class StatementFramingStage {
  constructor(
    private llmProvider: ILLMProvider,
    public snapshotsBySourceId: Map<string, string>,
  ) {}

  async executeStage(input: StatementFramingInput): Promise<StatementFramingOutput> {
    const assessmentId = crypto.randomUUID();

    // Derive supporting sources from verified/supporting comparisons
    const supportingSourceIds = Array.from(
      new Set(
        input.comparisons
          .filter((c) => c.semanticStance === 'SUPPORTS' || c.comparisonStatus === 'VERIFIED')
          .map((c) => c.sourceId),
      ),
    );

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
        semanticSupportVerified: false,
        contextualCoverageStatus: 'NONE',
        contextualConflictDetected: false,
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
        semanticSupportVerified: false,
        contextualCoverageStatus: 'NONE',
        contextualConflictDetected: false,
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
        semanticSupportVerified: false,
        contextualCoverageStatus: 'NONE',
        contextualConflictDetected: false,
      };
      return { assessment };
    }

    // 3. Check if any atomic claim is confirmed factually inaccurate
    // If an atomic claim is false, factual inaccuracy takes precedence over framing analysis
    const factuallyInaccurateClaims = input.claims.filter(
      (c) => c.factualStatus === 'FACTUALLY_INACCURATE',
    );

    if (factuallyInaccurateClaims.length > 0) {
      const inaccurateTexts = factuallyInaccurateClaims.map((c) => `"${c.claimText}"`).join(', ');
      const assessment: StatementFramingAssessment = {
        id: assessmentId,
        statement: input.statement,
        documentId: input.documentId,
        proposedFraming: 'UNDETERMINED',
        materialImplication: `Atomic subclaim(s) were refuted by evidence (${inaccurateTexts}).`,
        evidenceOutcome: 'PREMISE_INACCURATE',
        supportingSourceIds,
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'UNDETERMINED',
        explanation: `Statement framing analysis deferred because one or more atomic factual claims are refuted by evidence (${inaccurateTexts}); factual inaccuracy takes precedence.`,
        isVerified: false,
        semanticSupportVerified: false,
        contextualCoverageStatus: 'NONE',
        contextualConflictDetected: false,
      };
      return { assessment };
    }

    // 4. Multi-Source Evidence Synthesis: build context for LLM with relevance-based windowing
    const claimTexts = input.claims.map((c) => c.claimText);
    const claimsSummary = input.claims
      .map((c, i) => {
        const comps = input.comparisons.filter((comp) => comp.claimId === c.id);
        const verifiedStances = comps
          .filter((comp) => comp.comparisonStatus === 'VERIFIED')
          .map((comp) => comp.semanticStance)
          .join(', ');
        return `[Claim ${i + 1}] (ID: ${c.id}): "${c.claimText}" [Factual Status: ${c.factualStatus ?? 'UNVERIFIABLE'}; Verified Stance: ${verifiedStances || 'NONE'}]`;
      })
      .join('\n');

    const sourcesSummary = input.sources
      .map((s, i) => {
        const text = this.snapshotsBySourceId.get(s.id) ?? '';
        const excerpt = extractContextualExcerpts(text, input.statement, claimTexts, 20000);
        return `[Source ${i + 1}] ID: ${s.id}\nURL: ${s.url}\nTitle: ${s.title}\nTrust Tier: ${s.trustTier ?? 'UNKNOWN_UNVERIFIED'}\nContextual: ${s.isContextual ? 'YES' : 'NO'}\nContent:\n${excerpt}`;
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
2. Note on Ordinary Brevity: Statements are necessarily concise. Do NOT classify ordinary brevity or omission of non-material trivia as MISLEADING_OMISSION. An omission is material ONLY if knowing the omitted context would lead a reasonable reader to draw a substantially different conclusion about the subject.
3. If there is a material omission or distortion:
   - You MUST provide exact verbatim quotes from the available sources that substantiate the missing context (e.g. the total denominator, the actual capacity, or the omitted qualifiers).
   - You MUST assess whether the cited quote actually substantiates the alleged missing context (quoteSupportsMissingContext).
   - You MUST assess whether the omitted context is truly material to the statement (isMaterialToStatement).
   - You MUST provide semantic reasoning explaining why.
4. If available contextual sources contradict each other on key figures or facts, report contextualConflictDetected as true.
5. If the statement is accurately framed without material omissions, set proposedFraming to "ACCURATELY_FRAMED" and hasMaterialOmission to false.
6. Handling Disputed or Unverifiable Premises:
   - If an atomic claim has Factual Status "UNVERIFIABLE":
     * If your proposed framing conclusion essentially requires assuming that disputed claim is true or false, and that claim cannot be verified, set proposedFraming to "UNDETERMINED" and explain that the framing conclusion relies on an unverified/disputed premise.
     * However, if the framing analysis rests on independently verified premises (for example, a verified claim of regulatory compliance omitting total passenger capacity or life safety shortfall), you may proceed to evaluate the framing based on those verified facts and contextual evidence.
7. If the evidence is contradictory or insufficient to draw a firm conclusion, set proposedFraming to "UNDETERMINED".`;

    const schemaDescription = `{
  "proposedFraming": "ACCURATELY_FRAMED | MISLEADING_OMISSION | DECONTEXTUALIZED | EXAGGERATED_MAGNITUDE | DISTORTED_DENOMINATOR | UNDETERMINED",
  "materialImplication": "string (the overarching implication conveyed by the statement)",
  "hasMaterialOmission": boolean,
  "missingContext": "string or null (the vital context, denominator, or baseline omitted)",
  "quoteSupportsMissingContext": boolean,
  "isMaterialToStatement": boolean,
  "semanticReasoning": "string or null (reasoning explaining how the quote supports the missing context and why it is material)",
  "contextualConflictDetected": boolean,
  "explanation": "string (clear overall reasoning grounded in the evidence)",
  "citations": [
    {
      "sourceId": "string (UUID matching one of the provided Source IDs)",
      "exactQuote": "string (verbatim quote from that source's content)",
      "surroundingContext": "string or null (optional 50-100 characters around the quote for disambiguation)"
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
        supportingSourceIds,
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'UNDETERMINED',
        explanation: `Statement framing synthesis failed due to provider error: ${(err as Error).message}`,
        uncertaintyNotes: 'LLM provider failure during framing synthesis.',
        isVerified: false,
        semanticSupportVerified: false,
        contextualCoverageStatus: 'INSUFFICIENT',
        contextualConflictDetected: false,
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
    const contextualSources = input.sources.filter((s) => s.isContextual);

    // Check for contradictory contextual evidence
    if (llmRes.contextualConflictDetected) {
      const assessment: StatementFramingAssessment = {
        id: assessmentId,
        statement: input.statement,
        documentId: input.documentId,
        proposedFraming: 'UNDETERMINED',
        materialImplication:
          llmRes.materialImplication || 'Contextual evidence sources contain conflicting data.',
        missingContext: llmRes.missingContext ?? undefined,
        evidenceOutcome: 'CONTRADICTORY_CONTEXTUAL_EVIDENCE',
        supportingSourceIds,
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'UNDETERMINED',
        explanation:
          llmRes.explanation ||
          'Contextual evidence is contradictory on key denominators or baselines; framing remains undetermined.',
        uncertaintyNotes:
          llmRes.uncertaintyNotes || 'Unresolved conflict detected among contextual sources.',
        isVerified: false,
        semanticSupportVerified: false,
        contextualCoverageStatus: 'ADEQUATE',
        contextualConflictDetected: true,
      };
      return { assessment };
    }

    // Check if proposed framing is UNDETERMINED (e.g. insufficient contextual evidence or essential premise is disputed)
    if (targetClassification === 'UNDETERMINED' || llmRes.proposedFraming === 'UNDETERMINED') {
      const isDisputed =
        llmRes.explanation?.toLowerCase().includes('disputed') ||
        llmRes.explanation?.toLowerCase().includes('unverifiable') ||
        llmRes.uncertaintyNotes?.toLowerCase().includes('disputed') ||
        input.claims.some((c) => c.factualStatus === 'UNVERIFIABLE');

      const assessment: StatementFramingAssessment = {
        id: assessmentId,
        statement: input.statement,
        documentId: input.documentId,
        proposedFraming: 'UNDETERMINED',
        materialImplication:
          llmRes.materialImplication || 'Statement framing could not be definitively determined.',
        missingContext: llmRes.missingContext ?? undefined,
        evidenceOutcome: isDisputed ? 'PREMISE_DISPUTED' : 'INSUFFICIENT_EVIDENCE',
        supportingSourceIds,
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'UNDETERMINED',
        explanation:
          llmRes.explanation ||
          'Available evidence is insufficient or underlying premises are disputed; framing remains undetermined.',
        uncertaintyNotes:
          llmRes.uncertaintyNotes ||
          (isDisputed
            ? 'Framing analysis relies on an unverified or disputed atomic premise.'
            : undefined),
        isVerified: false,
        semanticSupportVerified: false,
        contextualCoverageStatus: contextualSources.length > 0 ? 'ADEQUATE' : 'NONE',
        contextualConflictDetected: false,
      };
      return { assessment };
    }

    // Case A: Statement is accurately framed
    if (!llmRes.hasMaterialOmission || targetClassification === 'ACCURATELY_FRAMED') {
      if (contextualSources.length === 0) {
        // Missing contextual coverage: cannot certify accurate framing
        const assessment: StatementFramingAssessment = {
          id: assessmentId,
          statement: input.statement,
          documentId: input.documentId,
          proposedFraming: 'UNDETERMINED',
          materialImplication:
            llmRes.materialImplication || 'Contextual evidence coverage is missing.',
          missingContext: undefined,
          evidenceOutcome: 'INSUFFICIENT_CONTEXTUAL_COVERAGE',
          supportingSourceIds,
          contextualSourceIds: [],
          verifiedSpans: [],
          framingClassification: 'UNDETERMINED',
          explanation:
            'Statement framing cannot be verified as accurate because zero contextual evidence sources were retrieved to check for omitted context.',
          uncertaintyNotes: 'Insufficient contextual coverage to evaluate omissions.',
          isVerified: false,
          semanticSupportVerified: false,
          contextualCoverageStatus: 'NONE',
          contextualConflictDetected: false,
        };
        return { assessment };
      }

      // Contextual coverage evaluated, no omission observed
      const assessment: StatementFramingAssessment = {
        id: assessmentId,
        statement: input.statement,
        documentId: input.documentId,
        proposedFraming: 'ACCURATELY_FRAMED',
        materialImplication:
          llmRes.materialImplication || 'Statement is accurately contextualized.',
        missingContext: undefined,
        evidenceOutcome: 'NO_OMISSION_OBSERVED',
        supportingSourceIds,
        contextualSourceIds: contextualSources.map((s) => s.id),
        verifiedSpans: [],
        framingClassification: 'ACCURATELY_FRAMED',
        explanation:
          llmRes.explanation ||
          'Evidence confirms the statement is accurately and completely framed without material omission.',
        uncertaintyNotes: llmRes.uncertaintyNotes ?? undefined,
        isVerified: false,
        semanticSupportVerified: false,
        contextualCoverageStatus: 'ADEQUATE',
        contextualConflictDetected: false,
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
        supportingSourceIds,
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'UNDETERMINED',
        explanation:
          'Framing assessment claimed a material omission but provided zero citations to substantiate it.',
        uncertaintyNotes: 'Missing source citations for alleged omission.',
        isVerified: false,
        semanticSupportVerified: false,
        contextualCoverageStatus: contextualSources.length > 0 ? 'ADEQUATE' : 'NONE',
        contextualConflictDetected: false,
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
          supportingSourceIds,
          contextualSourceIds: [],
          verifiedSpans: [],
          framingClassification: 'UNDETERMINED',
          explanation: `Framing citation referenced non-existent source ID: ${cit.sourceId}.`,
          isVerified: false,
          semanticSupportVerified: false,
          contextualCoverageStatus: contextualSources.length > 0 ? 'ADEQUATE' : 'NONE',
          contextualConflictDetected: false,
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
          supportingSourceIds,
          contextualSourceIds: [],
          verifiedSpans: [],
          framingClassification: 'UNDETERMINED',
          explanation: `Snapshot text missing or unreachable for source ID: ${source.id}.`,
          isVerified: false,
          semanticSupportVerified: false,
          contextualCoverageStatus: contextualSources.length > 0 ? 'ADEQUATE' : 'NONE',
          contextualConflictDetected: false,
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
          supportingSourceIds,
          contextualSourceIds: [],
          verifiedSpans: [],
          framingClassification: 'UNDETERMINED',
          explanation: `Snapshot hash mismatch for source ID: ${source.id}. Expected ${source.snapshotHashSha256}, got ${actualHash}.`,
          isVerified: false,
          semanticSupportVerified: false,
          contextualCoverageStatus: contextualSources.length > 0 ? 'ADEQUATE' : 'NONE',
          contextualConflictDetected: false,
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
          supportingSourceIds,
          contextualSourceIds: [],
          verifiedSpans: [],
          framingClassification: 'UNDETERMINED',
          explanation: `Cited quote "${trimmedQuote.slice(0, 60)}..." not found verbatim in source snapshot.`,
          isVerified: false,
          semanticSupportVerified: false,
          contextualCoverageStatus: contextualSources.length > 0 ? 'ADEQUATE' : 'NONE',
          contextualConflictDetected: false,
        };
        return { assessment };
      }

      // Disambiguate multiple matches using surrounding context
      const match = selectBestOccurrence(snapshotText, matches, cit.surroundingContext);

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
          supportingSourceIds,
          contextualSourceIds: [],
          verifiedSpans: [],
          framingClassification: 'UNDETERMINED',
          explanation: `Computed offset bounds [${match.startOffset}, ${match.endOffset}] do not match exact quote.`,
          isVerified: false,
          semanticSupportVerified: false,
          contextualCoverageStatus: contextualSources.length > 0 ? 'ADEQUATE' : 'NONE',
          contextualConflictDetected: false,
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

    // Enforce source eligibility policy on sources cited for definitive framing
    const ELIGIBLE_FRAMING_TIERS = new Set([
      'PRIMARY_OFFICIAL',
      'PEER_REVIEWED_ACADEMIC',
      'REPUTABLE_NEWS_AGENCY',
    ]);

    for (const cit of citations) {
      const source = input.sources.find((s) => s.id === cit.sourceId)!;
      const trustTier = source.trustTier ?? 'UNKNOWN_UNVERIFIED';
      if (!ELIGIBLE_FRAMING_TIERS.has(trustTier)) {
        const assessment: StatementFramingAssessment = {
          id: assessmentId,
          statement: input.statement,
          documentId: input.documentId,
          proposedFraming: parsedProposedCategory,
          materialImplication: llmRes.materialImplication,
          missingContext: llmRes.missingContext ?? undefined,
          evidenceOutcome: 'LOW_CREDIBILITY_SOURCE',
          supportingSourceIds,
          contextualSourceIds: [],
          verifiedSpans: [],
          framingClassification: 'UNDETERMINED',
          explanation: `Source "${source.title}" (${trustTier}) does not meet institutional editorial credibility standards required to substantiate a material framing omission.`,
          uncertaintyNotes: `Source trust tier "${trustTier}" is ineligible to overturn framing.`,
          isVerified: false,
          semanticSupportVerified: false,
          contextualCoverageStatus: contextualSources.length > 0 ? 'ADEQUATE' : 'NONE',
          contextualConflictDetected: false,
        };
        return { assessment };
      }
    }

    // Check semantic evidence-support and materiality
    const semanticSupportVerified =
      llmRes.quoteSupportsMissingContext === true && llmRes.isMaterialToStatement === true;

    if (!semanticSupportVerified) {
      const assessment: StatementFramingAssessment = {
        id: assessmentId,
        statement: input.statement,
        documentId: input.documentId,
        proposedFraming: parsedProposedCategory,
        materialImplication: llmRes.materialImplication,
        missingContext: llmRes.missingContext ?? undefined,
        evidenceOutcome: 'SEMANTIC_SUPPORT_UNVERIFIED',
        supportingSourceIds,
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'UNDETERMINED',
        explanation:
          llmRes.explanation ||
          'Semantic verification failed: cited quotation does not substantiate a material omission altering the core interpretation of the statement.',
        uncertaintyNotes:
          llmRes.semanticReasoning ||
          'Unverified semantic support or non-material omission (e.g. ordinary brevity).',
        isVerified: false,
        semanticSupportVerified: false,
        contextualCoverageStatus: contextualSources.length > 0 ? 'ADEQUATE' : 'NONE',
        contextualConflictDetected: false,
      };
      return { assessment };
    }

    // All citations cryptographically verified!
    const contextualSourceIds = Array.from(new Set(verifiedSpans.map((s) => s.sourceId)));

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
      semanticSupportVerified: true,
      contextualCoverageStatus: 'ADEQUATE',
      contextualConflictDetected: false,
    };

    // Schema validation assertion
    StatementFramingAssessmentSchema.parse(assessment);

    return { assessment };
  }
}
