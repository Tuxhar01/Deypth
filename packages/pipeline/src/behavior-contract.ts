import {
  MockContentFetchProvider,
  MockLLMProvider,
  MockSearchProvider,
  PROMPT_VERSIONS,
  behaviorFingerprint,
  canonicalJson,
  contractKey,
  sha256Hex,
  type LlmTaskClass,
} from '@ghostwriter/providers';
import { InvestigationPipeline } from './investigation-pipeline';
import { LLM_TASKS } from './llm-task-config';
import { DEFAULT_PASSAGE_MAX_CHARS, selectPassages, type PassageMode } from './passage-selector';
import { extractRelevantExcerpt } from './stages/claim-source-comparison';

/**
 * Behavior contracts for qualification (see providers/routing/behavior-fingerprint.ts).
 *
 * The prompts live inside the stages, so they are captured rather than copied: the real stages are
 * run once, offline, on a fixed canary case with a recording stand-in model. What the stages
 * actually send (prompt text and schema description), the Zod output schema each task validates
 * against, the task parameters and the passage-selection configuration are hashed together.
 * Changing any of them changes the fingerprint and so invalidates qualification records made
 * under the old one. No network call is made and nothing from a real investigation is used.
 */

const CANARY_STATEMENT =
  'The Alpha Observatory is located in Beta City. The Gamma probe launched in 1999.';
const CANARY_URL = 'https://www.nasa.gov/canary-source';
const CANARY_BODY = `Canary source\n${CANARY_STATEMENT} Both facts are stated here for fingerprinting only.`;

function canaryLongDocument(): string {
  const filler = (label: string) =>
    Array.from(
      { length: 70 },
      (_, i) => `${label} part ${i}. Routine administrative text with no bearing on any claim.`,
    ).join('\n\n');
  return `${filler('Front')}\n\nThe Alpha Observatory is located in Beta City, excluding its annex.\n\n${filler('Back')}`;
}

/** Digest of what passage selection shows on a fixed long document, for the given configuration. */
export function passageSelectionDigest(mode: PassageMode, maxChars: number): string {
  const doc = canaryLongDocument();
  const claim = 'The Alpha Observatory is located in Beta City.';
  return sha256Hex(
    mode === 'BOUNDED'
      ? canonicalJson(selectPassages(doc, claim, { maxChars }))
      : extractRelevantExcerpt(doc, claim, 25000),
  );
}

export interface CapturedCall {
  prompt: string;
  schemaDescription: string;
  task?: string;
  promptVersion?: string;
  outputSchema?: unknown;
  temperature?: number;
}

/** Runs the real stages once on the canary case with a recording model. */
export async function captureCanaryCalls(passage: {
  mode: PassageMode;
  maxChars: number;
}): Promise<CapturedCall[]> {
  const comparison = {
    proposedQuote: 'The Alpha Observatory is located in Beta City.',
    stance: 'SUPPORTS',
    relevance: 'DIRECTLY_RELEVANT',
    entityAlignment: 'EXACT_MATCH',
    predicateRelation: 'EQUIVALENT',
    temporalAlignment: 'NOT_TEMPORALLY_BOUNDED',
    modality: 'FACTUAL_HISTORICAL',
    evidenceEntailmentRelation: 'AFFIRMS_PROPOSITION',
    contextCompleteness: 'SELF_CONTAINED_CONTIGUOUS',
    quantityScope: 'NOT_APPLICABLE',
    quoteSubstantiatesStance: true,
    hasMaterialOmission: false,
    framingCategory: 'ACCURATELY_FRAMED',
    divergenceNotes: 'Canary.',
  };
  const llm = new MockLLMProvider({
    structuredHandler: (prompt: string) => {
      if (prompt.includes('extract atomic, verifiable factual claims')) {
        return {
          claims: [
            { claimText: 'The Alpha Observatory is located in Beta City.' },
            { claimText: 'The Gamma probe launched in 1999.' },
          ],
        };
      }
      if (prompt.includes('missing contextual dimensions')) return { queries: [] };
      if (prompt.includes('forensic evidence comparison agent')) {
        return prompt.includes('Gamma probe launched')
          ? { ...comparison, proposedQuote: 'The Gamma probe launched in 1999.' }
          : comparison;
      }
      if (prompt.includes('epistemological framing analyst')) {
        return {
          proposedFraming: 'ACCURATELY_FRAMED',
          materialImplication: 'None.',
          hasMaterialOmission: false,
          explanation: 'Canary.',
        };
      }
      return {};
    },
  });
  const pipeline = new InvestigationPipeline({
    llmProvider: llm,
    searchProvider: new MockSearchProvider({
      defaultResults: [{ title: 'Canary', url: CANARY_URL, snippet: 'canary' }],
    }),
    fetchProvider: new MockContentFetchProvider({
      urlMap: { [CANARY_URL]: { body: CANARY_BODY } },
    }),
    requestPacingMs: 0,
    maxRetries: 0,
    passageMode: passage.mode,
    passageMaxChars: passage.maxChars,
  });
  await pipeline.runInvestigation(CANARY_STATEMENT);
  return llm.recordedCalls.map((c) => ({
    prompt: c.prompt,
    schemaDescription: c.schemaDescription ?? '',
    task: c.config?.task,
    promptVersion: c.config?.promptVersion,
    outputSchema: c.config?.outputSchema,
    temperature: c.config?.temperature,
  }));
}

export interface BehaviorContracts {
  /** `${task}|${promptVersion}` to fingerprint. */
  fingerprints: ReadonlyMap<string, string>;
  get(task: LlmTaskClass, promptVersion: string): string | undefined;
}

/** Groups captured calls per task and prompt version and fingerprints each group. */
export function fingerprintCaptures(
  calls: CapturedCall[],
  passage: { mode: PassageMode; maxChars: number },
): Map<string, string> {
  const groups = new Map<string, CapturedCall[]>();
  for (const call of calls) {
    if (!call.task || !call.promptVersion) continue;
    const key = contractKey(call.task, call.promptVersion);
    groups.set(key, [...(groups.get(key) ?? []), call]);
  }
  const selectorDigest = passageSelectionDigest(passage.mode, passage.maxChars);
  // Only the comparison prompt consumes selected passages. Other tasks hash a fixed passage
  // descriptor (the full-excerpt default, so their historical values are unchanged): their
  // fingerprints no longer change with PASSAGE_MODE. Their captured prompts are still hashed, so a
  // real prompt difference between modes would still change them (see the fingerprint tests).
  const fixedPassage = {
    mode: 'FULL_EXCERPT' as PassageMode,
    maxChars: DEFAULT_PASSAGE_MAX_CHARS,
    selectorDigest: passageSelectionDigest('FULL_EXCERPT', DEFAULT_PASSAGE_MAX_CHARS),
  };
  const out = new Map<string, string>();
  for (const [key, group] of groups) {
    const first = group[0]!;
    const consumesPassages = first.task === 'COMPARISON';
    out.set(
      key,
      behaviorFingerprint({
        task: first.task!,
        promptVersion: first.promptVersion!,
        prompts: group.map((g) => g.prompt),
        schemaDescriptions: group.map((g) => g.schemaDescription),
        outputSchema: first.outputSchema,
        temperature: first.temperature,
        passage: consumesPassages
          ? { mode: passage.mode, maxChars: passage.maxChars, selectorDigest }
          : fixedPassage,
      }),
    );
  }
  return out;
}

/** Prompt versions every canary run must exercise, so a stage cannot silently drop out. */
export function expectedContractKeys(mode: PassageMode): string[] {
  const comparisonVersion =
    mode === 'BOUNDED'
      ? `${LLM_TASKS.comparison.promptVersion}+bounded`
      : LLM_TASKS.comparison.promptVersion;
  return [
    contractKey('CLAIM_EXTRACTION', PROMPT_VERSIONS.CLAIM_EXTRACTION),
    contractKey('CLAIM_EXTRACTION', PROMPT_VERSIONS.CLAIM_RELATIONSHIPS),
    contractKey('QUERY_GENERATION', PROMPT_VERSIONS.QUERY_GENERATION),
    contractKey('QUERY_GENERATION', PROMPT_VERSIONS.CONTEXTUAL_QUERY_GENERATION),
    contractKey('COMPARISON', comparisonVersion),
    contractKey('FRAMING', PROMPT_VERSIONS.FRAMING),
  ];
}

export async function computeBehaviorContracts(
  passage: { mode: PassageMode; maxChars?: number } = { mode: 'FULL_EXCERPT' },
): Promise<BehaviorContracts> {
  const config = { mode: passage.mode, maxChars: passage.maxChars ?? DEFAULT_PASSAGE_MAX_CHARS };
  const fingerprints = fingerprintCaptures(await captureCanaryCalls(config), config);
  const missing = expectedContractKeys(config.mode).filter((k) => !fingerprints.has(k));
  if (missing.length > 0) {
    // A task the canary did not reach would have no fingerprint, so its records could never be valid.
    throw new Error(`Behavior-contract canary did not exercise: ${missing.join(', ')}`);
  }
  return {
    fingerprints,
    get: (task, promptVersion) => fingerprints.get(contractKey(task, promptVersion)),
  };
}
