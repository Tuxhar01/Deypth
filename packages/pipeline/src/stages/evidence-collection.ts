import type {
  EvidenceCollectionInput,
  EvidenceCollectionOutput,
  EvidenceSource,
  IEvidenceCollector,
  PipelineError,
} from '@ghostwriter/core';
import type { IContentFetchProvider } from '@ghostwriter/providers';

export function normalizeUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const protocol = parsed.protocol.toLowerCase();
    const host = parsed.hostname.toLowerCase();
    let pathname = parsed.pathname;
    if (pathname.length > 1 && pathname.endsWith('/')) {
      pathname = pathname.slice(0, -1);
    }
    return `${protocol}//${host}${parsed.port ? ':' + parsed.port : ''}${pathname}${parsed.search}`;
  } catch {
    return rawUrl.trim();
  }
}

export class EvidenceCollectionStage implements IEvidenceCollector {
  public snapshotsBySourceId = new Map<string, string>();

  constructor(private fetchProvider: IContentFetchProvider) {}

  async executeStage(input: EvidenceCollectionInput): Promise<EvidenceCollectionOutput> {
    const sources: EvidenceSource[] = [];
    const errors: PipelineError[] = [];

    // Map normalized candidate URL to set of claim IDs that requested it
    const claimIdsByNormUrl = new Map<string, Set<string>>();
    const contextualUrls = new Set<string>();
    if (input.candidates) {
      for (const cand of input.candidates) {
        const norm = normalizeUrl(cand.candidateUrl);
        if (cand.claimId) {
          if (!claimIdsByNormUrl.has(norm)) {
            claimIdsByNormUrl.set(norm, new Set());
          }
          claimIdsByNormUrl.get(norm)!.add(cand.claimId);
        }
        if (cand.isContextual) {
          contextualUrls.add(norm);
        }
      }
    }

    // Deduplicate candidate URLs based on normalized URL, retaining first original URL
    const uniqueNormMap = new Map<string, string>();
    for (const url of input.candidateUrls) {
      const norm = normalizeUrl(url);
      if (!uniqueNormMap.has(norm)) {
        uniqueNormMap.set(norm, url);
      }
    }
    const uniqueUrls = Array.from(uniqueNormMap.values());

    const timeout = input.timeoutMs ?? 10000;

    await Promise.all(
      uniqueUrls.map(async (url) => {
        try {
          const fetched = await this.fetchProvider.fetchUrl(url, timeout);
          const sourceId = crypto.randomUUID();

          // Extract title if present in text, or derive from URL
          let title = url;
          const firstLine = fetched.body.split('\n')[0]?.trim();
          if (firstLine && firstLine.length > 5 && firstLine.length < 120) {
            title = firstLine;
          }

          const norm = normalizeUrl(fetched.url);
          const discoveredForClaimIds = Array.from(claimIdsByNormUrl.get(norm) ?? []);
          const isContextual = contextualUrls.has(norm);

          const source: EvidenceSource = {
            id: sourceId,
            url: fetched.url,
            title,
            retrievedAt: fetched.retrievedAt,
            snapshotHashSha256: fetched.sha256,
            origin: 'EXTERNAL_UNTRUSTED',
            trustTier: 'UNKNOWN_UNVERIFIED',
            discoveredForClaimIds,
            isContextual,
          };

          sources.push(source);
          this.snapshotsBySourceId.set(sourceId, fetched.body);
        } catch (err: unknown) {
          errors.push({
            stage: 'EVIDENCE_COLLECTION',
            errorCode: 'FETCH_FAILED',
            errorMessage: err instanceof Error ? err.message : String(err),
            isRetryable: false,
            occurredAt: new Date().toISOString(),
            contextDetails: { url },
          });
        }
      }),
    );

    return { sources, errors };
  }

  async collectEvidence(urls: string[]): Promise<EvidenceSource[]> {
    const res = await this.executeStage({ candidateUrls: urls, timeoutMs: 15000 });
    return res.sources;
  }
}
