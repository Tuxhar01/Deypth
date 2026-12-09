'use client';

import React, { useEffect, useState } from 'react';

export interface InvestigationProgressProps {
  startedAt: number;
  onAbort?: () => void;
}

export function InvestigationProgress({ startedAt, onAbort }: InvestigationProgressProps) {
  const [elapsedSeconds, setElapsedSeconds] = useState(() =>
    Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
  );

  useEffect(() => {
    const updateElapsed = () => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    };

    updateElapsed();
    const interval = setInterval(updateElapsed, 1000);
    return () => clearInterval(interval);
  }, [startedAt]);

  const isNearingDeadline = elapsedSeconds >= 95;

  return (
    <section
      aria-live="polite"
      aria-labelledby="progress-heading"
      className="progress-card"
      role="status"
    >
      <div className="progress-header">
        <div className="progress-title-wrap">
          <div className="progress-pulse-dot" aria-hidden="true" />
          <h2 id="progress-heading" className="progress-title">
            Investigation in Progress
          </h2>
        </div>
        <div className="progress-timer" aria-label={`Elapsed time: ${elapsedSeconds} seconds`}>
          <span className="timer-label">Elapsed:</span>
          <span className="timer-digits">{`${elapsedSeconds}s`}</span>
        </div>
      </div>

      <p className="progress-description">
        Executing multi-source investigation pipeline. This synchronous process discovers
        independent web sources, captures SHA-256 fingerprinted HTTPS snapshots, evaluates context
        gaps with AI, and deterministically verifies quotation spans against snapshot hashes.
      </p>

      <div className="pipeline-steps-disclosure" aria-label="Investigation execution phases">
        <div className="phase-pill">1. Identifying claims</div>
        <div className="phase-arrow" aria-hidden="true">
          →
        </div>
        <div className="phase-pill">2. Finding relevant sources</div>
        <div className="phase-arrow" aria-hidden="true">
          →
        </div>
        <div className="phase-pill">3. Checking evidence</div>
        <div className="phase-arrow" aria-hidden="true">
          →
        </div>
        <div className="phase-pill">4. Examining missing context</div>
        <div className="phase-arrow" aria-hidden="true">
          →
        </div>
        <div className="phase-pill">5. Preparing findings</div>
      </div>

      <div className="progress-notice-box">
        <p className="notice-text">
          <strong>Investigation Execution:</strong> Verification duration varies depending on the
          number of atomic claims, external source response times, and model analysis pacing.
          Progress stages above represent actual architectural pipeline phases, not an artificial
          timer.
        </p>

        {isNearingDeadline && (
          <p className="deadline-warning" role="alert">
            Investigation has taken over 95 seconds. The server-side execution deadline is 115
            seconds. If upstream providers experience latency spikes, the request may time out with
            an explicit notice.
          </p>
        )}
      </div>

      {onAbort && (
        <div className="progress-actions">
          <button
            type="button"
            onClick={onAbort}
            className="btn btn-secondary btn-cancel"
            aria-label="Cancel waiting for this investigation in your browser"
          >
            Cancel Waiting
          </button>
          <span className="cancel-disclaimer">
            Note: Canceling aborts waiting in this browser session; server-side upstream requests
            may complete independently.
          </span>
        </div>
      )}
    </section>
  );
}
