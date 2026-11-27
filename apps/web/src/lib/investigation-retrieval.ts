import crypto from 'node:crypto';
import { createRepositories } from '@ghostwriter/db';
import type {
  InvestigationResponse,
  FrontendSourceSummary,
  FrontendVerifiedCitation,
} from './api-types';
import { getDatabaseClient } from './db-client';
import { getDemoInvestigationById } from './demo-gallery';

export type InvestigationRetrievalOutcome =
  | { status: 'SUCCESS'; investigation: InvestigationResponse; isPublicDemo: boolean }
  | { status: 'UNAUTHORIZED'; message: string }
  | { status: 'FORBIDDEN'; message: string }
  | { status: 'NOT_FOUND'; message: string };

/**
 * Retrieves an investigation by its unique ID with explicit private report authorization.
 * Safe public boundary:
 * - Serves pre-computed demonstration records publicly when ID matches a demo fixture.
 * - Enforces access token verification against SHA-256 hash stored in database metadata for private reports.
 * - Never enumerates private investigations or discloses raw snapshot contents.
 */
export async function getStoredInvestigation(
  id: string,
  authOptions?: { accessToken?: string },
): Promise<InvestigationRetrievalOutcome> {
  // 1. Check demonstration gallery first (public access)
  const demo = getDemoInvestigationById(id);
  if (demo) {
    return { status: 'SUCCESS', investigation: demo, isPublicDemo: true };
  }

  // 2. Check PostgreSQL database client
  const dbClient = getDatabaseClient();
  if (!dbClient) {
    return { status: 'NOT_FOUND', message: `Investigation with ID "${id}" was not found.` };
  }

  try {
    const repos = createRepositories(dbClient);
    const investigation = await repos.investigations.findInvestigationById(id);
    if (!investigation) {
      return { status: 'NOT_FOUND', message: `Investigation with ID "${id}" was not found.` };
    }

    // 3. Authorization check for private investigation
    // Deny retrieval of database investigations without a valid accessTokenHash.
    // Legacy records or untokenized records must NEVER be treated as public.
    const storedTokenHash = investigation.metadata?.['accessTokenHash'];
    if (typeof storedTokenHash !== 'string' || !/^[0-9a-fA-F]{64}$/.test(storedTokenHash.trim())) {
      return {
        status: 'FORBIDDEN',
        message:
          'This investigation record lacks a valid authorization hash and cannot be retrieved.',
      };
    }

    const providedToken = authOptions?.accessToken?.trim();
    if (!providedToken) {
      return {
        status: 'UNAUTHORIZED',
        message: 'An access token is required to view this private investigation.',
      };
    }

    const candidateHash = crypto.createHash('sha256').update(providedToken).digest('hex');
    const expectedBuffer = Buffer.from(storedTokenHash.trim(), 'hex');
    const candidateBuffer = Buffer.from(candidateHash, 'hex');

    const isMatch =
      expectedBuffer.length === candidateBuffer.length &&
      crypto.timingSafeEqual(expectedBuffer, candidateBuffer);

    if (!isMatch) {
      return {
        status: 'FORBIDDEN',
        message: 'Invalid access token for this private investigation.',
      };
    }

    const [claims, sources, citations, runs] = await Promise.all([
      repos.documentsAndClaims.findClaimsByInvestigationId(id),
      repos.evidence.findSourcesByInvestigationId(id),
      repos.verifications.findCitationsByInvestigationId(id),
      repos.pipelineRuns.findRunsByInvestigationId(id),
    ]);

    // Retrieve evidence spans for each source
    const spansBySourceId = new Map<
      string,
      Array<{
        id: string;
        exactText: string;
        startOffset: number;
        endOffset: number;
        spanHashSha256: string;
      }>
    >();
    await Promise.all(
      sources.map(async (s) => {
        const spans = await repos.evidence.findEvidenceSpansBySourceId(s.id);
        spansBySourceId.set(
          s.id,
          spans.map((sp) => ({
            id: sp.id,
            exactText: sp.exactText,
            startOffset: sp.startOffset,
            endOffset: sp.endOffset,
            spanHashSha256: sp.spanHashSha256,
          })),
        );
      }),
    );

    const latestRun = runs[runs.length - 1];

    // Format frontend-safe sources (strictly omitting raw snapshot contents)
    const frontendSources: FrontendSourceSummary[] = sources.map((s) => ({
      id: s.id,
      url: s.url,
      title: s.title,
      trustTier: s.trustTier ?? 'UNKNOWN_UNVERIFIED',
      snapshotHashSha256: s.snapshotHashSha256 ?? '',
      retrievedAt: s.retrievedAt,
      evaluationStatus: 'EVALUATED',
    }));

    // Format verified citations
    const frontendCitations: FrontendVerifiedCitation[] = [];
    for (const cit of citations) {
      if (
        cit.verificationStatus !== 'EXACT_MATCH_VERIFIED' &&
        cit.verificationStatus !== 'NORMALIZED_MATCH_VERIFIED'
      ) {
        continue;
      }

      const source = sources.find((s) => s.id === cit.sourceId);
      const spans = spansBySourceId.get(cit.sourceId) ?? [];
      const span = spans.find((sp) => sp.id === cit.evidenceSpanId);

      if (source && span) {
        frontendCitations.push({
          id: cit.id,
          claimId: cit.claimId,
          sourceId: cit.sourceId,
          sourceUrl: source.url,
          sourceTitle: source.title,
          quotation: span.exactText,
          offsets: {
            startOffset: span.startOffset,
            endOffset: span.endOffset,
          },
          spanHashSha256: span.spanHashSha256,
          verificationStatus: cit.verificationStatus,
        });
      }
    }

    let durationMs = 0;
    if (latestRun?.createdAt && latestRun?.updatedAt) {
      durationMs = Math.max(
        0,
        new Date(latestRun.updatedAt).getTime() - new Date(latestRun.createdAt).getTime(),
      );
    }
    const isCompleted = investigation.status === 'COMPLETED';

    return {
      status: 'SUCCESS',
      investigation: {
        schemaVersion: '2.0.0',
        requestId: `retrieved-${investigation.id}`,
        investigationId: investigation.id,
        status: isCompleted
          ? frontendCitations.length > 0
            ? 'COMPLETED'
            : 'INSUFFICIENT_EVIDENCE'
          : 'FAILED',
        submittedText: investigation.targetClaimOrEvent,
        generatedAt: investigation.createdAt,
        durationMs,
        modelProvenance: {
          requestedModel: (investigation.metadata['model'] as string) ?? 'gemini-3.1-flash-lite',
          actualModel: (investigation.metadata['model'] as string) ?? 'gemini-3.1-flash-lite',
        },
        summary:
          (investigation.metadata['summary'] as string) ??
          `Investigation record retrieved from database for: "${investigation.targetClaimOrEvent}".`,
        claims: claims.map((c) => ({
          id: c.id,
          claimText: c.claimText,
          factualStatus: c.factualStatus ?? 'UNVERIFIABLE',
          framingStatus: c.framingStatus ?? 'UNDETERMINED',
          contextNotes: c.contextNotes,
          hasEvaluatedEvidence: true,
        })),
        sources: frontendSources,
        citations: frontendCitations,
        statementFraming: investigation.statementFraming ?? undefined,
        hasSufficientEvidence: frontendCitations.length > 0,
        persisted: true,
        persistenceStatus: 'PERSISTED',
      },
      isPublicDemo: false,
    };
  } catch (err) {
    console.error('Failed to retrieve investigation from database:', err);
    return {
      status: 'NOT_FOUND',
      message: `Investigation with ID "${id}" could not be retrieved.`,
    };
  }
}
