'use client';

import React, { useRef, useState } from 'react';
import type { InvestigationErrorResponse, InvestigationResponse } from '../lib/api-types';
import { InvestigationResponseSchema } from '../lib/api-types';
import { ClaimInput } from './ClaimInput';
import { InvestigationError } from './InvestigationError';
import { InvestigationProgress } from './InvestigationProgress';
import { InvestigationSummary } from './InvestigationSummary';

export type WorkspaceStatus = 'idle' | 'loading' | 'success' | 'error';

export interface ActiveErrorInfo {
  error: string;
  message: string;
  requestId?: string;
  details?: unknown;
  isNetworkError?: boolean;
  isAborted?: boolean;
}

export function InvestigationWorkspace() {
  const [status, setStatus] = useState<WorkspaceStatus>('idle');
  const [submittedClaim, setSubmittedClaim] = useState<string>('');
  const [startedAt, setStartedAt] = useState<number>(0);
  const [response, setResponse] = useState<InvestigationResponse | null>(null);
  const [errorInfo, setErrorInfo] = useState<ActiveErrorInfo | null>(null);

  // Maintain active abort controller and request generation counter to prevent race conditions
  const activeAbortControllerRef = useRef<AbortController | null>(null);
  const requestCounterRef = useRef<number>(0);

  const startInvestigation = async (claimText: string) => {
    // Abort previous in-flight request if any
    if (activeAbortControllerRef.current) {
      activeAbortControllerRef.current.abort();
    }

    const abortController = new AbortController();
    activeAbortControllerRef.current = abortController;

    const currentReqNum = ++requestCounterRef.current;
    const now = Date.now();

    setSubmittedClaim(claimText);
    setStatus('loading');
    setStartedAt(now);
    setResponse(null);
    setErrorInfo(null);

    try {
      const res = await fetch('/api/investigations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ text: claimText }),
        signal: abortController.signal,
      });

      // Stale request check: if user started another investigation or aborted, ignore
      if (currentReqNum !== requestCounterRef.current) {
        return;
      }

      let json: unknown;
      try {
        json = await res.json();
      } catch {
        json = null;
      }

      if (!res.ok) {
        const errorData = (json as Partial<InvestigationErrorResponse>) || {};
        setErrorInfo({
          error: errorData.error || (res.status === 504 ? 'DEADLINE_EXCEEDED' : 'INTERNAL_ERROR'),
          message: errorData.message || `Server returned HTTP status ${res.status}`,
          requestId: errorData.requestId,
          details: errorData.details,
          isNetworkError: false,
          isAborted: false,
        });
        setStatus('error');
        return;
      }

      // Validate response against contract schema
      const parseResult = InvestigationResponseSchema.safeParse(json);
      if (parseResult.success) {
        setResponse(parseResult.data);
        setStatus('success');
      } else {
        // If response is mostly valid JSON but schema deviates slightly
        if (json && typeof json === 'object' && 'status' in json && 'claims' in json) {
          setResponse(json as InvestigationResponse);
          setStatus('success');
        } else {
          setErrorInfo({
            error: 'MALFORMED_RESPONSE',
            message: 'Received an unexpected response format from the investigation API.',
            details: parseResult.error.format(),
            isNetworkError: false,
            isAborted: false,
          });
          setStatus('error');
        }
      }
    } catch (err: unknown) {
      if (currentReqNum !== requestCounterRef.current) {
        return;
      }

      const isAbort =
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError');

      if (isAbort) {
        setErrorInfo({
          error: 'ABORTED',
          message: 'Investigation waiting was aborted by the user.',
          isAborted: true,
          isNetworkError: false,
        });
        setStatus('error');
      } else {
        setErrorInfo({
          error: 'NETWORK_ERROR',
          message:
            err instanceof Error ? err.message : 'Network failure connecting to investigation API',
          isNetworkError: true,
          isAborted: false,
        });
        setStatus('error');
      }
    } finally {
      if (currentReqNum === requestCounterRef.current) {
        activeAbortControllerRef.current = null;
      }
    }
  };

  const handleAbort = () => {
    if (activeAbortControllerRef.current) {
      activeAbortControllerRef.current.abort();
      activeAbortControllerRef.current = null;
    }
    setErrorInfo({
      error: 'ABORTED',
      message: 'Investigation waiting was aborted by the user.',
      isAborted: true,
      isNetworkError: false,
    });
    setStatus('error');
  };

  const handleReset = () => {
    if (activeAbortControllerRef.current) {
      activeAbortControllerRef.current.abort();
      activeAbortControllerRef.current = null;
    }
    setStatus('idle');
    setResponse(null);
    setErrorInfo(null);
  };

  const handleRetry = () => {
    if (submittedClaim.trim()) {
      startInvestigation(submittedClaim);
    }
  };

  return (
    <div className="investigation-workspace" id="workspace">
      {status === 'idle' && (
        <ClaimInput initialValue={submittedClaim} isLoading={false} onSubmit={startInvestigation} />
      )}

      {status === 'loading' && (
        <InvestigationProgress startedAt={startedAt} onAbort={handleAbort} />
      )}

      {status === 'error' && errorInfo && (
        <InvestigationError
          error={errorInfo.error}
          message={errorInfo.message}
          requestId={errorInfo.requestId}
          details={errorInfo.details}
          isNetworkError={errorInfo.isNetworkError}
          isAborted={errorInfo.isAborted}
          onRetry={handleRetry}
          onReset={handleReset}
        />
      )}

      {status === 'success' && response && (
        <InvestigationSummary response={response} onReset={handleReset} />
      )}
    </div>
  );
}
