'use client';

import React, { useState, useEffect } from 'react';

export interface DemoAccessModalProps {
  isOpen: boolean;
  currentKey: string;
  onSave: (key: string, retryAfterSave?: boolean) => void;
  onClose: () => void;
  isRequiredNotice?: boolean;
  hasPendingClaim?: boolean;
}

export function DemoAccessModal({
  isOpen,
  currentKey,
  onSave,
  onClose,
  isRequiredNotice = false,
  hasPendingClaim = false,
}: DemoAccessModalProps) {
  const [keyInput, setKeyInput] = useState(currentKey);

  useEffect(() => {
    setKeyInput(currentKey);
  }, [currentKey, isOpen]);

  if (!isOpen) return null;

  const shouldOfferSaveAndRetry = Boolean(isRequiredNotice || hasPendingClaim);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave(keyInput.trim(), shouldOfferSaveAndRetry);
    onClose();
  };

  const handleClear = () => {
    setKeyInput('');
    onSave('', false);
    onClose();
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="modal-container"
        role="dialog"
        aria-modal="true"
        aria-labelledby="demo-access-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3 id="demo-access-modal-title" className="modal-title">
            {isRequiredNotice ? 'Demo Access Key Required' : 'Configure Demo Access Key'}
          </h3>
          <button
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            aria-label="Close dialog"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="modal-body">
          {isRequiredNotice ? (
            <p className="modal-description warning-text">
              This instance is protected by a demonstration access key. Please enter the key
              provided by the administrator to initiate live pipeline investigations.
            </p>
          ) : (
            <p className="modal-description">
              If this environment requires a demonstration key, you can enter it here. It is stored
              locally in your browser session and transmitted via the <code>x-demo-access-key</code>{' '}
              header.
            </p>
          )}

          <div className="form-group">
            <label htmlFor="demo-key-input" className="form-label">
              Access Key
            </label>
            <input
              id="demo-key-input"
              type="password"
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder="e.g. deypth-demo-2026"
              className="key-text-input"
              autoFocus
            />
          </div>

          <div className="modal-actions">
            {currentKey && (
              <button type="button" onClick={handleClear} className="btn-secondary btn-clear">
                Clear Key
              </button>
            )}
            <button type="button" onClick={onClose} className="btn-secondary">
              Cancel
            </button>
            <button type="submit" className="btn-primary">
              {shouldOfferSaveAndRetry ? 'Save & Retry' : 'Save Key'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
