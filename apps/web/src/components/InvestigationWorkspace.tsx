'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { InvestigationErrorResponse, InvestigationResponse } from '../lib/api-types';
import { InvestigationResponseSchema } from '../lib/api-types';
import { getDemoInvestigationById } from '../lib/demo-gallery';
import { ClaimInput } from './ClaimInput';
import { DemoAccessModal } from './DemoAccessModal';
import { DemoGallery } from './DemoGallery';
import { InvestigationError } from './InvestigationError';
import { InvestigationProgress } from './InvestigationProgress';
// Loaded when a report is shown, so the landing page does not carry the report views.
const ReportExperience = React.lazy(() =>
  import('./report/ReportExperience').then((m) => ({ default: m.ReportExperience })),
);

export type WorkspaceStatus = 'idle' | 'loading' | 'success' | 'error';

export interface ActiveErrorInfo {
  error: string;
  message: string;
  requestId?: string;
  details?: unknown;
  isNetworkError?: boolean;
  isAborted?: boolean;
}

const CLIENT_TIMEOUT_MS = 125000; // 125-second client waiting budget (10s grace period over 115s server deadline, 120s route maxDuration)

export function InvestigationWorkspace() {
  const [status, setStatus] = useState<WorkspaceStatus>('idle');
  const [submittedClaim, setSubmittedClaim] = useState<string>('');
  const [startedAt, setStartedAt] = useState<number>(0);
  const [response, setResponse] = useState<InvestigationResponse | null>(null);
  const [errorInfo, setErrorInfo] = useState<ActiveErrorInfo | null>(null);
  const [demoAccessKey, setDemoAccessKey] = useState<string>('');
  const [isKeyVerifiedByServer, setIsKeyVerifiedByServer] = useState<boolean>(false);
  const [isDemoModalOpen, setIsDemoModalOpen] = useState<boolean>(false);
  const [isRequiredDemoNotice, setIsRequiredDemoNotice] = useState<boolean>(false);

  // Synchronous key reference to eliminate React state batching lag
  const demoAccessKeyRef = useRef<string>('');
  // Concurrency guard to prevent duplicate submissions or double-click races
  const isSubmittingRef = useRef<boolean>(false);

  // Initialize demo access key from session storage and handle direct demo link (?demo=ID)
  useEffect(() => {
    try {
      if (typeof window !== 'undefined') {
        // Migration/read: prefer sessionStorage, fall back to localStorage if migrating
        let stored = sessionStorage.getItem('deypth_demo_access_key');
        if (!stored) {
          stored = localStorage.getItem('deypth_demo_access_key');
          if (stored) {
            sessionStorage.setItem('deypth_demo_access_key', stored);
            localStorage.removeItem('deypth_demo_access_key');
          }
        }
        if (stored) {
          const trimmed = stored.trim();
          setDemoAccessKey(trimmed);
          demoAccessKeyRef.current = trimmed;
          // Unverified until confirmed by HTTP 200 from server
          setIsKeyVerifiedByServer(false);
        }

        // Check for direct demo report navigation (?demo=UUID)
        const urlParams = new URLSearchParams(window.location.search);
        const demoId = urlParams.get('demo');
        if (demoId) {
          const demoReport = getDemoInvestigationById(demoId);
          if (demoReport) {
            setSubmittedClaim(demoReport.submittedText);
            setResponse(demoReport);
            setStatus('success');
          }
        }
      }
    } catch {
      // Storage or URL searchParams may be unavailable in restricted environments
    }
  }, []);

  const handleSaveDemoKey = (key: string, retryAfterSave?: boolean) => {
    const trimmed = key.trim();
    demoAccessKeyRef.current = trimmed;
    setDemoAccessKey(trimmed);
    setIsKeyVerifiedByServer(false);

    try {
      if (typeof window !== 'undefined') {
        if (trimmed) {
          sessionStorage.setItem('deypth_demo_access_key', trimmed);
        } else {
          sessionStorage.removeItem('deypth_demo_access_key');
        }
      }
    } catch {
      // ignore storage errors
    }

    // Targeted error clearing: ONLY clear authentication errors; preserve unrelated pipeline errors
    if (errorInfo?.error === 'DEMO_ACCESS_REQUIRED') {
      setErrorInfo(null);
    }

    if (retryAfterSave && submittedClaim.trim()) {
      // Synchronously retry using the newly saved key directly (preventing stale React state)
      startInvestigation(submittedClaim.trim(), trimmed);
    } else if (!retryAfterSave && errorInfo?.error === 'DEMO_ACCESS_REQUIRED') {
      setStatus('idle');
    }
  };

  // Maintain active abort controller and request generation counter to prevent race conditions
  const activeAbortControllerRef = useRef<AbortController | null>(null);
  const requestCounterRef = useRef<number>(0);
  const shouldScrollToWorkspaceRef = useRef<boolean>(false);

  // When reset returns to idle, scroll to the top of #workspace and focus claim input
  useEffect(() => {
    if (status === 'idle' && shouldScrollToWorkspaceRef.current) {
      shouldScrollToWorkspaceRef.current = false;

      const executeScroll = () => {
        const workspaceEl = document.getElementById('workspace');
        if (workspaceEl) {
          const prefersReducedMotion =
            typeof window !== 'undefined' &&
            window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

          workspaceEl.scrollIntoView({
            behavior: prefersReducedMotion ? 'auto' : 'smooth',
            block: 'start',
          });
        }

        const textarea = document.getElementById('claim-text-input');
        if (textarea) {
          textarea.focus({ preventScroll: true });
        }
      };

      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(executeScroll);
      } else {
        executeScroll();
      }
    }
  }, [status]);

  const startInvestigation = async (claimText: string, overrideKey?: string) => {
    // Duplicate submission / double-click protection
    if (isSubmittingRef.current || status === 'loading') {
      return;
    }

    // Abort previous in-flight request if any
    if (activeAbortControllerRef.current) {
      activeAbortControllerRef.current.abort();
    }

    const abortController = new AbortController();
    activeAbortControllerRef.current = abortController;

    const currentReqNum = ++requestCounterRef.current;
    const now = Date.now();

    isSubmittingRef.current = true;
    setSubmittedClaim(claimText);
    setStatus('loading');
    setStartedAt(now);
    setResponse(null);
    setErrorInfo(null);

    let clientTimer: ReturnType<typeof setTimeout> | undefined;

    try {
      clientTimer = setTimeout(() => {
        if (
          currentReqNum === requestCounterRef.current &&
          activeAbortControllerRef.current === abortController
        ) {
          abortController.abort(new Error('CLIENT_TIMEOUT'));
        }
      }, CLIENT_TIMEOUT_MS);

      const effectiveKey = (
        overrideKey !== undefined ? overrideKey : demoAccessKeyRef.current || demoAccessKey
      ).trim();

      const requestHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (effectiveKey) {
        requestHeaders['x-demo-access-key'] = effectiveKey;
      }

      const res = await fetch('/api/investigations', {
        method: 'POST',
        headers: requestHeaders,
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
        if (res.status === 401 && errorData.error === 'DEMO_ACCESS_REQUIRED') {
          setIsKeyVerifiedByServer(false);
          setIsRequiredDemoNotice(true);
          setIsDemoModalOpen(true);
        }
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

      // Mark key verified by server upon HTTP 200 OK
      if (effectiveKey) {
        setIsKeyVerifiedByServer(true);
      }

      // Validate response against contract schema
      const parseResult = InvestigationResponseSchema.safeParse(json);
      if (parseResult.success) {
        setResponse(parseResult.data);
        setStatus('success');
        if (parseResult.data.accessToken && typeof window !== 'undefined') {
          try {
            sessionStorage.setItem(
              `report_token_${parseResult.data.investigationId}`,
              parseResult.data.accessToken,
            );
          } catch {
            // ignore session storage errors
          }
        }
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

      const isClientTimeout =
        abortController.signal.reason instanceof Error &&
        abortController.signal.reason.message === 'CLIENT_TIMEOUT';

      const isAbort =
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError');

      if (isClientTimeout) {
        setErrorInfo({
          error: 'DEADLINE_EXCEEDED',
          message:
            'Investigation waiting timed out in your browser after 125 seconds without a server response. The server-side execution deadline may have stalled or expired.',
          isAborted: false,
          isNetworkError: true,
        });
        setStatus('error');
      } else if (isAbort) {
        setErrorInfo({
          error: 'ABORTED',
          message: 'Investigation waiting was cancelled in this browser session.',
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
      isSubmittingRef.current = false;
      if (clientTimer) clearTimeout(clientTimer);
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
      message: 'Investigation waiting was cancelled in this browser session.',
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
    shouldScrollToWorkspaceRef.current = true;
    setStatus('idle');
    setResponse(null);
    setErrorInfo(null);
  };

  const handleRetry = () => {
    if (submittedClaim.trim()) {
      startInvestigation(submittedClaim);
    }
  };

  const handleSelectDemoReport = (report: InvestigationResponse) => {
    if (activeAbortControllerRef.current) {
      activeAbortControllerRef.current.abort();
      activeAbortControllerRef.current = null;
    }
    setSubmittedClaim(report.submittedText);
    setResponse(report);
    setStatus('success');
    setErrorInfo(null);
  };

  return (
    <div className="investigation-workspace">
      <div className="workspace-top-bar">
        <button
          type="button"
          onClick={() => {
            setIsRequiredDemoNotice(false);
            setIsDemoModalOpen(true);
          }}
          className={`demo-key-toggle-btn ${
            demoAccessKey
              ? isKeyVerifiedByServer
                ? 'has-key key-verified'
                : 'has-key key-unverified'
              : ''
          }`}
          title="Configure Demonstration Access Key"
        >
          <span className="key-icon" aria-hidden="true">
            🔑
          </span>
          <span className="key-label">
            {!demoAccessKey
              ? 'Set Demo Key'
              : isKeyVerifiedByServer
                ? 'Demo Key Accepted'
                : 'Demo Key Saved'}
          </span>
        </button>
      </div>

      <DemoAccessModal
        isOpen={isDemoModalOpen}
        currentKey={demoAccessKey}
        onSave={handleSaveDemoKey}
        onClose={() => {
          setIsDemoModalOpen(false);
          setIsRequiredDemoNotice(false);
        }}
        isRequiredNotice={isRequiredDemoNotice}
        hasPendingClaim={Boolean(submittedClaim.trim())}
      />

      {status === 'idle' && (
        <>
          <ClaimInput
            initialValue={submittedClaim}
            isLoading={false}
            onSubmit={startInvestigation}
          />
          <DemoGallery onSelectReport={handleSelectDemoReport} isLoading={false} />
        </>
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
          onConfigureKey={() => {
            setIsRequiredDemoNotice(true);
            setIsDemoModalOpen(true);
          }}
        />
      )}

      {status === 'success' && response && (
        <React.Suspense fallback={<p>Loading the report�</p>}>
          <ReportExperience response={response} onReset={handleReset} />
        </React.Suspense>
      )}
    </div>
  );
}
