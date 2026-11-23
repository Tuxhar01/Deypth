import type {
  EvidenceCollectionInput,
  EvidenceCollectionOutput,
  EvidenceSource,
  IEvidenceCollector,
  PipelineError,
} from '@ghostwriter/core';
import type { IContentFetchProvider } from '@ghostwriter/providers';

export class EvidenceCollectionStage implements IEvidenceCollector {
  public snapshotsBySourceId = new Map<string, string>();

  constructor(private fetchProvider: IContentFetchProvider) {}

  async executeStage(input: EvidenceCollectionInput): Promise<EvidenceCollectionOutput> {
    const sources: EvidenceSource[] = [];
    const errors: PipelineError[] = [];
    const uniqueUrls = Array.from(new Set(input.candidateUrls));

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

          const source: EvidenceSource = {
            id: sourceId,
            url: fetched.url,
            title,
            retrievedAt: fetched.retrievedAt,
            snapshotHashSha256: fetched.sha256,
            origin: 'EXTERNAL_UNTRUSTED',
            trustTier: 'UNKNOWN_UNVERIFIED',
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
