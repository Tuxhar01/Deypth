import type { CompareLineage } from '@ghostwriter/core';
import {
  findAttributionMention,
  hasSharedWording,
  normalizeLinkTarget,
} from '../policy/evidence-policy';
import { getRegisteredDomain } from '../policy/registered-domain';

/**
 * Shared-origin signals between submitted documents, from the same deterministic rules the
 * evidence policy uses: shared wording (8-word shingles), attribution or syndication statements
 * naming another document's declared site or host, canonical declarations pointing at another
 * document's URL, and two fetched pages on the same registered domain. Signals never establish
 * dependence or independence, and publication order never establishes copying direction.
 */

export interface LineageDocument {
  documentId: string;
  label: string;
  kind: string;
  text: string;
  finalUrl?: string;
  canonicalUrlDeclared?: string;
  siteName?: string;
  publishedAt?: string;
}

function host(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

export function buildCompareLineage(docs: LineageDocument[]): CompareLineage {
  const cache = new Map<string, Set<string>>();
  const pairs: CompareLineage['pairs'] = [];
  for (let i = 0; i < docs.length; i++) {
    for (let k = i + 1; k < docs.length; k++) {
      const a = docs[i]!;
      const b = docs[k]!;
      const signals: CompareLineage['pairs'][number]['signals'] = [];
      if (hasSharedWording(a.text, b.text, cache)) {
        signals.push({
          kind: 'TEXT_OVERLAP',
          detail: 'The selected texts share a large amount of identical wording.',
          epistemic: 'OBSERVED',
        });
      }
      for (const [from, to] of [
        [a, b],
        [b, a],
      ] as const) {
        const names = [to.siteName, host(to.finalUrl)].filter((n): n is string => Boolean(n));
        const mention = findAttributionMention(from.text, names);
        if (mention) {
          signals.push({
            kind: mention,
            detail: `${from.label.slice(0, 80)} contains ${mention === 'SYNDICATION_NOTICE' ? 'a syndication or republication notice' : 'an attribution statement'} naming ${to.label.slice(0, 80)}’s declared site.`,
            epistemic: 'DOCUMENT_ASSERTED',
          });
        }
        if (
          from.canonicalUrlDeclared &&
          to.finalUrl &&
          normalizeLinkTarget(from.canonicalUrlDeclared) === normalizeLinkTarget(to.finalUrl)
        ) {
          signals.push({
            kind: 'CANONICAL_LINK',
            detail: `${from.label.slice(0, 80)} declares ${to.label.slice(0, 80)}’s URL as its canonical URL.`,
            epistemic: 'SOURCE_ATTRIBUTED',
          });
        }
      }
      if (
        a.finalUrl &&
        b.finalUrl &&
        getRegisteredDomain(a.finalUrl) === getRegisteredDomain(b.finalUrl)
      ) {
        signals.push({
          kind: 'SAME_REGISTERED_DOMAIN',
          detail: `Both pages are published under ${getRegisteredDomain(a.finalUrl)}.`,
          epistemic: 'OBSERVED',
        });
      }
      if (signals.length > 0) {
        pairs.push({ documentIds: [a.documentId, b.documentId], signals: signals.slice(0, 8) });
      }
    }
  }
  return {
    pairs,
    publicationDates: docs
      .filter((d) => d.publishedAt)
      .map((d) => ({ documentId: d.documentId, publishedAt: d.publishedAt!.slice(0, 40) })),
    limitations: [
      'Signals show that independence could not be established; they never establish dependence, copying direction or ownership.',
      'Different domains do not establish editorial independence.',
      'Publication dates are shown as stated; their order does not establish who copied whom.',
      'Hyperlinks are not retained by ingestion, so direct links between documents are not checked.',
      'Shared wording is checked on the selected content only.',
    ],
  };
}
