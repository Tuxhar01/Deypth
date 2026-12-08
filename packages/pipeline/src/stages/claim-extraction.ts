import { LLM_TASKS } from '../llm-task-config';
import type {
  AtomicClaim,
  ClaimExtractionInput,
  ClaimExtractionOutput,
  IClaimExtractor,
  InvestigationInput,
} from '@ghostwriter/core';
import type { ILLMProvider } from '@ghostwriter/providers';
import { GeminiAuthError } from '@ghostwriter/providers';
import { findAllExactOccurrences, findAllNormalizedOccurrences } from '@ghostwriter/verification';
import { fenceUntrusted, UNTRUSTED_CONTENT_NOTICE } from '../prompt-safety';

interface ExtractedClaimItem {
  claimText: string;
  quoteInInput?: string;
  isAmbiguous?: boolean;
  ambiguityReason?: string;
}

interface ExtractionResponse {
  claims: ExtractedClaimItem[];
}

export interface ClaimExtractionRuntimeOptions {
  /** Byte/char ranges excluded from verbatim quote binding (e.g. inline draft-context suffixes). */
  excludeContextRanges?: Array<[number, number]>;
}

export class ClaimExtractionStage implements IClaimExtractor {
  constructor(private llmProvider: ILLMProvider) {}

  async executeStage(
    input: ClaimExtractionInput,
    runtimeOptions?: ClaimExtractionRuntimeOptions,
  ): Promise<ClaimExtractionOutput> {
    const prompt = `You are a forensic claims extraction analyst for an investigation platform.
Your task is to extract atomic, verifiable factual claims from the text below.
Rules:
1. Isolate distinct, falsifiable factual claims (e.g. dates, locations, event occurrences, statistics).
2. Do not combine multiple independent assertions into a single claim.
3. If the claim is stated verbatim or near-verbatim in the input text, provide "quoteInInput".
4. Do not summarize subjective opinions or rhetorical questions as factual claims.
5. Distinction between falsifiable assertions vs subjective/ambiguous statements:
   - An empirical assertion is FALSIFIABLE if its truth value can be investigated and tested against empirical evidence — even if the claim is false, unproven, historical, or asserts an event that never occurred (e.g., "Humans have landed on Mars", "The Great Wall is visible from the Moon", "Drinking coffee always causes dehydration"). DO NOT mark such claims as isAmbiguous: true. They are testable factual claims.
   - ONLY mark "isAmbiguous": true if an assertion is inherently subjective (e.g., "Mars is the most interesting planet"), an unquantifiable value judgment ("Product X is superior"), or so fundamentally vague that empirical verification is conceptually impossible (e.g., "Things will improve in due course").
   - If an assertion is genuinely ambiguous or subjective, mark "isAmbiguous": true and describe why in "ambiguityReason".

${UNTRUSTED_CONTENT_NOTICE}

Text:
${fenceUntrusted('INPUT_TEXT', input.rawContent)}`;

    const schemaDescription = `{
  "claims": [
    {
      "claimText": "string (atomic factual assertion)",
      "quoteInInput": "string (verbatim substring from original text if applicable)",
      "isAmbiguous": "boolean (ONLY true if inherently subjective, value judgment, or unfalsifiable opinion; false for testable factual/historical assertions even if false)",
      "ambiguityReason": "string (explanation if isAmbiguous is true)"
    }
  ]
}`;

    let extractionResult: ExtractionResponse;
    try {
      extractionResult = await this.llmProvider.generateStructured<ExtractionResponse>(
        prompt,
        schemaDescription,
        { temperature: 0, ...LLM_TASKS.claimExtraction },
      );
    } catch (err: unknown) {
      if (err instanceof GeminiAuthError) {
        throw err;
      }
      // Fallback: If structured generation fails, use the raw text as a single claim
      extractionResult = {
        claims: [{ claimText: input.rawContent.trim() }],
      };
    }

    const items =
      extractionResult.claims && extractionResult.claims.length > 0
        ? extractionResult.claims
        : [{ claimText: input.rawContent.trim() }];

    const now = new Date().toISOString();
    const usedRanges: Array<[number, number]> = [];
    const excludedRanges = runtimeOptions?.excludeContextRanges ?? [];
    const isExcluded = (m: { startOffset: number; endOffset: number }) =>
      excludedRanges.some(([s, e]) => m.startOffset >= s && m.endOffset <= e);
    const pickUnused = (
      matches: Array<{ startOffset: number; endOffset: number }>,
    ): { startOffset: number; endOffset: number } | undefined => {
      const allowed = matches.filter((m) => !isExcluded(m));
      if (allowed.length === 0) return undefined;
      const unused = allowed.find(
        (m) => !usedRanges.some(([s, e]) => m.startOffset < e && m.endOffset > s),
      );
      return unused ?? allowed[0];
    };
    const locateText = (needle: string): { startOffset: number; endOffset: number } | undefined => {
      const exactMatches = findAllExactOccurrences(input.rawContent, needle);
      if (exactMatches.length > 0) return pickUnused(exactMatches);
      const normMatches = findAllNormalizedOccurrences(input.rawContent, needle);
      if (normMatches.length > 0) return pickUnused(normMatches);
      return undefined;
    };

    const claims: AtomicClaim[] = items.map((item) => {
      const claimId = crypto.randomUUID();
      let spanOffset: { startOffset: number; endOffset: number } | undefined;

      if (item.quoteInInput && item.quoteInInput.trim().length > 0) {
        spanOffset = locateText(item.quoteInInput);
      }
      if (!spanOffset && item.claimText.trim().length > 0) {
        spanOffset = locateText(item.claimText.trim());
      }
      if (spanOffset) {
        usedRanges.push([spanOffset.startOffset, spanOffset.endOffset]);
      }

      let contextNotes: string | undefined;
      if (item.isAmbiguous) {
        contextNotes = `Ambiguous claim: ${item.ambiguityReason?.trim() || 'Subjective or vague assertion lacking falsifiable criteria.'}`;
      }

      return {
        id: claimId,
        documentId: input.documentId,
        claimText: item.claimText.trim(),
        span: spanOffset,
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        origin: 'MODEL_GENERATED',
        extractedAt: now,
        contextNotes,
      };
    });

    return {
      documentId: input.documentId,
      claims,
    };
  }

  async extractClaims(input: InvestigationInput): Promise<AtomicClaim[]> {
    const res = await this.executeStage({
      documentId: crypto.randomUUID(),
      rawContent: input.rawContent,
    });
    return res.claims;
  }
}
