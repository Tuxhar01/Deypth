'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { buildTraceGraph, type LensAnalysis, type TraceGraph } from '@ghostwriter/core';
import type { InvestigationResponse } from '../../lib/api-types';
import { ClaimAssessmentCard } from '../ClaimAssessmentCard';
import { EvidenceCitationCard } from '../EvidenceCitationCard';
import { InvestigationSummary } from '../InvestigationSummary';
import { SourceCard } from '../SourceCard';
import { ChallengePanel, type ChallengePolicy, type ChallengeSummary } from './ChallengePanel';
import { LensPanel } from './LensPanel';
import { TraceView } from './TraceView';
import styles from './report.module.css';

type Tab = 'overview' | 'claims' | 'lens' | 'challenge' | 'trace' | 'sources';

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'claims', label: 'Claims' },
  { id: 'lens', label: 'Lens' },
  { id: 'challenge', label: 'Challenge' },
  { id: 'trace', label: 'Trace' },
  { id: 'sources', label: 'Sources and evidence' },
];

export interface WorkspaceReportAnalysis {
  lens: LensAnalysis;
  lensSource: 'STORED' | 'DERIVED_ON_READ';
  trace: TraceGraph;
  challenges: ChallengeSummary[];
  challengePolicy: ChallengePolicy;
}

interface Props {
  response: InvestigationResponse;
  onReset: () => void;
  /** Set for owned workspace reports: enables Challenge and the server-built analysis. */
  workspaceInvestigationId?: string | null;
  /** Preloaded or cached server analysis to avoid a redundant round-trip on open. */
  initialAnalysis?: WorkspaceReportAnalysis | null;
  /** Called when analysis is refreshed (e.g., after a Challenge updates) so parent cache stays fresh. */
  onAnalysisLoaded?: (analysis: WorkspaceReportAnalysis) => void;
}

/**
 * One report, several views over the same case: Overview (the existing report), Claims, Lens,
 * Challenge, Trace and Sources. Views link to each other (a finding opens its passages in Trace, a
 * claim opens its relationships, a Challenge links to its claim). Nothing here is fabricated to
 * fill a view: empty views say why they are empty.
 */
export function ReportExperience({
  response,
  onReset,
  workspaceInvestigationId,
  initialAnalysis = null,
  onAnalysisLoaded,
}: Props) {
  const [tab, setTab] = useState<Tab>('overview');
  const [focus, setFocus] = useState<string | null>(null);
  const [challengeClaim, setChallengeClaim] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<WorkspaceReportAnalysis | null>(initialAnalysis);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  useEffect(() => {
    setAnalysis(initialAnalysis);
    setAnalysisError(null);
  }, [initialAnalysis, workspaceInvestigationId]);

  const loadAnalysis = useCallback(async () => {
    if (!workspaceInvestigationId) return;
    const res = await fetch(`/api/workspace/investigations/${workspaceInvestigationId}/analysis`, {
      credentials: 'same-origin',
    });
    const body = (await res.json().catch(() => null)) as
      (WorkspaceReportAnalysis & { message?: string }) | null;
    if (res.ok && body) {
      setAnalysis(body);
      setAnalysisError(null);
      onAnalysisLoaded?.(body);
    } else {
      setAnalysisError(body?.message ?? 'The analysis could not be loaded.');
    }
  }, [workspaceInvestigationId, onAnalysisLoaded]);

  useEffect(() => {
    if (initialAnalysis) return;
    void loadAnalysis();
  }, [initialAnalysis, loadAnalysis]);

  const lens = analysis?.lens ?? response.lens ?? null;
  const trace = useMemo<TraceGraph>(
    () =>
      analysis?.trace ??
      buildTraceGraph({ ...response, ...(response.lens ? { lens: response.lens } : {}) }, []),
    [analysis, response],
  );
  const sourceTitle = (id: string) =>
    response.sources.find((s) => s.id === id)?.title ?? 'Unknown source';
  const openInTrace = (refId: string) => {
    setFocus(refId);
    setTab('trace');
  };

  const lensFindingsCount = lens?.findings.filter((f) => f.status === 'ESTABLISHED').length ?? 0;
  const lensQuestionsCount =
    lens?.findings.filter((f) => f.status === 'UNRESOLVED_QUESTION').length ?? 0;
  const lensComputationsCount = lens?.computations.length ?? 0;
  const onTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const nextIdx =
      e.key === 'ArrowRight' ? (idx + 1) % TABS.length : (idx - 1 + TABS.length) % TABS.length;
    const nextTab = TABS[nextIdx]!.id;
    setTab(nextTab);
    document.getElementById(`report-tab-${nextTab}`)?.focus();
  };

  return (
    <div>
      <div role="tablist" aria-label="Report views" className={styles.tabs}>
        {TABS.map((t, idx) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`report-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`report-panel-${t.id}`}
            className={styles.tab}
            onClick={() => setTab(t.id)}
            onKeyDown={(e) => onTabKeyDown(e, idx)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {analysisError && <p role="alert">{analysisError}</p>}

      <div
        role="tabpanel"
        id={`report-panel-${tab}`}
        aria-labelledby={`report-tab-${tab}`}
        className={styles.panel}
      >
        {tab === 'overview' && (
          <InvestigationSummary
            response={response}
            onReset={onReset}
            lens={lens}
            lensCounts={{
              findings: lensFindingsCount,
              questions: lensQuestionsCount,
              computations: lensComputationsCount,
            }}
            challengesCount={analysis?.challenges.length ?? 0}
            canChallenge={Boolean(workspaceInvestigationId)}
            onOpenClaims={() => setTab('claims')}
            onOpenLens={() => setTab('lens')}
            onOpenChallenge={(claimId) => {
              if (claimId) setChallengeClaim(claimId);
              setTab('challenge');
            }}
            onOpenTrace={(refId) => openInTrace(refId)}
          />
        )}

        {tab === 'claims' && (
          <div>
            {response.claims.length === 0 && (
              <p className={styles.muted}>No claims were extracted.</p>
            )}
            {response.claims.map((c, i) => (
              <div key={c.id} id={`claim-${c.id}`}>
                <ClaimAssessmentCard claim={c} index={i} />
                <p>
                  <button type="button" className="btn" onClick={() => openInTrace(c.id)}>
                    Show its evidence in Trace
                  </button>{' '}
                  {workspaceInvestigationId && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setChallengeClaim(c.id);
                        setTab('challenge');
                      }}
                    >
                      Challenge this claim
                    </button>
                  )}
                </p>
              </div>
            ))}
          </div>
        )}

        {tab === 'lens' && (
          <LensPanel
            lens={lens}
            {...(analysis?.lensSource ? { lensSource: analysis.lensSource } : {})}
            sourceTitle={sourceTitle}
            onOpenInTrace={openInTrace}
          />
        )}

        {tab === 'challenge' && (
          <ChallengePanel
            investigationId={workspaceInvestigationId ?? null}
            claims={response.claims}
            challenges={analysis?.challenges ?? []}
            policy={analysis?.challengePolicy ?? null}
            initialClaimId={challengeClaim}
            onChanged={() => void loadAnalysis()}
            onOpenClaim={(id) => {
              setTab('claims');
              setFocus(id);
            }}
            onOpenInTrace={openInTrace}
          />
        )}

        {tab === 'trace' && (
          <TraceView graph={trace} focusRefId={focus} submittedText={response.submittedText} />
        )}

        {tab === 'sources' && (
          <div>
            {response.sources.length === 0 && (
              <p className={styles.muted}>No sources were retrieved.</p>
            )}
            {response.sources.map((s, i) => {
              const findings = (lens?.findings ?? []).filter((f) =>
                f.evidence.some((e) => e.sourceId === s.id),
              );
              const pairs = (response.sourceLineage?.pairs ?? []).filter((p) =>
                p.sourceIds.includes(s.id),
              );
              const citations = response.citations.filter((c) => c.sourceId === s.id);
              return (
                <div key={s.id} className={styles.card}>
                  <SourceCard source={s} index={i} />
                  {citations.map((c, j) => (
                    <EvidenceCitationCard
                      key={c.id}
                      citation={c}
                      index={j}
                      {...(response.isDemoExample ? { isDemoExample: true } : {})}
                    />
                  ))}
                  {findings.length > 0 && (
                    <p>
                      Lens findings relying on this source:{' '}
                      {findings.map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          className={styles.listButton}
                          onClick={() => openInTrace(f.id)}
                        >
                          {f.category.replace(/_/g, ' ').toLowerCase()} (
                          {f.status === 'ESTABLISHED' ? 'finding' : 'question'})
                        </button>
                      ))}
                    </p>
                  )}
                  {pairs.map((p) => (
                    <p key={p.sourceIds.join('-')} className={styles.muted}>
                      Possible shared origin with{' '}
                      {sourceTitle(p.sourceIds.find((x) => x !== s.id) ?? '')}:{' '}
                      {p.signals.map((x) => x.detail).join(' ')} This is a signal only; it does not
                      establish dependence or independence.
                    </p>
                  ))}
                  <button type="button" className="btn" onClick={() => openInTrace(s.id)}>
                    Show what relies on this source
                  </button>
                </div>
              );
            })}
            {response.sourceLineage === undefined && (
              <p className={styles.muted}>Source lineage was not recorded for this report.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
