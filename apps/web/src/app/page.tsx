import React from 'react';
import { SiteHeader } from '../components/SiteHeader';
import { HeroSection } from '../components/HeroSection';
import { InvestigationWorkspace } from '../components/InvestigationWorkspace';
import { ScrollStorytelling } from '../components/ScrollStorytelling';
import { DifferentiationMatrix } from '../components/DifferentiationMatrix';
import { ContextGapsSection } from '../components/ContextGapsSection';
import { SiteFooter } from '../components/SiteFooter';

export default function HomePage() {
  return (
    <div className="site-wrapper">
      {/* Top Glassmorphism Navigation */}
      <SiteHeader />

      <main className="container" id="main-content">
        {/* Editorial Hero Section with Signal Visualizer */}
        <HeroSection />

        {/* Primary Investigation Workspace Surface */}
        <section
          id="workspace"
          aria-label="Interactive Claim Investigation Workspace"
          className="workspace-section"
        >
          <div className="workspace-header-bar">
            <div className="workspace-header-left">
              <span className="live-status-pill">
                <span className="live-dot" aria-hidden="true" />
                <span>INVESTIGATION TERMINAL</span>
              </span>
              <h2 className="workspace-title">Live Claim Investigation</h2>
            </div>
            <p className="workspace-subtitle">
              Submit a factual assertion or viral news statement to execute multi-source search,
              HTTPS snapshotting, and deterministic quotation verification.
            </p>
          </div>

          <InvestigationWorkspace />
        </section>

        {/* "From Claim to Evidence" 5-Stage Interactive Storytelling */}
        <ScrollStorytelling />

        {/* Evidence-First Architecture Matrix */}
        <DifferentiationMatrix />

        {/* The 5 Structural Context Gaps Section */}
        <ContextGapsSection />

        {/* Evidence Investigation Engine Notice Box */}
        <section aria-labelledby="foundation-heading" className="status-box">
          <div className="status-title">
            <span className="status-dot" aria-hidden="true" />
            <h2 id="foundation-heading" className="status-heading">
              Evidence Investigation Engine
            </h2>
          </div>
          <p className="status-text">
            Connected to the investigation backend (<code>POST /api/investigations</code>).
            Integrates real search via Tavily, HTTPS source retrieval with SSRF protection, SHA-256
            snapshot fingerprinting, and deterministic byte-exact verification before evaluating
            factual status and framing fidelity.
          </p>
        </section>
      </main>

      {/* Comprehensive SaaS Footer */}
      <SiteFooter />
    </div>
  );
}
