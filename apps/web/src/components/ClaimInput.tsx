'use client';

import React, { useState } from 'react';
import { MAX_INPUT_TEXT_LENGTH } from '../lib/api-types';

export interface ClaimInputProps {
  initialValue?: string;
  isLoading: boolean;
  onSubmit: (text: string) => void;
}

const SAMPLE_CLAIM = 'The James Webb Space Telescope launched on December 25, 2021.';

export function ClaimInput({ initialValue = '', isLoading, onSubmit }: ClaimInputProps) {
  const [text, setText] = useState(initialValue);
  const [validationError, setValidationError] = useState<string | null>(null);

  const charCount = text.length;
  const isOverLimit = charCount > MAX_INPUT_TEXT_LENGTH;
  const isEmpty = text.trim().length === 0;

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();

    if (isEmpty) {
      setValidationError('Please enter a claim or statement to investigate.');
      return;
    }
    if (isOverLimit) {
      setValidationError(
        `Claim exceeds maximum limit of ${MAX_INPUT_TEXT_LENGTH.toLocaleString()} characters (${charCount.toLocaleString()} entered).`,
      );
      return;
    }

    setValidationError(null);
    onSubmit(text.trim());
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleApplySample = () => {
    setText(SAMPLE_CLAIM);
    setValidationError(null);
  };

  return (
    <section aria-labelledby="investigation-input-heading" className="claim-input-section">
      <form onSubmit={handleSubmit} className="claim-input-form" noValidate>
        <div className="claim-input-header">
          <label
            htmlFor="claim-text-input"
            id="investigation-input-heading"
            className="input-label"
          >
            Statement or Claim to Investigate
          </label>
          <span
            className={`char-counter ${isOverLimit ? 'char-counter-error' : ''}`}
            aria-live="polite"
            aria-atomic="true"
          >
            {`${charCount.toLocaleString()} / ${MAX_INPUT_TEXT_LENGTH.toLocaleString()}`}
          </span>
        </div>

        <textarea
          id="claim-text-input"
          name="claimText"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (validationError && e.target.value.trim().length > 0) {
              setValidationError(null);
            }
          }}
          onKeyDown={handleKeyDown}
          disabled={isLoading}
          rows={4}
          placeholder="e.g. Enter a news claim, viral quote, scientific statement, or historical assertion..."
          className={`claim-textarea ${validationError ? 'claim-textarea-error' : ''}`}
          aria-invalid={!!validationError}
          aria-describedby={validationError ? 'claim-input-error' : 'claim-input-help'}
        />

        {validationError && (
          <p id="claim-input-error" role="alert" className="input-error-message">
            {validationError}
          </p>
        )}

        <div className="claim-input-footer">
          <div className="claim-input-hints" id="claim-input-help">
            <span className="keyboard-hint">Tip: Press Ctrl+Enter to investigate</span>
            <button
              type="button"
              onClick={handleApplySample}
              disabled={isLoading}
              className="sample-claim-button"
            >
              Use NASA sample claim
            </button>
          </div>

          <button
            type="submit"
            disabled={isLoading || isOverLimit || isEmpty}
            className="btn btn-primary btn-submit"
          >
            {isLoading ? (
              <>
                <span className="spinner" aria-hidden="true" />
                <span>Investigating...</span>
              </>
            ) : (
              <span>Start Investigation</span>
            )}
          </button>
        </div>
      </form>

      <div className="input-discipline-notice">
        <p>
          <strong>Verification Boundary:</strong> Ghostwriter retrieves independent HTTPS sources,
          fingerprints raw text with SHA-256, and deterministically checks candidate quotation spans
          against retrieved snapshots. Quotation verification confirms that cited passages match
          retrieved source text exactly; it does not prove the external source is universally
          infallible.
        </p>
      </div>
    </section>
  );
}
