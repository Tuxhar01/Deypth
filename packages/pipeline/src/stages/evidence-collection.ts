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

    // 1. Map normalized candidate URLs to their associated claim IDs and contextual flags.
    // Multiple candidates might share the same candidate URL or have different ones.
    const candidateLineageMap = new Map<string, { claimIds: Set<string>; isContextual: boolean }>();

    if (input.candidates) {
      for (const cand of input.candidates) {
        const norm = normalizeUrl(cand.candidateUrl);
        if (!candidateLineageMap.has(norm)) {
          candidateLineageMap.set(norm, {
            claimIds: new Set<string>(),
            isContextual: false,
          });
        }
        const entry = candidateLineageMap.get(norm)!;
        if (cand.claimId) {
          entry.claimIds.add(cand.claimId);
        }
        if (cand.isContextual) {
          entry.isContextual = true;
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
    const uniqueCandidateUrls = Array.from(uniqueNormMap.values());

    const timeout = input.timeoutMs ?? 10000;

    // Structure to hold fetched results before final merging by resolved URL
    interface FetchedCandidateResult {
      originalCandidateUrl: string;
      fetchedUrl: string;
      normFetchedUrl: string;
      body: string;
      sha256: string;
      retrievedAt: string;
      claimIds: Set<string>;
      isContextual: boolean;
    }

    const fetchedResults: FetchedCandidateResult[] = [];

    await Promise.all(
      uniqueCandidateUrls.map(async (candUrl) => {
        try {
          const fetched = await this.fetchProvider.fetchUrl(candUrl, timeout);
          const normCand = normalizeUrl(candUrl);
          const normFetched = normalizeUrl(fetched.url);

          // Retrieve lineage from candidate URL and final URL if present
          const candLineage = candidateLineageMap.get(normCand);
          const fetchedDirectLineage = candidateLineageMap.get(normFetched);

          const combinedClaimIds = new Set<string>();
          if (candLineage) {
            for (const id of candLineage.claimIds) combinedClaimIds.add(id);
          }
          if (fetchedDirectLineage) {
            for (const id of fetchedDirectLineage.claimIds) combinedClaimIds.add(id);
          }

          const isContextual = Boolean(
            candLineage?.isContextual || fetchedDirectLineage?.isContextual,
          );

          fetchedResults.push({
            originalCandidateUrl: candUrl,
            fetchedUrl: fetched.url,
            normFetchedUrl: normFetched,
            body: fetched.body,
            sha256: fetched.sha256,
            retrievedAt: fetched.retrievedAt,
            claimIds: combinedClaimIds,
            isContextual,
          });
        } catch (err: unknown) {
          errors.push({
            stage: 'EVIDENCE_COLLECTION',
            errorCode: 'FETCH_FAILED',
            errorMessage: err instanceof Error ? err.message : String(err),
            isRetryable: false,
            occurredAt: new Date().toISOString(),
            contextDetails: { url: candUrl },
          });
        }
      }),
    );

    // 2. Merge fetched results by normalized final destination URL (normFetchedUrl)
    // When multiple candidates resolve (or redirect) to the same final resource:
    // - Merge claim IDs into one unified array
    // - Logically OR isContextual (preserving mixed atomic/contextual lineage)
    // - Create a single EvidenceSource and snapshot entry
    const mergedByFinalUrl = new Map<
      string,
      {
        sourceId: string;
        fetchedUrl: string;
        body: string;
        sha256: string;
        retrievedAt: string;
        claimIds: Set<string>;
        isContextual: boolean;
        title: string;
      }
    >();

    for (const res of fetchedResults) {
      const existing = mergedByFinalUrl.get(res.normFetchedUrl);
      if (existing) {
        for (const cid of res.claimIds) {
          existing.claimIds.add(cid);
        }
        existing.isContextual = existing.isContextual || res.isContextual;
      } else {
        const sourceId = crypto.randomUUID();
        let title = res.fetchedUrl;
        const firstLine = res.body.split('\n')[0]?.trim();
        if (firstLine && firstLine.length > 5 && firstLine.length < 120) {
          title = firstLine;
        }

        mergedByFinalUrl.set(res.normFetchedUrl, {
          sourceId,
          fetchedUrl: res.fetchedUrl,
          body: res.body,
          sha256: res.sha256,
          retrievedAt: res.retrievedAt,
          claimIds: new Set(res.claimIds),
          isContextual: res.isContextual,
          title,
        });
      }
    }

    // 3. Construct final EvidenceSource array and snapshotsBySourceId
    for (const merged of mergedByFinalUrl.values()) {
      const source: EvidenceSource = {
        id: merged.sourceId,
        url: merged.fetchedUrl,
        title: merged.title,
        retrievedAt: merged.retrievedAt,
        snapshotHashSha256: merged.sha256,
        origin: 'EXTERNAL_UNTRUSTED',
        trustTier: 'UNKNOWN_UNVERIFIED',
        discoveredForClaimIds: Array.from(merged.claimIds),
        isContextual: merged.isContextual,
      };

      sources.push(source);
      this.snapshotsBySourceId.set(merged.sourceId, merged.body);
    }

    return { sources, errors };
  }

  async collectEvidence(urls: string[]): Promise<EvidenceSource[]> {
    const res = await this.executeStage({ candidateUrls: urls, timeoutMs: 15000 });
    return res.sources;
  }
}
