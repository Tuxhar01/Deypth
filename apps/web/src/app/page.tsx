import React from 'react';
import { SiteHeader } from '../components/SiteHeader';
import { HeroSection } from '../components/HeroSection';
import { CapabilityBento } from '../components/CapabilityBento';
import { InvestigationWorkspace } from '../components/InvestigationWorkspace';
import { ScrollStorytelling } from '../components/ScrollStorytelling';
import { DifferentiationMatrix } from '../components/DifferentiationMatrix';
import { ContextGapsSection } from '../components/ContextGapsSection';
import { TrustSection } from '../components/TrustSection';
import { SiteFooter } from '../components/SiteFooter';

export default function HomePage() {
  return (
    <div className="site-wrapper mi-site">
      <SiteHeader />

      <main className="container" id="main-content">
        <HeroSection />

        <CapabilityBento />

        <section
          id="workspace"
          aria-label="Interactive Claim Investigation Workspace"
          className="workspace-section"
        >
          <div className="workspace-header-bar">
            <div className="workspace-header-left">
              <span className="live-status-pill">
                <span className="live-dot" aria-hidden="true" />
                <span>INVESTIGATE</span>
              </span>
              <h2 className="workspace-title">Investigate a claim</h2>
            </div>
            <p className="workspace-subtitle">
              Submit a statement to search for sources, preserve snapshots and verify quotations
              verbatim. Or open one of the labelled sample reports below. For private, saved work,
              use the <a href="/workspace">Workspace</a>.
            </p>
          </div>

          <InvestigationWorkspace />
        </section>

        <ScrollStorytelling />

        <DifferentiationMatrix />

        <ContextGapsSection />

        <TrustSection />
      </main>

      <SiteFooter />
    </div>
  );
}
