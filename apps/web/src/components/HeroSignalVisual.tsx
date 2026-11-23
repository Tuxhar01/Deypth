'use client';

import React from 'react';

export function HeroSignalVisual() {
  return (
    <div className="hero-signal-visual" aria-hidden="true">
      {/* Decorative ambient gradient backdrop */}
      <div className="signal-backdrop-glow" />

      {/* Main Signal Lab Terminal Graphic */}
      <div className="terminal-frame">
        {/* Terminal Header Bar */}
        <div className="terminal-header">
          <div className="terminal-dots">
            <span className="dot dot-coral" />
            <span className="dot dot-amber" />
            <span className="dot dot-emerald" />
          </div>
          <span className="terminal-title">THE SIGNAL LAB · EVIDENCE SYNTHESIZER 2.0</span>
          <span
            className="terminal-badge"
            title="Illustrative Architecture Model · Not Live Investigation Telemetry"
          >
            ILLUSTRATIVE SIMULATION
          </span>
        </div>

        {/* Interior Visualization Surface */}
        <div className="terminal-body">
          {/* Background Technical Grid */}
          <svg
            className="signal-grid-svg"
            viewBox="0 0 760 380"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <defs>
              <pattern id="grid-pattern" width="40" height="40" patternUnits="userSpaceOnUse">
                <path
                  d="M 40 0 L 0 0 0 40"
                  fill="none"
                  stroke="rgba(255, 255, 255, 0.04)"
                  strokeWidth="1"
                />
              </pattern>
              <radialGradient id="radar-pulse" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="rgba(139, 140, 255, 0.25)" />
                <stop offset="60%" stopColor="rgba(112, 225, 232, 0.08)" />
                <stop offset="100%" stopColor="rgba(9, 11, 16, 0)" />
              </radialGradient>
              <linearGradient id="stream-left" x1="0%" y1="50%" x2="100%" y2="50%">
                <stop offset="0%" stopColor="rgba(112, 225, 232, 0.1)" />
                <stop offset="100%" stopColor="rgba(139, 140, 255, 0.9)" />
              </linearGradient>
              <linearGradient id="stream-right" x1="100%" y1="50%" x2="0%" y2="50%">
                <stop offset="0%" stopColor="rgba(16, 185, 129, 0.1)" />
                <stop offset="100%" stopColor="rgba(139, 140, 255, 0.9)" />
              </linearGradient>
            </defs>

            {/* Background Grid */}
            <rect width="760" height="380" fill="url(#grid-pattern)" />

            {/* Central Radar Rings */}
            <circle
              cx="380"
              cy="190"
              r="140"
              stroke="rgba(139, 140, 255, 0.15)"
              strokeWidth="1"
              strokeDasharray="4 4"
            />
            <circle cx="380" cy="190" r="90" stroke="rgba(112, 225, 232, 0.2)" strokeWidth="1" />
            <circle cx="380" cy="190" r="40" fill="url(#radar-pulse)" />

            {/* Crosshair Coordinate Lines */}
            <line
              x1="40"
              y1="190"
              x2="720"
              y2="190"
              stroke="rgba(255, 255, 255, 0.08)"
              strokeWidth="1"
              strokeDasharray="2 4"
            />
            <line
              x1="380"
              y1="40"
              x2="380"
              y2="340"
              stroke="rgba(255, 255, 255, 0.08)"
              strokeWidth="1"
              strokeDasharray="2 4"
            />

            {/* Signal Tracks Converging to Center */}
            <path
              d="M 100 110 C 220 110, 280 190, 380 190"
              stroke="url(#stream-left)"
              strokeWidth="2"
              fill="none"
              className="track-pulse-left"
            />
            <path
              d="M 660 270 C 540 270, 480 190, 380 190"
              stroke="url(#stream-right)"
              strokeWidth="2"
              fill="none"
              className="track-pulse-right"
            />

            {/* Left Source Evidence Node */}
            <g transform="translate(100, 110)">
              <circle r="6" fill="#70E1E8" className="node-glow" />
              <circle r="12" stroke="#70E1E8" strokeWidth="1" opacity="0.4" />
            </g>

            {/* Right Context Gap Node */}
            <g transform="translate(660, 270)">
              <circle r="6" fill="#10B981" className="node-glow" />
              <circle r="12" stroke="#10B981" strokeWidth="1" opacity="0.4" />
            </g>

            {/* Center Verified Synthesized Core */}
            <g transform="translate(380, 190)">
              <circle r="8" fill="#8B8CFF" className="core-glow" />
              <circle
                r="18"
                stroke="#8B8CFF"
                strokeWidth="1.5"
                opacity="0.6"
                className="radar-sweep-ring"
              />
            </g>
          </svg>

          {/* Floating Telemetry Badges */}
          <div className="signal-node-tag tag-left">
            <span className="tag-pulse dot-cyan" />
            <div className="tag-content">
              <span className="tag-meta">SOURCE SNAPSHOT</span>
              <span className="tag-value">SHA-256: 4a713b10...</span>
            </div>
          </div>

          <div className="signal-node-tag tag-center">
            <span className="tag-pulse dot-periwinkle" />
            <div className="tag-content">
              <span className="tag-meta">DETERMINISTIC VERIFICATION</span>
              <span className="tag-value">BYTE-EXACT SPAN MATCH</span>
            </div>
          </div>

          <div className="signal-node-tag tag-right">
            <span className="tag-pulse dot-emerald" />
            <div className="tag-content">
              <span className="tag-meta">FRAMING ANALYSIS</span>
              <span className="tag-value">CONTEXT GAPS ISOLATED</span>
            </div>
          </div>

          {/* Precision Coordinate Status Overlay */}
          <div className="terminal-status-strip">
            <span className="status-item">
              <span className="coord-label">PIPELINE:</span> SYNCHRONOUS DETERMINISTIC
            </span>
            <span className="status-item">
              <span className="coord-label">SECURITY:</span> SSRF-GUARDED HTTPS
            </span>
            <span className="status-item">
              <span className="coord-label">QUOTATIONS:</span> EXACT BYTE-OFFSET VERIFIED
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
