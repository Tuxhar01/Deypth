import type { FrontendVerifiedCitation } from './api-types';

/**
 * Plain-language labels for what a citation did for its claim's verdict. One table serves the UI
 * and the clipboard report so they cannot disagree.
 */
export const CITATION_ROLE_META: Record<
  NonNullable<FrontendVerifiedCitation['verdictRole']>,
  { label: string; description: string }
> = {
  ESTABLISHED_VERDICT: {
    label: 'Established the verdict',
    description: 'The definitive conclusion for this claim rests on this source.',
  },
  CONFLICTING: {
    label: 'Conflicting evidence',
    description:
      'Eligible sources disagree on this claim, so no definitive conclusion was drawn. This source is one side of the dispute.',
  },
  ELIGIBLE_NOT_DECISIVE: {
    label: 'Eligible, not decisive',
    description:
      'An eligible source that was not enough on its own (for example a single secondary source), or evidence the verdict did not need.',
  },
  OPPOSED_TO_VERDICT_INELIGIBLE: {
    label: 'Excluded: points the other way, source not eligible',
    description:
      'This source disagrees with the verdict but its type cannot establish or corroborate a conclusion, so it was not counted.',
  },
  INELIGIBLE_SOURCE: {
    label: 'Excluded: source not eligible',
    description:
      'Unknown, social and self-published sources are shown for transparency but never establish or corroborate a conclusion.',
  },
  VERDICT_NOT_FROM_SOURCES: {
    label: 'Not used for the verdict',
    description: 'This claim was decided by internal numerical reasoning or was not decided.',
  },
};

export function citationStanceLabel(c: FrontendVerifiedCitation): string {
  const stance =
    c.stance === 'SUPPORTS'
      ? 'Supports'
      : c.stance === 'CONTRADICTS'
        ? 'Contradicts'
        : 'Stance not recorded';
  return c.isContextualSource ? `${stance} (contextual source)` : stance;
}
