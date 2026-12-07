import { z } from 'zod';
import { PROMPT_VERSIONS, type ProviderModelConfig } from '@ghostwriter/providers';

/**
 * Task, prompt version and minimal output shape for every model call. A provider router uses them
 * to pick qualified endpoints and to validate output. Output schemas are deliberately minimal:
 * they catch non-JSON and wrong-shape replies and trigger the router's single counted repair.
 * They are not a substitute for the stages' own validation or for semantic qualification.
 *
 * Changing the text of a prompt requires bumping its version in PROMPT_VERSIONS, which resets
 * qualification for every model except the incumbent baseline records.
 */
type TaskConfig = Pick<ProviderModelConfig, 'task' | 'promptVersion' | 'outputSchema'>;

export const LLM_TASKS = {
  claimExtraction: {
    task: 'CLAIM_EXTRACTION',
    promptVersion: PROMPT_VERSIONS.CLAIM_EXTRACTION,
    outputSchema: z.object({ claims: z.array(z.object({}).passthrough()) }).passthrough(),
  },
  claimRelationships: {
    task: 'CLAIM_EXTRACTION',
    promptVersion: PROMPT_VERSIONS.CLAIM_RELATIONSHIPS,
    outputSchema: z.object({}).passthrough(),
  },
  queryGeneration: {
    task: 'QUERY_GENERATION',
    promptVersion: PROMPT_VERSIONS.QUERY_GENERATION,
    outputSchema: z.object({}).passthrough(),
  },
  contextualQueryGeneration: {
    task: 'QUERY_GENERATION',
    promptVersion: PROMPT_VERSIONS.CONTEXTUAL_QUERY_GENERATION,
    outputSchema: z.object({}).passthrough(),
  },
  comparison: {
    task: 'COMPARISON',
    promptVersion: PROMPT_VERSIONS.COMPARISON,
    outputSchema: z
      .object({ stance: z.enum(['SUPPORTS', 'CONTRADICTS', 'INSUFFICIENT']) })
      .passthrough(),
  },
  challengeHypotheses: {
    task: 'QUERY_GENERATION',
    promptVersion: PROMPT_VERSIONS.CHALLENGE_HYPOTHESES,
    outputSchema: z.object({ hypotheses: z.array(z.object({}).passthrough()) }).passthrough(),
  },
  compareAdjudication: {
    task: 'COMPARISON',
    promptVersion: PROMPT_VERSIONS.COMPARE_ADJUDICATION,
    outputSchema: z.object({ relationship: z.string() }).passthrough(),
  },
  framing: {
    task: 'FRAMING',
    promptVersion: PROMPT_VERSIONS.FRAMING,
    outputSchema: z.object({}).passthrough(),
  },
} as const satisfies Record<string, TaskConfig>;
