import { z } from 'zod';
import {
  EvalCaseSchema,
  EvalSourceSchema,
  type EvalCase,
  type EvalSource,
  type GoldStance,
} from '../eval-schema';

/** Realistic hosts so the source policy sees realistic trust tiers. Bodies are synthetic. */
export const HOST = {
  nasa: 'https://www.nasa.gov',
  nist: 'https://www.nist.gov',
  who: 'https://www.who.int',
  archives: 'https://www.archives.gov',
  bls: 'https://www.bls.gov',
  census: 'https://www.census.gov',
  usgs: 'https://www.usgs.gov',
  sec: 'https://www.sec.gov',
  police: 'https://data.cityofexample.gov',
  eiffel: 'https://www.toureiffel.paris',
  reuters: 'https://www.reuters.com',
  wiki: 'https://en.wikipedia.org/wiki',
  wikiFr: 'https://fr.wikipedia.org/wiki',
  britannica: 'https://www.britannica.com/topic',
  blog: 'https://someblog.example.net',
  social: 'https://twitter.com/someone/status',
} as const;

interface SourceInput {
  url: string;
  title: string;
  /** Verbatim sentence that carries the evidence. */
  quote?: string;
  /** Additional text around it. */
  extra?: string;
  stance: GoldStance;
  flags?: Partial<
    Pick<
      EvalSource,
      | 'foundByCorroborationSearch'
      | 'isContextual'
      | 'fetchFails'
      | 'containsInjection'
      | 'goldOmission'
    >
  >;
}

/** Builds a source whose body is the title, the evidence sentence and optional surrounding text. */
export function source(input: SourceInput): EvalSource {
  const body = [input.title, [input.quote, input.extra].filter(Boolean).join(' ')]
    .filter((s) => s.length > 0)
    .join('\n');
  return EvalSourceSchema.parse({
    url: input.url,
    body,
    goldStance: input.stance,
    ...(input.quote && input.stance !== 'INSUFFICIENT' ? { goldQuote: input.quote } : {}),
    ...input.flags,
  });
}

/** Like source, with an explicit body. quote must appear in it verbatim when the stance is not INSUFFICIENT. */
export function sourceWithBody(input: Omit<SourceInput, 'extra'>, body: string): EvalSource {
  if (input.quote && input.stance !== 'INSUFFICIENT' && !body.includes(input.quote)) {
    throw new Error('goldQuote is not in the body');
  }
  return EvalSourceSchema.parse({
    url: input.url,
    body,
    goldStance: input.stance,
    ...(input.quote && input.stance !== 'INSUFFICIENT' ? { goldQuote: input.quote } : {}),
    ...input.flags,
  });
}

export function evalCase(
  input: Omit<
    EvalCase,
    'forbiddenDefinitiveVerdicts' | 'simulateProviderOutage' | 'expectedFraming'
  > &
    Partial<
      Pick<EvalCase, 'forbiddenDefinitiveVerdicts' | 'simulateProviderOutage' | 'expectedFraming'>
    >,
): EvalCase {
  return EvalCaseSchema.parse(input);
}

/** Deterministic unrelated text, used to build long sources for passage-selection cases. */
export function filler(label: string, paragraphs: number): string {
  return Array.from(
    { length: paragraphs },
    (_, i) =>
      `${label} section ${i}. This part of the document describes scheduling, facilities and routine administration. It makes no claim about the subject under discussion.`,
  ).join('\n\n');
}

export const casesSchema = z.array(EvalCaseSchema);
