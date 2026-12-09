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
    <div className={`deypth-brand-lockup ${currentSize.className} ${className}`.trim()}>
      {variant !== 'wordmark' && (
        <span className="deypth-symbol-wrap" aria-hidden="true">
          {/* Forest-green folded-ribbon D monogram; original raster asset preserved at /brand/deypth-symbol-tight.png */}
          <svg
            viewBox="0 0 36 36"
            width={currentSize.dimension}
            height={currentSize.dimension}
            className="deypth-symbol-img"
            fill="none"
            role="presentation"
          >
            <path
              d="M7 5.5h10.5c7.456 0 13.5 5.596 13.5 12.5S24.956 30.5 17.5 30.5H7V5.5Z"
              fill="var(--accent-primary)"
              fillOpacity="0.14"
              stroke="var(--accent-primary)"
              strokeWidth="2.4"
              strokeLinejoin="round"
            />
            <path
              d="M12.5 10.5h4.8c4.418 0 8 3.358 8 7.5s-3.582 7.5-8 7.5h-4.8"
              stroke="var(--accent-primary)"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M7 18h10.5l5.4-5.4"
              stroke="var(--accent-secondary)"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="22.9" cy="12.6" r="1.9" fill="var(--accent-secondary)" />
          </svg>
        </span>
      )}

      {variant !== 'symbol' && (
        <div className="deypth-text-group">
          <span className="deypth-wordmark">Deypth</span>
          {showTagline && <span className="deypth-tagline">Beyond what is said.</span>}
        </div>
      )}
    </div>
  );
}
