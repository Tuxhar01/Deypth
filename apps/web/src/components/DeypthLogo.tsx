'use client';

import React from 'react';

export interface DeypthLogoProps {
  variant?: 'full' | 'symbol' | 'wordmark';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  showTagline?: boolean;
}

const SIZE_MAP = {
  sm: { dimension: 22, className: 'deypth-logo-sm' },
  md: { dimension: 30, className: 'deypth-logo-md' },
  lg: { dimension: 42, className: 'deypth-logo-lg' },
};

export function DeypthLogo({
  variant = 'full',
  size = 'md',
  className = '',
  showTagline = false,
}: DeypthLogoProps) {
  const currentSize = SIZE_MAP[size] ?? SIZE_MAP.md;

  return (
    <div className={`deypth-brand-lockup brand-mark ${currentSize.className} ${className}`.trim()}>
      {variant !== 'wordmark' && (
        <span className="deypth-symbol-wrap" aria-hidden="true">
          {/* Using the approved folded ribbon D symbol with transparent background */}
          <img
            src="/brand/deypth-symbol-tight.png"
            alt="Deypth symbol"
            width={currentSize.dimension}
            height={currentSize.dimension}
            className="deypth-symbol-img"
            loading="eager"
            decoding="async"
          />
        </span>
      )}

      {variant !== 'symbol' && (
        <div className="deypth-text-group">
          <span className="deypth-wordmark">Deypth</span>
          {showTagline && <span className="deypth-tagline">Go beyond the surface.</span>}
        </div>
      )}
    </div>
  );
}
