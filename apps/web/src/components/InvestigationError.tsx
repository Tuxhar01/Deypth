'use client';

import React from 'react';
import { ERROR_CODE_META } from '../lib/status-labels';

export interface InvestigationErrorProps {
  error: string;
  message: string;
  requestId?: string;
  details?: unknown;
  isNetworkError?: boolean;
  isAborted?: boolean;
  onRetry?: () => void;
  onReset: () => void;
  onConfigureKey?: () => void;
}

export function InvestigationError({
  error,
  message,
  requestId,
  details,
  isNetworkError,
  isAborted,
  onRetry,
  onReset,
  onConfigureKey,
}: InvestigationErrorProps) {
  const meta = ERROR_CODE_META[error];

  let title = meta?.title ?? 'Investigation Encountered an Error';
  let explanation = meta?.explanation ?? message;
  const isRetryable = isAborted ? false : isNetworkError ? true : (meta?.retryable ?? true);

  if (isAborted) {
    title = 'Investigation Cancelled';
    explanation = 'Waiting for this investigation was cancelled in your browser.';
  } else if (isNetworkError) {
    title = 'Network Connection Failure';
    explanation =
      'Could not establish a connection to the Deypth API. Please verify the web server is running and check your network connection.';
  }

  return (
    <section aria-labelledby="error-heading" className="error-card" role="alert">
      <div className="error-header">
        <div className="error-badge">
          {isAborted ? 'Cancelled' : isNetworkError ? 'Network Error' : error || 'Error'}
        </div>
        <h2 id="error-heading" className="error-title">
          {title}
        </h2>
      </div>

      <p className="error-explanation">{explanation}</p>

      {message && message !== explanation && (
        <div className="error-details-box">
          <span className="details-label">Server message:</span>
          <code className="details-code">{message}</code>
        </div>
      )}

      {error === 'CONFIGURATION_ERROR' && (
        <div className="configuration-guide-box">
          <p className="guide-title">Local Setup Troubleshooting:</p>
          <p className="guide-text">
            Ensure your API keys (e.g. <code>GEMINI_API_KEY</code> and <code>TAVILY_API_KEY</code>)
            are defined in <code>apps/web/.env.local</code>. Next.js loads environment variables
            from the application directory during local execution.
          </p>
        </div>
      )}

      {requestId && (
        <div className="request-id-row">
          <span className="request-id-label">Request Trace ID:</span>
          <code className="request-id-value">{requestId}</code>
        </div>
      )}

      {Boolean(details && typeof details === 'object') && (
        <details className="technical-error-details">
          <summary className="details-summary">Technical diagnostic details</summary>
          <pre className="details-pre">{JSON.stringify(details, null, 2)}</pre>
        </details>
      )}

      <div className="error-actions">
        {error === 'DEMO_ACCESS_REQUIRED' && onConfigureKey && (
          <button
            type="button"
            onClick={onConfigureKey}
            className="btn btn-primary btn-update-key"
            aria-label="Update demonstration access key"
          >
            Update Demo Key
          </button>
        )}
        {isRetryable && onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className={`btn ${error === 'DEMO_ACCESS_REQUIRED' && onConfigureKey ? 'btn-secondary' : 'btn-primary'} btn-retry`}
            aria-label="Retry this investigation"
          >
            Retry Investigation
          </button>
        )}
        <button
          type="button"
          onClick={onReset}
          className="btn btn-secondary btn-new"
          aria-label="Return to input and enter a new claim"
        >
          Investigate Another Claim
        </button>
      </div>
    </section>
  );
}
