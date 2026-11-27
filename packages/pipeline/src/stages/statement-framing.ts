import { createHash } from 'node:crypto';
import type {
  ProposedFramingCategory,
  StatementContextualSpanRef,
  StatementFramingAssessment,
  StatementFramingClassification,
  StatementFramingEvidenceOutcome,
  StatementFramingInput,
  StatementFramingOutput,
} from '@ghostwriter/core';
import {
  StatementFramingAssessmentSchema,
  StatementFramingClassificationSchema,
} from '@ghostwriter/core';
import type { ILLMProvider } from '@ghostwriter/providers';
import {
  BudgetReservedError,
  GeminiRateLimitError,
  InvestigationTimeoutError,
} from '@ghostwriter/providers';
import { findAllExactOccurrences } from '@ghostwriter/verification';

interface FramingLLMCitation {
  sourceId: string;
  candidateId: string;
  exactQuote?: string | null;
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

export interface ContextualExcerptCandidate {
  candidateId: string;
  sourceId: string;
  snapshotHashSha256?: string;
  startOffset: number;
  endOffset: number;
  exactText: string;
}

export interface ContextualExcerptResult {
  formattedText: string;
  candidates: ContextualExcerptCandidate[];
  exposedRanges: Array<{ startOffset: number; endOffset: number }>;
}

/**
 * Deterministically extracts relevance-scored excerpt windows and verbatim candidate passages
 * from a snapshot text up to a bounded character budget (default: 20,000 characters).
 * Preserves the opening lead paragraph and extracts keyword/quantity-dense segments with zero offset drift.
 */
export function extractContextualExcerptsWithCandidates(
  snapshotText: string,
  statement: string,
  claimTexts: string[] = [],
  sourceId: string = '',
  candidatePrefix: string = 'C',
  maxBudget = 20000,
): ContextualExcerptResult {
  const snapshotHashSha256 = computeSha256(snapshotText);
  const paraRegex = /[^\r\n]+(?:\r?\n(?![ \t]*\r?\n)[^\r\n]+)*/g;

  if (snapshotText.length <= maxBudget) {
    const candidates: ContextualExcerptCandidate[] = [];
    const exposedRanges = [{ startOffset: 0, endOffset: snapshotText.length }];

    let pMatch;
    let cIdx = 1;
    while ((pMatch = paraRegex.exec(snapshotText)) !== null) {
      const pStart = pMatch.index;
      const pText = pMatch[0].trim();
      if (pText.length >= 25 && pText.length <= 450) {
        const trimmedStart = pStart + pMatch[0].indexOf(pText);
        candidates.push({
          candidateId: `${candidatePrefix}${cIdx++}`,
          sourceId,
          startOffset: trimmedStart,
          endOffset: trimmedStart + pText.length,
          exactText: pText,
        });
      } else if (pText.length > 450) {
        const sRegex = /[^.!?]+[.!?]+(?:\s+|$)/g;
        let sMatch;
        while ((sMatch = sRegex.exec(pMatch[0])) !== null) {
          const sTrimmed = sMatch[0].trim();
          if (sTrimmed.length >= 25 && sTrimmed.length <= 400) {
            const sStart = pStart + sMatch.index;
            candidates.push({
              candidateId: `${candidatePrefix}${cIdx++}`,
              sourceId,
              startOffset: sStart,
              endOffset: sStart + sTrimmed.length,
              exactText: sTrimmed,
            });
          }
        }
      }
    }

    const candidateLines = candidates.map((c) => `  [Passage ${c.candidateId}]: "${c.exactText}"`);
    const candidateSection =
      candidateLines.length > 0
        ? `CANDIDATE EVIDENCE PASSAGES:\n${candidateLines.join('\n')}\n\n`
        : '';

    return {
      formattedText: `${candidateSection}SOURCE CONTENT:\n${snapshotText}`,
      candidates,
      exposedRanges,
    };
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
    if (w.length >= 3 && !stopWords.has(w)) tokenSet.add(w);
    if (/\d/.test(w)) tokenSet.add(w);
  }

  // Framing-relevant contextual terms (denominators, baselines, standards)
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
    'required',
    'requirement',
    'seats',
    'seating',
    'board',
    'headcount',
  ];
  for (const kw of framingKeywords) {
    tokenSet.add(kw);
  }

  const tokens = Array.from(tokenSet);

  // 2. Extract paragraph blocks, chunking excessively long paragraphs (>1500 chars) to prevent budget exhaustion
  interface ScoredBlock {
    startOffset: number;
    endOffset: number;
    text: string;
    score: number;
    isLead: boolean;
  }

  const rawBlocks: Array<{ startOffset: number; endOffset: number; text: string }> = [];
  paraRegex.lastIndex = 0;
  let pMatch;
  while ((pMatch = paraRegex.exec(snapshotText)) !== null) {
    const pStart = pMatch.index;
    const pText = pMatch[0];
    if (pText.trim().length <= 15) continue;

    if (pText.length > 1500) {
      const sentenceRegex = /[^.!?]+[.!?]+(?:\s+|$)|[^.!?]+$/g;
      let sMatch;
      let currentChunkText = '';
      let currentChunkStart = pStart;

      while ((sMatch = sentenceRegex.exec(pText)) !== null) {
        const sentence = sMatch[0];
        if (currentChunkText.length + sentence.length > 1200 && currentChunkText.length > 0) {
          rawBlocks.push({
            startOffset: currentChunkStart,
            endOffset: currentChunkStart + currentChunkText.length,
            text: currentChunkText,
          });
          currentChunkStart = currentChunkStart + currentChunkText.length;
          currentChunkText = '';
        }
        currentChunkText += sentence;
      }
      if (currentChunkText.trim().length > 15) {
        rawBlocks.push({
          startOffset: currentChunkStart,
          endOffset: currentChunkStart + currentChunkText.length,
          text: currentChunkText,
        });
      }
    } else {
      rawBlocks.push({
        startOffset: pStart,
        endOffset: pStart + pText.length,
        text: pText,
      });
    }
  }

  const allBlocks: ScoredBlock[] = [];
  for (const rb of rawBlocks) {
    const trimmed = rb.text.trim();
    let score = 0;
    const lower = trimmed.toLowerCase();
    for (const tok of tokens) {
      if (lower.includes(tok)) {
        if (/\d/.test(tok)) score += 5;
        else if (framingKeywords.includes(tok)) score += 3;
        else score += 1;
      }
    }
    allBlocks.push({
      startOffset: rb.startOffset,
      endOffset: rb.endOffset,
      text: rb.text,
      score,
      isLead: rb.startOffset < 2000,
    });
  }

  // Lead blocks (first ~2,000 characters)
  const leadBlocks = allBlocks.filter((b) => b.isLead);
  const leadChars = leadBlocks.reduce((acc, b) => acc + b.text.length, 0);

  // Non-lead blocks scored by relevance
  const nonLeadBlocks = allBlocks.filter((b) => !b.isLead);
  nonLeadBlocks.sort((a, b) => b.score - a.score);

  const selectedBlocks: ScoredBlock[] = [...leadBlocks];
  let usedChars = leadChars;
  const maxAllowedChars = maxBudget - 500;

  for (const block of nonLeadBlocks) {
    if (block.score <= 0) break;
    if (usedChars + block.text.length > maxAllowedChars) continue;
    selectedBlocks.push(block);
    usedChars += block.text.length;
    if (usedChars >= maxAllowedChars) break;
  }

  // Restore chronological document order
  selectedBlocks.sort((a, b) => a.startOffset - b.startOffset);

  const exposedRanges = selectedBlocks.map((b) => ({
    startOffset: b.startOffset,
    endOffset: b.endOffset,
  }));

  // Build candidate passages and excerpt sections
  const candidates: ContextualExcerptCandidate[] = [];
  let cIdx = 1;
  const excerptSections: string[] = [];

  for (const block of selectedBlocks) {
    const trimmedBlock = block.text.trim();
    if (trimmedBlock.length >= 25 && trimmedBlock.length <= 450) {
      const trimmedStart = block.startOffset + block.text.indexOf(trimmedBlock);
      candidates.push({
        candidateId: `${candidatePrefix}${cIdx++}`,
        sourceId,
        snapshotHashSha256,
        startOffset: trimmedStart,
        endOffset: trimmedStart + trimmedBlock.length,
        exactText: trimmedBlock,
      });
    } else if (trimmedBlock.length > 450) {
      const sRegex = /[^.!?]+[.!?]+(?:\s+|$)/g;
      let sMatch;
      while ((sMatch = sRegex.exec(block.text)) !== null) {
        const sTrimmed = sMatch[0].trim();
        if (sTrimmed.length >= 25 && sTrimmed.length <= 400) {
          const sStart = block.startOffset + sMatch.index;
          candidates.push({
            candidateId: `${candidatePrefix}${cIdx++}`,
            sourceId,
            snapshotHashSha256,
            startOffset: sStart,
            endOffset: sStart + sTrimmed.length,
            exactText: sTrimmed,
          });
        }
      }
    }

    excerptSections.push(
      `\n[... Excerpt from offset ${block.startOffset} to ${block.endOffset} ...]\n${block.text}`,
    );
  }

  const candidateLines = candidates.map((c) => `  [Passage ${c.candidateId}]: "${c.exactText}"`);
  const candidateSection =
    candidateLines.length > 0
      ? `CANDIDATE EVIDENCE PASSAGES:\n${candidateLines.join('\n')}\n\n`
      : '';

  return {
    formattedText: `${candidateSection}EXCERPTS:\n${excerptSections.join('\n')}`,
    candidates,
    exposedRanges,
  };
}

export function extractContextualExcerpts(
  snapshotText: string,
  statement: string,
  claimTexts: string[] = [],
  maxBudget = 20000,
): string {
  return extractContextualExcerptsWithCandidates(
    snapshotText,
    statement,
    claimTexts,
    '',
    'C',
    maxBudget,
  ).formattedText;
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

    const allCandidates: ContextualExcerptCandidate[] = [];
    const exposedRangesBySourceId = new Map<
      string,
      Array<{ startOffset: number; endOffset: number }>
    >();

    const sourcesSummary = input.sources
      .map((s, i) => {
        const text = this.snapshotsBySourceId.get(s.id) ?? '';
        const excerptRes = extractContextualExcerptsWithCandidates(
          text,
          input.statement,
          claimTexts,
          s.id,
          `C${i + 1}_`,
          20000,
        );
        allCandidates.push(...excerptRes.candidates);
        exposedRangesBySourceId.set(s.id, excerptRes.exposedRanges);

        return `[Source ${i + 1}] ID: ${s.id}\nURL: ${s.url}\nTitle: ${s.title}\nTrust Tier: ${s.trustTier ?? 'UNKNOWN_UNVERIFIED'}\nContextual: ${s.isContextual ? 'YES' : 'NO'}\nContent:\n${excerptRes.formattedText}`;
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
   - Grounded Passage Citation:
     * In "citations", cite the specific evidence passage from the CANDIDATE EVIDENCE PASSAGES section for that source that substantiates the missing context (e.g. the total denominator, the actual capacity, or the omitted qualifiers).
     * "candidateId" is REQUIRED and MUST match the ID of one of the candidate passages listed under that source (e.g. "C1_1").
     * Do NOT attempt to generate or type free-form quotations. The application code will deterministically reconstruct the exact quotation from the candidate passage.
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
      "candidateId": "string (REQUIRED: candidate passage ID e.g. 'C1_1' from CANDIDATE EVIDENCE PASSAGES)"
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
      const errMsg = err instanceof Error ? err.message : String(err);
      const isQuotaExceeded =
        err instanceof GeminiRateLimitError ||
        err instanceof BudgetReservedError ||
        errMsg.includes('429') ||
        errMsg.toLowerCase().includes('rate limit') ||
        errMsg.toLowerCase().includes('quota') ||
        errMsg.includes('RESOURCE_EXHAUSTED');
      const isTimeout =
        err instanceof InvestigationTimeoutError ||
        (err instanceof Error && err.name === 'InvestigationDeadlineExceededError') ||
        errMsg.toLowerCase().includes('deadline') ||
        errMsg.toLowerCase().includes('timeout');

      let evidenceOutcome: StatementFramingEvidenceOutcome = 'UNVERIFIED';
      let materialImplication = 'Evaluation incomplete due to provider failure.';
      let uncertaintyNotes = 'LLM provider failure during framing synthesis.';
      let explanation = `Statement framing synthesis failed due to provider error: ${errMsg}`;

      if (isQuotaExceeded) {
        evidenceOutcome = 'PROVIDER_QUOTA_EXCEEDED';
        materialImplication =
          'Statement framing could not be determined due to AI provider quota limits.';
        uncertaintyNotes = 'Provider quota exhausted before framing synthesis could complete.';
        explanation = `Statement framing evaluation omitted due to provider rate limit or quota exhaustion (provider error: ${errMsg}). Atomic claim verdicts remain valid and evidence-grounded.`;
      } else if (isTimeout) {
        evidenceOutcome = 'INVESTIGATION_TIMEOUT';
        materialImplication =
          'Statement framing could not be determined before the investigation deadline expired.';
        uncertaintyNotes =
          'Investigation deadline exceeded before framing synthesis could complete.';
        explanation =
          'Statement framing evaluation omitted due to investigation timeout. Atomic claim verdicts remain valid and evidence-grounded.';
      }

      const assessment: StatementFramingAssessment = {
        id: assessmentId,
        statement: input.statement,
        documentId: input.documentId,
        proposedFraming: 'UNDETERMINED',
        materialImplication,
        evidenceOutcome,
        supportingSourceIds,
        contextualSourceIds: [],
        verifiedSpans: [],
        framingClassification: 'UNDETERMINED',
        explanation,
        uncertaintyNotes,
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

    // Helper to build undetermined assessment
    const buildUndetermined = (
      outcome: StatementFramingEvidenceOutcome,
      explanationText: string,
      uncertaintyText?: string,
    ): StatementFramingAssessment => ({
      id: assessmentId,
      statement: input.statement,
      documentId: input.documentId,
      proposedFraming: parsedProposedCategory,
      materialImplication: llmRes.materialImplication,
      missingContext: llmRes.missingContext ?? undefined,
      evidenceOutcome: outcome,
      supportingSourceIds,
      contextualSourceIds: [],
      verifiedSpans: [],
      framingClassification: 'UNDETERMINED',
      explanation: explanationText,
      uncertaintyNotes: uncertaintyText ?? llmRes.uncertaintyNotes ?? undefined,
      isVerified: false,
      semanticSupportVerified: false,
      contextualCoverageStatus: contextualSources.length > 0 ? 'ADEQUATE' : 'NONE',
      contextualConflictDetected: false,
    });

    const verifiedSpans: StatementContextualSpanRef[] = [];

    // Rigorously verify each citation against immutable source snapshot
    for (const cit of citations) {
      const source = input.sources.find((s) => s.id === cit.sourceId);
      if (!source) {
        return {
          assessment: buildUndetermined(
            'QUOTE_NOT_IN_SNAPSHOT',
            `Framing citation referenced non-existent source ID: ${cit.sourceId}.`,
          ),
        };
      }

      const snapshotText = this.snapshotsBySourceId.get(source.id);
      if (!snapshotText) {
        return {
          assessment: buildUndetermined(
            'SOURCE_UNREACHABLE',
            `Snapshot text missing or unreachable for source ID: ${source.id}.`,
          ),
        };
      }

      // Check cryptographic hash of snapshot
      const actualHash = computeSha256(snapshotText);
      if (actualHash.toLowerCase() !== source.snapshotHashSha256.toLowerCase()) {
        return {
          assessment: buildUndetermined(
            'SPAN_HASH_MISMATCH',
            `Snapshot hash mismatch for source ID: ${source.id}. Expected ${source.snapshotHashSha256}, got ${actualHash}.`,
          ),
        };
      }

      let matchedStart = -1;
      let matchedEnd = -1;
      let matchedText = '';

      const exposedRanges = exposedRangesBySourceId.get(source.id) ?? [];
      const isOffsetInExposedRanges = (start: number, end: number): boolean => {
        if (exposedRanges.length === 0) return true;
        return exposedRanges.some((r) => start >= r.startOffset && end <= r.endOffset);
      };

      // Candidate-ID-First Passage Resolution:
      // Model selects candidate passage by ID; application code reconstructs exact quotations.
      if (
        cit.candidateId &&
        typeof cit.candidateId === 'string' &&
        cit.candidateId.trim().length > 0
      ) {
        const cId = cit.candidateId.trim();
        const candAnywhere = allCandidates.filter((c) => c.candidateId === cId);

        if (candAnywhere.length === 0) {
          return {
            assessment: buildUndetermined(
              'QUOTE_NOT_IN_SNAPSHOT',
              `Unknown or fabricated candidate ID: "${cId}".`,
            ),
          };
        }

        if (candAnywhere.length > 1) {
          return {
            assessment: buildUndetermined(
              'QUOTE_NOT_IN_SNAPSHOT',
              `Ambiguous candidate ID "${cId}" matches multiple candidates in the investigation candidate set.`,
            ),
          };
        }

        const cand = candAnywhere[0]!;
        if (cand.sourceId !== source.id) {
          return {
            assessment: buildUndetermined(
              'QUOTE_NOT_IN_SNAPSHOT',
              `Candidate ID "${cId}" belongs to source ${cand.sourceId}, but citation specified source ${source.id}.`,
            ),
          };
        }

        // Revalidate snapshot hash binding
        if (
          cand.snapshotHashSha256 &&
          cand.snapshotHashSha256.toLowerCase() !== actualHash.toLowerCase()
        ) {
          return {
            assessment: buildUndetermined(
              'SPAN_HASH_MISMATCH',
              `Snapshot hash mismatch for candidate ID "${cId}". Expected ${cand.snapshotHashSha256}, got ${actualHash}.`,
            ),
          };
        }

        // Revalidate offset boundaries
        if (
          cand.startOffset < 0 ||
          cand.endOffset > snapshotText.length ||
          cand.startOffset >= cand.endOffset
        ) {
          return {
            assessment: buildUndetermined(
              'OFFSET_MISMATCH',
              `Candidate ID "${cId}" has invalid offset bounds [${cand.startOffset}, ${cand.endOffset}].`,
            ),
          };
        }

        // Revalidate exact substring integrity
        const slice = snapshotText.slice(cand.startOffset, cand.endOffset);
        if (slice !== cand.exactText) {
          return {
            assessment: buildUndetermined(
              'OFFSET_MISMATCH',
              `Candidate passage text for "${cId}" does not match snapshot text at [${cand.startOffset}, ${cand.endOffset}].`,
            ),
          };
        }

        // If an exactQuote is also explicitly supplied, verify it is contained verbatim in candidate passage
        // and narrow matched bounds to the disambiguated quote within the passage.
        if (
          cit.exactQuote &&
          typeof cit.exactQuote === 'string' &&
          cit.exactQuote.trim().length > 0
        ) {
          const tQuote = cit.exactQuote.trim();
          const matches = findAllExactOccurrences(cand.exactText, tQuote);
          if (matches.length === 0) {
            return {
              assessment: buildUndetermined(
                'QUOTE_NOT_IN_SNAPSHOT',
                `Cited quote "${tQuote.slice(0, 60)}..." not found verbatim in candidate passage "${cId}".`,
              ),
            };
          }
          const best = selectBestOccurrence(cand.exactText, matches, cit.surroundingContext);
          matchedStart = cand.startOffset + best.startOffset;
          matchedEnd = cand.startOffset + best.endOffset;
          matchedText = best.extractedSlice;
        } else {
          matchedStart = cand.startOffset;
          matchedEnd = cand.endOffset;
          matchedText = cand.exactText;
        }
      } else if (
        cit.exactQuote &&
        typeof cit.exactQuote === 'string' &&
        cit.exactQuote.trim().length > 0
      ) {
        // Enforce candidate-ID contract for all new production model responses:
        // First check quote existence and excerpt boundary to preserve detailed diagnostic outcomes:
        const tQuote = cit.exactQuote.trim();
        const matches = findAllExactOccurrences(snapshotText, tQuote);
        if (matches.length === 0) {
          return {
            assessment: buildUndetermined(
              'QUOTE_NOT_IN_SNAPSHOT',
              `Cited quote "${tQuote.slice(0, 60)}..." not found verbatim in source snapshot.`,
            ),
          };
        }
        const best = selectBestOccurrence(snapshotText, matches, cit.surroundingContext);
        if (!isOffsetInExposedRanges(best.startOffset, best.endOffset)) {
          return {
            assessment: buildUndetermined(
              'QUOTE_NOT_IN_EXCERPT',
              `Cited quote was present in source snapshot but outside the selected excerpt.`,
            ),
          };
        }
        // If candidate passages were extracted and presented in the prompt, citations MUST cite candidateId.
        if (allCandidates.length > 0) {
          return {
            assessment: buildUndetermined(
              'QUOTE_NOT_IN_SNAPSHOT',
              `Production framing citation for source ${cit.sourceId} omitted candidateId. Model responses must cite candidate passage IDs.`,
            ),
          };
        }
        // Legacy report backward-compatibility fallback when candidateId is omitted AND allCandidates was empty
        matchedStart = best.startOffset;
        matchedEnd = best.endOffset;
        matchedText = best.extractedSlice;
      } else {
        return {
          assessment: buildUndetermined(
            'QUOTE_NOT_IN_SNAPSHOT',
            `Framing citation for source ${cit.sourceId} did not provide a candidateId or quote.`,
          ),
        };
      }

      // Invariant check: snapshotText.slice(matchedStart, matchedEnd) === matchedText
      if (snapshotText.slice(matchedStart, matchedEnd) !== matchedText) {
        return {
          assessment: buildUndetermined(
            'OFFSET_MISMATCH',
            `Computed offset bounds [${matchedStart}, ${matchedEnd}] do not match exact quote.`,
          ),
        };
      }

      verifiedSpans.push({
        sourceId: source.id,
        sourceUrl: source.url,
        spanId: crypto.randomUUID(),
        exactText: matchedText,
        startOffset: matchedStart,
        endOffset: matchedEnd,
        isVerified: true,
        verificationAuditLog: `Cryptographically verified against snapshot SHA-256 ${actualHash.slice(0, 16)}... at offsets [${matchedStart}, ${matchedEnd}].`,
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
        return {
          assessment: buildUndetermined(
            'LOW_CREDIBILITY_SOURCE',
            `Source "${source.title}" (${trustTier}) does not meet institutional editorial credibility standards required to substantiate a material framing omission.`,
            `Source trust tier "${trustTier}" is ineligible to overturn framing.`,
          ),
        };
      }
    }

    // Check semantic evidence-support and materiality
    const semanticSupportVerified =
      llmRes.quoteSupportsMissingContext === true && llmRes.isMaterialToStatement === true;

    if (!semanticSupportVerified) {
      return {
        assessment: buildUndetermined(
          'SEMANTIC_SUPPORT_UNVERIFIED',
          llmRes.quoteSupportsMissingContext === false
            ? 'Cited evidence does not substantiate the alleged missing context.'
            : 'Alleged missing context constitutes ordinary brevity rather than a material omission.',
          llmRes.semanticReasoning ||
            'Unverified semantic support or non-material omission (e.g. ordinary brevity).',
        ),
      };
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
