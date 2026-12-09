'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ChallengeLimits, ChallengeResult, SourceTrustTier } from '@ghostwriter/core';
import type { FrontendClaimResult } from '../../lib/api-types';
import { CHALLENGE_OUTCOME_LABEL, RELATION_LABEL, challengeLines } from '../../lib/analysis-format';
import { SOURCE_TRUST_TIER_META, humanizeEnumCode } from '../../lib/status-labels';
import styles from './report.module.css';

export interface ChallengeSummary {
  challengeId: string;
  targetClaimId: string;
  mode: string;
  createdAt: string;
  state: string;
  errorCode: string | null;
  outcome: string | null;
  summary?: string;
  integrityFailure?: string;
}

export interface ChallengePolicy {
  limits: ChallengeLimits;
  reservedModelRequests: number;
  attemptsPerChallenge: { min: number; max: number };
  dailyAttemptsUsed: number;
  dailyAttemptLimit: number;
  note: string;
}

interface Props {
  investigationId: string | null;
  claims: FrontendClaimResult[];
  challenges: ChallengeSummary[];
  policy: ChallengePolicy | null;
  initialClaimId?: string | null;
  onChanged: () => void;
  onOpenClaim?: (claimId: string) => void;
  onOpenInTrace?: (refId: string) => void;
}

const ACTIVE = new Set(['QUEUED', 'RUNNING']);
const MODES: Array<{ id: string; label: string; help: string }> = [
  {
    id: 'COUNTEREVIDENCE',
    label: 'Find opposing evidence',
    help: 'Search for evidence that contradicts or weakens the claim, including neutral and primary-record queries.',
  },
  {
    id: 'SCOPE_QUALIFICATION',
    label: 'Check scope and qualifications',
    help: 'Test definitions, scope boundaries, and qualifying conditions.',
  },
  {
    id: 'ALTERNATIVE_EXPLANATION',
    label: 'Explore alternative explanations',
    help: 'Test alternative hypotheses as searches only; none is treated as established without verified evidence.',
  },
];

/** Challenge: a user-started, bounded counterevidence investigation of one claim. */
export function ChallengePanel({
  investigationId,
  claims,
  challenges,
  policy,
  initialClaimId,
  onChanged,
  onOpenClaim,
  onOpenInTrace,
}: Props) {
  const [claimId, setClaimId] = useState(initialClaimId ?? claims[0]?.id ?? '');
  const [mode, setMode] = useState('COUNTEREVIDENCE');
  const [message, setMessage] = useState<string | null>(null);
  const [open, setOpen] = useState<ChallengeResult | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const keyRef = useRef<string | null>(null);
  const startingRef = useRef(false);

  useEffect(() => {
    if (initialClaimId) setClaimId(initialClaimId);
  }, [initialClaimId]);

  const anyActive = challenges.some((c) => ACTIVE.has(c.state));
  useEffect(() => {
    if (!anyActive) return;
    const t = setInterval(onChanged, 4000);
    return () => clearInterval(t);
  }, [anyActive, onChanged]);

  const start = useCallback(async () => {
    if (!investigationId || !claimId || startingRef.current) return;
    startingRef.current = true;
    setIsStarting(true);
    keyRef.current ??= crypto.randomUUID();
    try {
      const res = await fetch(`/api/workspace/investigations/${investigationId}/challenges`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': keyRef.current },
        body: JSON.stringify({ claimId, mode, target: 'CLAIM' }),
      });
      const body = (await res.json().catch(() => null)) as { message?: string } | null;
      if (res.status === 202 || res.status === 200) {
        keyRef.current = null;
        setMessage('Challenge started. The original result will not change.');
        onChanged();
      } else {
        setMessage(body?.message ?? 'The Challenge could not be started.');
      }
    } finally {
      startingRef.current = false;
      setIsStarting(false);
    }
  }, [investigationId, claimId, mode, onChanged]);

  const cancel = async (id: string) => {
    await fetch(`/api/workspace/investigations/${id}/cancel`, {
      method: 'POST',
      credentials: 'same-origin',
    });
    onChanged();
  };

  const view = async (id: string) => {
    const res = await fetch(`/api/workspace/challenges/${id}`, { credentials: 'same-origin' });
    const body = (await res.json().catch(() => null)) as {
      result?: ChallengeResult | null;
      message?: string;
    } | null;
    if (res.ok && body?.result) setOpen(body.result);
    else setMessage(body?.message ?? 'The Challenge result is not available.');
  };

  if (!investigationId) {
    return (
      <p className={styles.muted}>
        Challenge is available for investigations saved in your private workspace. It uses your
        daily allowance and runs as a background job.
      </p>
    );
  }
  const claimText = (id: string) => claims.find((c) => c.id === id)?.claimText ?? id;
  const exhausted = policy ? policy.dailyAttemptsUsed >= policy.dailyAttemptLimit : false;

  return (
    <div>
      <section className={styles.card} aria-labelledby="challenge-start">
        <h3 id="challenge-start" className="section-title">
          Start a Challenge
        </h3>
        <label htmlFor="challenge-claim">Claim to challenge</label>
        <select
          id="challenge-claim"
          value={claimId}
          onChange={(e) => setClaimId(e.target.value)}
          style={{ width: '100%' }}
        >
          {claims.map((c) => (
            <option key={c.id} value={c.id}>
              {c.claimText.slice(0, 140)} ({humanizeEnumCode(c.factualStatus)})
            </option>
          ))}
        </select>
        <fieldset style={{ border: 'none', padding: 0, margin: '0.85rem 0' }}>
          <legend style={{ fontWeight: 600, marginBottom: '0.25rem' }}>What to test</legend>
          <div className="challenge-mode-grid">
            {MODES.map((m) => {
              const active = mode === m.id;
              return (
                <label
                  key={m.id}
                  className={`challenge-mode-card${active ? ' challenge-mode-card-active' : ''}`}
                >
                  <span className="challenge-mode-title">
                    <input
                      type="radio"
                      name="challenge-mode"
                      value={m.id}
                      checked={active}
                      onChange={() => setMode(m.id)}
                    />
                    <span>{m.label}</span>
                  </span>
                  <span className="challenge-mode-help">{m.help}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
        {policy && (
          <div
            className="discovery-box"
            role="note"
            style={{ marginTop: 0, marginBottom: '0.85rem' }}
          >
            <p style={{ margin: '0 0 0.45rem' }}>
              <strong>Allowance check:</strong> Starting a Challenge uses 1 daily allowance (
              {policy.dailyAttemptsUsed} of {policy.dailyAttemptLimit} used). Original results are
              never overwritten.
            </p>
            <details>
              <summary className={styles.disclosureSummary}>Technical request limits</summary>
              <p className={styles.muted} style={{ marginTop: '0.35rem', marginBottom: 0 }}>
                Up to {policy.attemptsPerChallenge.max} attempt(s) on retry,{' '}
                {policy.limits.maxQueries} searches across {policy.limits.maxRounds} rounds,{' '}
                {policy.limits.maxCandidateUrls} candidate pages, {policy.limits.maxNewSnapshots}{' '}
                new fetches, {policy.limits.maxComparisons} comparisons, and{' '}
                {policy.reservedModelRequests} reserved model requests. {policy.note}
              </p>
            </details>
          </div>
        )}
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void start()}
          disabled={!claimId || exhausted || isStarting}
        >
          {isStarting ? 'Starting…' : 'Start Challenge'}
        </button>
        {exhausted && <p className={styles.muted}>Your daily allowance is used up.</p>}
        {message && <p role="status">{message}</p>}
      </section>

      <h3 className="section-title">Challenges of this investigation</h3>
      {challenges.length === 0 && <p className="empty-state-box">No Challenge has been run.</p>}
      <ul className={styles.list}>
        {challenges.map((c) => (
          <li key={c.challengeId} className={styles.card}>
            <p>
              <strong>
                {c.outcome
                  ? (CHALLENGE_OUTCOME_LABEL[c.outcome as ChallengeResult['outcome']] ?? c.outcome)
                  : c.state.toLowerCase()}
              </strong>{' '}
              <span className={styles.pill}>{c.mode.replace(/_/g, ' ').toLowerCase()}</span>
              {c.errorCode ? <span className={styles.pill}>{c.errorCode}</span> : null}
              {c.integrityFailure ? (
                <span className={styles.pill}>integrity check failed</span>
              ) : null}
            </p>
            <p className={styles.muted}>
              Claim:{' '}
              <button
                type="button"
                className={styles.listButton}
                onClick={() => onOpenClaim?.(c.targetClaimId)}
              >
                {claimText(c.targetClaimId).slice(0, 160)}
              </button>
            </p>
            {c.summary && <p>{c.summary}</p>}
            {ACTIVE.has(c.state) && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void cancel(c.challengeId)}
              >
                Cancel
              </button>
            )}
            {c.outcome && !c.integrityFailure && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void view(c.challengeId)}
              >
                View result
              </button>
            )}
            {c.outcome && onOpenInTrace && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onOpenInTrace(c.challengeId)}
              >
                Open in Trace
              </button>
            )}
          </li>
        ))}
      </ul>

      {open && <ChallengeResultView result={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

export function ChallengeResultView({
  result,
  onClose,
}: {
  result: ChallengeResult;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <section className={styles.card} aria-labelledby="challenge-result-heading">
      <h3 id="challenge-result-heading" className="section-title">
        {CHALLENGE_OUTCOME_LABEL[result.outcome]}
      </h3>
      <p>{result.summary}</p>
      <p>
        Original assessment (unchanged):{' '}
        <strong>{humanizeEnumCode(result.originalAssessment.factualStatus)}</strong>. Evidence
        policy over the original and new evidence:{' '}
        <strong>{humanizeEnumCode(result.combinedPolicyOutcome)}</strong>.
      </p>
      {result.proposedAssessment && (
        <p role="note">
          <strong>Proposed assessment:</strong>{' '}
          {humanizeEnumCode(result.proposedAssessment.factualStatus)}.{' '}
          {result.proposedAssessment.basis}
        </p>
      )}
      <h4>Sources examined</h4>
      <ul>
        {result.sources.map((s) => (
          <li key={s.sourceId}>
            {s.title}{' '}
            <span className={styles.pill}>
              {SOURCE_TRUST_TIER_META[s.trustTier as SourceTrustTier]?.label ??
                humanizeEnumCode(s.trustTier)}
            </span>
            <span className={styles.pill}>{s.eligible ? 'eligible' : 'not eligible'}</span>
            <span className={styles.pill}>
              {s.origin === 'PARENT_INVESTIGATION' ? 'reused' : 'new'}
            </span>
            : {RELATION_LABEL[s.relation]}. <span className={styles.muted}>{s.relationBasis}</span>
          </li>
        ))}
      </ul>
      {result.passages.length > 0 && <h4>Verified passages</h4>}
      {result.passages.map((p) => (
        <blockquote key={p.id} className={styles.quote}>
          “{p.quotation}”
          <footer className={styles.muted}>
            {p.stance.toLowerCase()} · verified verbatim (containment, not proof of support)
          </footer>
        </blockquote>
      ))}
      {result.alternativeExplanations.length > 0 && (
        <>
          <h4>Alternative explanations (model-inferred hypotheses)</h4>
          <ul>
            {result.alternativeExplanations.map((a) => (
              <li key={a.id}>
                {a.text}{' '}
                <span className={styles.pill}>{a.status.replace(/_/g, ' ').toLowerCase()}</span>{' '}
                <span className={styles.muted}>{a.note}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {result.unresolvedQuestions.length > 0 && (
        <>
          <h4>Unresolved</h4>
          <ul>
            {result.unresolvedQuestions.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ul>
        </>
      )}
      <h4>Searches</h4>
      <ul className={styles.muted}>
        {result.strategies.map((s) => (
          <li key={s.id}>
            Round {s.round}, {s.kind.replace(/_/g, ' ').toLowerCase()}:{' '}
            {s.status.replace(/_/g, ' ').toLowerCase()}
            {s.status === 'RUN' ? ` (${s.resultsReturned} results, ${s.candidatesKept} kept)` : ''}
          </li>
        ))}
      </ul>
      <p className={styles.muted}>
        {result.coverage.complete ? 'Completed within its limits.' : 'Incomplete.'}{' '}
        {result.resources.modelRequests} model request(s) of{' '}
        {result.resources.reservedModelRequests} reserved, {result.resources.searchRequests} search
        request(s), {result.resources.fetches} fetch(es).{' '}
        {result.uncertainty.map((u) => u.message).join(' ')}
      </p>
      <div className={styles.actionBar}>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => {
            void navigator.clipboard
              ?.writeText(challengeLines(result).join('\n'))
              .then(() => setCopied(true))
              .catch(() => undefined);
          }}
        >
          {copied ? 'Copied' : 'Copy Challenge result'}
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
          Close
        </button>
      </div>
    </section>
  );
}
