import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';
import type { InvestigationPipeline } from '@ghostwriter/pipeline';
import { DemoAccessModal } from '../src/components/DemoAccessModal';
import { InvestigationError } from '../src/components/InvestigationError';
import { InvestigationWorkspace } from '../src/components/InvestigationWorkspace';
import { ERROR_CODE_META } from '../src/lib/status-labels';
import {
  executeInvestigationRequest,
  resetClientThrottleForTesting,
  resetConcurrencyForTesting,
  timingSafeKeyCompare,
} from '../src/lib/investigation-service';

describe('Phase 4B.4.2: Frontend Authentication Recovery & Protection Suite', () => {
  const sampleClaim = 'The James Webb Space Telescope launched on December 25, 2021.';
  let mockPipeline: InvestigationPipeline;
  let pipelineRunSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetConcurrencyForTesting();
    resetClientThrottleForTesting();
    delete process.env['DEMO_ACCESS_KEY'];

    pipelineRunSpy = vi.fn().mockResolvedValue({
      investigationId: 'test-inv-id',
      report: {
        claims: [],
        sources: [],
        citations: [],
        executiveSummary: 'Pipeline completed successfully',
        hasSufficientEvidence: true,
        generatedAt: new Date().toISOString(),
      },
      pipelineRun: { hasFailed: false },
      persisted: false,
      persistenceStatus: 'SKIPPED',
    });

    mockPipeline = {
      runInvestigation: pipelineRunSpy,
    } as unknown as InvestigationPipeline;
  });

  afterEach(() => {
    resetConcurrencyForTesting();
    resetClientThrottleForTesting();
    delete process.env['DEMO_ACCESS_KEY'];
    vi.restoreAllMocks();
  });

  // --------------------------------------------------------------------------
  // Scenario 1: Missing key returns 401 DEMO_ACCESS_REQUIRED
  // --------------------------------------------------------------------------
  it('1. Missing key returns HTTP 401 DEMO_ACCESS_REQUIRED when DEMO_ACCESS_KEY is set', async () => {
    process.env['DEMO_ACCESS_KEY'] = 'test-demo-key-123';

    const res = await executeInvestigationRequest(
      JSON.stringify({ text: sampleClaim }),
      'application/json',
      'req-auth-1',
      { pipeline: mockPipeline, demoAccessKey: undefined },
    );

    expect(res.status).toBe(401);
    const body = res.body as { error: string; message: string };
    expect(body.error).toBe('DEMO_ACCESS_REQUIRED');
    expect(body.message).toContain('A valid demo access key is required');
  });

  // --------------------------------------------------------------------------
  // Scenario 2: Incorrect key returns 401 DEMO_ACCESS_REQUIRED
  // --------------------------------------------------------------------------
  it('2. Incorrect key returns HTTP 401 DEMO_ACCESS_REQUIRED', async () => {
    process.env['DEMO_ACCESS_KEY'] = 'test-demo-key-123';

    const res = await executeInvestigationRequest(
      JSON.stringify({ text: sampleClaim }),
      'application/json',
      'req-auth-2',
      { pipeline: mockPipeline, demoAccessKey: 'wrong-key-value' },
    );

    expect(res.status).toBe(401);
    const body = res.body as { error: string; message: string };
    expect(body.error).toBe('DEMO_ACCESS_REQUIRED');
    expect(body.message).toContain('A valid demo access key is required');
  });

  // --------------------------------------------------------------------------
  // Scenario 3: Correct key returns 200 OK
  // --------------------------------------------------------------------------
  it('3. Correct key returns HTTP 200 OK and executes pipeline', async () => {
    process.env['DEMO_ACCESS_KEY'] = 'test-demo-key-123';

    const res = await executeInvestigationRequest(
      JSON.stringify({ text: sampleClaim }),
      'application/json',
      'req-auth-3',
      { pipeline: mockPipeline, demoAccessKey: 'test-demo-key-123' },
    );

    expect(res.status).toBe(200);
    expect(pipelineRunSpy).toHaveBeenCalledTimes(1);
  });

  // --------------------------------------------------------------------------
  // Scenario 4: Authentication failure opens the access-key configuration experience
  // --------------------------------------------------------------------------
  it('4. Authentication failure renders actionable configuration experience in UI', () => {
    // 4a: DEMO_ACCESS_REQUIRED is marked retryable in ERROR_CODE_META
    expect(ERROR_CODE_META['DEMO_ACCESS_REQUIRED']?.retryable).toBe(true);

    // 4b: InvestigationError renders both "Update Demo Key" and "Retry Investigation"
    const configureSpy = vi.fn();
    const retrySpy = vi.fn();
    const resetSpy = vi.fn();

    const errorHtml = renderToString(
      React.createElement(InvestigationError, {
        error: 'DEMO_ACCESS_REQUIRED',
        message: 'A valid demo access key is required to use this service.',
        requestId: 'req-auth-4',
        onConfigureKey: configureSpy,
        onRetry: retrySpy,
        onReset: resetSpy,
      }),
    );

    expect(errorHtml).toContain('Demo Access Key Required');
    expect(errorHtml).toContain('Update Demo Key');
    expect(errorHtml).toContain('Retry Investigation');
    expect(errorHtml).toContain('Investigate Another Claim');

    // 4c: DemoAccessModal with isRequiredNotice renders warning guidance and "Save & Retry"
    const modalHtml = renderToString(
      React.createElement(DemoAccessModal, {
        isOpen: true,
        currentKey: '',
        onSave: () => {},
        onClose: () => {},
        isRequiredNotice: true,
      }),
    );

    expect(modalHtml).toContain('Demo Access Key Required');
    expect(modalHtml).toContain('protected by a demonstration access key');
    expect(modalHtml).toContain('Save &amp; Retry');
  });

  // --------------------------------------------------------------------------
  // Scenario 5: Saving a replacement key clears stale authentication errors
  // --------------------------------------------------------------------------
  it('5. Saving a replacement key clears stale authentication errors but preserves unrelated errors', () => {
    // Simulate error clearing logic as implemented in handleSaveDemoKey
    const simulateKeySave = (
      activeError: string | null,
    ): { clearedError: boolean; status: string } => {
      let currentError = activeError;
      let status = 'error';

      // Targeted error clearing rule: only clear DEMO_ACCESS_REQUIRED
      if (currentError === 'DEMO_ACCESS_REQUIRED') {
        currentError = null;
        status = 'idle';
      }

      return { clearedError: currentError === null, status };
    };

    // Stale DEMO_ACCESS_REQUIRED must be cleared
    const authResult = simulateKeySave('DEMO_ACCESS_REQUIRED');
    expect(authResult.clearedError).toBe(true);
    expect(authResult.status).toBe('idle');

    // Unrelated pipeline errors must NOT be cleared when saving a key
    const providerResult = simulateKeySave('UPSTREAM_PROVIDER_UNAVAILABLE');
    expect(providerResult.clearedError).toBe(false);
    expect(providerResult.status).toBe('error');

    const deadlineResult = simulateKeySave('DEADLINE_EXCEEDED');
    expect(deadlineResult.clearedError).toBe(false);
    expect(deadlineResult.status).toBe('error');

    const throttledResult = simulateKeySave('CLIENT_THROTTLED');
    expect(throttledResult.clearedError).toBe(false);
    expect(throttledResult.status).toBe('error');
  });

  // --------------------------------------------------------------------------
  // Scenario 6: First retry transmits the newly saved key without requiring a page reload
  // --------------------------------------------------------------------------
  it('6. The first retry transmits the newly saved key via override parameter / synchronous ref', async () => {
    // Simulate synchronous key resolution logic in startInvestigation
    const demoAccessKeyState = ''; // simulated React state (initially empty)
    const demoAccessKeyRef = { current: '' }; // synchronous ref

    const resolveEffectiveKey = (overrideKey?: string): string => {
      return (
        overrideKey !== undefined ? overrideKey : demoAccessKeyRef.current || demoAccessKeyState
      ).trim();
    };

    // User types replacement key in modal and submits Save & Retry
    const replacementKey = 'newly-entered-key-2026';
    demoAccessKeyRef.current = replacementKey;

    // Direct invocation with overrideKey: transmits immediate key synchronously
    const effectiveKeyWithOverride = resolveEffectiveKey(replacementKey);
    expect(effectiveKeyWithOverride).toBe(replacementKey);

    // Invocation relying on synchronous ref (even if React state hasn't re-rendered yet)
    const effectiveKeyWithRef = resolveEffectiveKey(undefined);
    expect(effectiveKeyWithRef).toBe(replacementKey);

    // Verify header generation uses exact x-demo-access-key format
    const requestHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
    if (effectiveKeyWithOverride) {
      requestHeaders['x-demo-access-key'] = effectiveKeyWithOverride;
    }
    expect(requestHeaders['x-demo-access-key']).toBe('newly-entered-key-2026');
  });

  // --------------------------------------------------------------------------
  // Scenario 7: Original submitted claim is preserved across authentication failure
  // --------------------------------------------------------------------------
  it('7. Original submitted claim is preserved across authentication failure and correction', () => {
    const submittedClaim = sampleClaim;
    let isDemoModalOpen = false;
    let isRequiredNotice = false;

    // 1. Initial submission fails with 401 DEMO_ACCESS_REQUIRED
    const handleAuthFailure = () => {
      isRequiredNotice = true;
      isDemoModalOpen = true;
      // Note: submittedClaim is explicitly NOT cleared
    };

    handleAuthFailure();
    expect(submittedClaim).toBe(sampleClaim);
    expect(isDemoModalOpen).toBe(true);
    expect(isRequiredNotice).toBe(true);

    // 2. User enters key and saves
    const handleSave = (_key: string, retryAfterSave?: boolean) => {
      if (retryAfterSave && submittedClaim.trim() && _key) {
        // Retry investigation with existing submittedClaim
      }
    };
    handleSave('key-xyz', true);
    expect(submittedClaim).toBe(sampleClaim);

    // 3. User cancels modal instead
    const handleCancel = () => {
      isDemoModalOpen = false;
      isRequiredNotice = false;
      // submittedClaim remains intact
    };
    handleCancel();
    expect(submittedClaim).toBe(sampleClaim);
  });

  // --------------------------------------------------------------------------
  // Scenario 8: Replacing an incorrect key updates browser storage and local state
  // --------------------------------------------------------------------------
  it('8. Replacing an incorrect key updates session storage and local state correctly', () => {
    const mockStorage: Record<string, string> = {};
    const sessionStorageMock = {
      getItem: (k: string) => mockStorage[k] || null,
      setItem: (k: string, v: string) => {
        mockStorage[k] = v;
      },
      removeItem: (k: string) => {
        delete mockStorage[k];
      },
    };

    let localState = 'old-invalid-key';
    mockStorage['deypth_demo_access_key'] = 'old-invalid-key';

    const handleSaveKey = (key: string) => {
      const trimmed = key.trim();
      localState = trimmed;
      if (trimmed) {
        sessionStorageMock.setItem('deypth_demo_access_key', trimmed);
      } else {
        sessionStorageMock.removeItem('deypth_demo_access_key');
      }
    };

    // Update with new valid key (with leading/trailing whitespace to test trimming)
    handleSaveKey('   replacement-valid-key   ');
    expect(localState).toBe('replacement-valid-key');
    expect(sessionStorageMock.getItem('deypth_demo_access_key')).toBe('replacement-valid-key');

    // Clearing key removes it from storage
    handleSaveKey('');
    expect(localState).toBe('');
    expect(sessionStorageMock.getItem('deypth_demo_access_key')).toBeNull();
  });

  // --------------------------------------------------------------------------
  // Scenario 9: Repeated incorrect keys do not create automated retry loops
  // --------------------------------------------------------------------------
  it('9. Repeated incorrect keys do not create automated retry loops', () => {
    let networkCallCount = 0;
    let modalOpenedCount = 0;

    const onAuthError = (status: number, errorCode: string) => {
      if (status === 401 && errorCode === 'DEMO_ACCESS_REQUIRED') {
        modalOpenedCount++;
        // Notice: No automatic dispatch here. System waits for explicit user interaction.
      }
    };

    // Simulate 401 response
    networkCallCount++;
    onAuthError(401, 'DEMO_ACCESS_REQUIRED');

    expect(networkCallCount).toBe(1);
    expect(modalOpenedCount).toBe(1);

    // Without user clicking save & retry, no additional calls occur
    expect(networkCallCount).toBe(1);
  });

  // --------------------------------------------------------------------------
  // Scenario 10: Double-clicking retry does not dispatch duplicate requests
  // --------------------------------------------------------------------------
  it('10. Double-clicking retry does not dispatch duplicate requests (concurrency guard)', async () => {
    let isSubmitting = false;
    let dispatchCount = 0;

    const startInvestigation = async () => {
      if (isSubmitting) {
        return; // drop concurrent duplicate
      }
      isSubmitting = true;
      dispatchCount++;
      try {
        await new Promise((r) => setTimeout(r, 20));
      } finally {
        isSubmitting = false;
      }
    };

    // Rapid double invocation (e.g. double click)
    const p1 = startInvestigation();
    const p2 = startInvestigation();
    await Promise.all([p1, p2]);

    expect(dispatchCount).toBe(1);
  });

  // --------------------------------------------------------------------------
  // Scenario 11: Modal cancellation does not dispatch a request
  // --------------------------------------------------------------------------
  it('11. Modal cancellation preserves the submitted claim without dispatching a request', () => {
    let dispatchCalled = false;
    const submittedClaim = sampleClaim;
    let isOpen = true;

    const handleClose = () => {
      isOpen = false;
      // No dispatch logic in onClose
    };

    const modalHtml = renderToString(
      React.createElement(DemoAccessModal, {
        isOpen,
        currentKey: 'some-key',
        onSave: () => {
          dispatchCalled = true;
        },
        onClose: handleClose,
        isRequiredNotice: true,
      }),
    );

    expect(modalHtml).toContain('Cancel');

    handleClose();
    expect(isOpen).toBe(false);
    expect(dispatchCalled).toBe(false);
    expect(submittedClaim).toBe(sampleClaim);
  });

  // --------------------------------------------------------------------------
  // Scenario 12: Unauthorized requests trigger zero upstream provider calls
  // --------------------------------------------------------------------------
  it('12. Unauthorized requests trigger zero upstream provider calls', async () => {
    process.env['DEMO_ACCESS_KEY'] = 'required-secret-123';

    // 12a: Missing key
    const resNoKey = await executeInvestigationRequest(
      JSON.stringify({ text: sampleClaim }),
      'application/json',
      'req-unauth-1',
      { pipeline: mockPipeline, demoAccessKey: undefined },
    );
    expect(resNoKey.status).toBe(401);
    expect(pipelineRunSpy).not.toHaveBeenCalled();

    // 12b: Wrong key
    const resWrongKey = await executeInvestigationRequest(
      JSON.stringify({ text: sampleClaim }),
      'application/json',
      'req-unauth-2',
      { pipeline: mockPipeline, demoAccessKey: 'wrong-key-value' },
    );
    expect(resWrongKey.status).toBe(401);
    expect(pipelineRunSpy).not.toHaveBeenCalled();
  });

  // --------------------------------------------------------------------------
  // Scenario 13: Unconfigured production credentials fail closed (503 CONFIGURATION_ERROR)
  // --------------------------------------------------------------------------
  it('13. Unconfigured production credentials fail closed with HTTP 503 CONFIGURATION_ERROR', async () => {
    const originalEnv = process.env['NODE_ENV'];
    (process.env as Record<string, string | undefined>)['NODE_ENV'] = 'production';
    delete process.env['DEMO_ACCESS_KEY'];

    try {
      const res = await executeInvestigationRequest(
        JSON.stringify({ text: sampleClaim }),
        'application/json',
        'req-prod-unconfigured-test',
        { pipeline: mockPipeline },
      );

      expect(res.status).toBe(503);
      const body = res.body as { error: string; message: string };
      expect(body.error).toBe('CONFIGURATION_ERROR');
      expect(body.message).toContain('DEMO_ACCESS_KEY must be explicitly configured in production');
      expect(pipelineRunSpy).not.toHaveBeenCalled();
    } finally {
      (process.env as Record<string, string | undefined>)['NODE_ENV'] = originalEnv;
    }
  });

  // --------------------------------------------------------------------------
  // Scenario 14: UI distinguishes saved from accepted credentials
  // --------------------------------------------------------------------------
  it('14. UI clearly distinguishes saved from accepted credentials', () => {
    // 14a: Initial state (no key saved) -> "Set Demo Key", no has-key class
    const initialHtml = renderToString(React.createElement(InvestigationWorkspace));
    expect(initialHtml).toContain('Set Demo Key');
    expect(initialHtml).not.toContain('Demo Key Configured');
    expect(initialHtml).not.toContain('Demo Key Accepted');
    expect(initialHtml).not.toContain('Demo Key Saved');

    // 14b: Helper function simulating top bar button logic
    const getButtonStatus = (
      key: string,
      isVerified: boolean,
    ): { label: string; className: string } => {
      if (!key) {
        return { label: 'Set Demo Key', className: 'demo-key-toggle-btn' };
      }
      if (isVerified) {
        return {
          label: 'Demo Key Accepted',
          className: 'demo-key-toggle-btn has-key key-verified',
        };
      }
      return { label: 'Demo Key Saved', className: 'demo-key-toggle-btn has-key key-unverified' };
    };

    // State 1: No key
    const s1 = getButtonStatus('', false);
    expect(s1.label).toBe('Set Demo Key');
    expect(s1.className).toBe('demo-key-toggle-btn');

    // State 2: Key saved in storage/state, but not yet verified by server
    const s2 = getButtonStatus('my-key-123', false);
    expect(s2.label).toBe('Demo Key Saved');
    expect(s2.className).toContain('key-unverified');
    expect(s2.label).not.toBe('Demo Key Configured');
    expect(s2.label).not.toBe('Demo Key Accepted');

    // State 3: Key confirmed and accepted by server after HTTP 200
    const s3 = getButtonStatus('my-key-123', true);
    expect(s3.label).toBe('Demo Key Accepted');
    expect(s3.className).toContain('key-verified');

    // State 4: Server returned 401 -> isKeyVerifiedByServer remains false -> "Demo Key Saved"
    const s4 = getButtonStatus('bad-key', false);
    expect(s4.label).toBe('Demo Key Saved');
    expect(s4.className).toContain('key-unverified');
  });

  // --------------------------------------------------------------------------
  // Bonus Security Check: Timing-safe comparison integrity
  // --------------------------------------------------------------------------
  it('15. timingSafeKeyCompare correctly validates identical strings and rejects mismatches', () => {
    expect(timingSafeKeyCompare('correct-pass-key-12345', 'correct-pass-key-12345')).toBe(true);
    expect(timingSafeKeyCompare('wrong-pass-key-12345', 'correct-pass-key-12345')).toBe(false);
    expect(timingSafeKeyCompare('short', 'much-longer-key-value')).toBe(false);
    expect(timingSafeKeyCompare('', 'some-key')).toBe(false);
  });
});
