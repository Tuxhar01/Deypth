import type { EvidenceSource, SourceLineageAnalysis } from '@ghostwriter/core';
import { SourceLineageAnalysisSchema } from '@ghostwriter/core';
import { detectDependenceSignals, normalizeLinkTarget } from '../policy/evidence-policy';
import { getRegisteredDomain } from '../policy/registered-domain';

/** Sources compared pairwise for shared-origin signals. Bounds the quadratic cost. */
export const MAX_LINEAGE_SOURCES = 20;

/**
 * Source lineage at report time: what each page declares (canonical URL), which other report
 * sources it links to, and pairs that show a possible-shared-origin signal (same registered
 * domain, canonical declaration, direct link, attribution statement, identical wording).
 *
 * These are observations. A signal never establishes editorial dependence, and the absence of
 * signals never establishes independence. Copying direction and original authorship are not
 * inferred. Signals come from the same `detectDependenceSignals` the evidence policy uses to
 * withhold corroboration credit, so Trace and verdicts read the same facts.
 */
export function buildSourceLineage(
  sources: EvidenceSource[],
  snapshotsBySourceId: Map<string, string> | Record<string, string>,
  quotesBySourceId: Map<string, string> = new Map(),
): SourceLineageAnalysis {
  const snap = (id: string) =>
    snapshotsBySourceId instanceof Map ? snapshotsBySourceId.get(id) : snapshotsBySourceId[id];
  const considered = sources.slice(0, MAX_LINEAGE_SOURCES);
  const limitations: string[] = [
    'Signals show that independence could not be established; they do not show dependence, copying direction or ownership.',
    'Different domains do not establish independence.',
  ];
  if (sources.length > MAX_LINEAGE_SOURCES) {
    limitations.push(
      `Only the first ${MAX_LINEAGE_SOURCES} of ${sources.length} sources were compared for shared-origin signals.`,
    );
  }
  const pageMetadataAvailable = considered.some((s) => s.pageMetadata !== undefined);
  if (!pageMetadataAvailable) {
    limitations.push(
      'Page metadata (canonical URLs and links) was not available for these sources.',
    );
  }

  const byLink = new Map(considered.map((s) => [normalizeLinkTarget(s.url), s.id]));
  const perSource = considered.map((s) => {
    const links = new Set<string>();
    for (const l of s.pageMetadata?.outboundLinkUrls ?? []) {
      const target = byLink.get(normalizeLinkTarget(l));
      if (target && target !== s.id) links.add(target);
    }
    const canonical = s.pageMetadata?.canonicalUrl;
    return {
      sourceId: s.id,
      registeredDomain: getRegisteredDomain(s.url).slice(0, 253),
      ...(canonical ? { canonicalUrlDeclared: canonical.slice(0, 2048) } : {}),
      linksToSourceIds: [...links].slice(0, 50),
    };
  });

  const shingleCache = new Map<string, Set<string>>();
  const pairs: SourceLineageAnalysis['pairs'] = [];
  const attributions: SourceLineageAnalysis['attributions'] = [];
  let snapshotsCompared = 0;
  for (let i = 0; i < considered.length; i++) {
    for (let j = i + 1; j < considered.length; j++) {
      const a = considered[i]!;
      const b = considered[j]!;
      const sa = snap(a.id);
      const sb = snap(b.id);
      if (sa && sb) snapshotsCompared++;
      const signals = detectDependenceSignals(
        { source: a, snapshot: sa, quote: quotesBySourceId.get(a.id) },
        { source: b, snapshot: sb, quote: quotesBySourceId.get(b.id) },
        shingleCache,
      );
      if (signals.length === 0) continue;
      const unique = new Map(signals.map((s) => [`${s.kind}:${s.detail}`, s]));
      const ids = [a.id, b.id].sort() as [string, string];
      pairs.push({
        sourceIds: ids,
        signals: [...unique.values()]
          .slice(0, 10)
          .map((s) => ({ kind: s.kind, detail: s.detail.slice(0, 300) })),
      });
      // Direction of an attribution statement: re-run the check with one snapshot at a time.
      if (signals.some((s) => s.kind === 'ATTRIBUTION_STATEMENT')) {
        for (const [from, to, text] of [
          [a, b, sa],
          [b, a, sb],
        ] as const) {
          if (!text) continue;
          const directed = detectDependenceSignals(
            { source: from, snapshot: text },
            { source: to },
          );
          if (directed.some((s) => s.kind === 'ATTRIBUTION_STATEMENT')) {
            attributions.push({ fromSourceId: from.id, toSourceId: to.id });
          }
        }
      }
    }
  }

  return SourceLineageAnalysisSchema.parse({
    version: 'lineage/1',
    sources: perSource,
    pairs: pairs.slice(0, 300),
    attributions: attributions.slice(0, 300),
    coverage: { pageMetadataAvailable, snapshotsCompared, limitations },
  });
}
