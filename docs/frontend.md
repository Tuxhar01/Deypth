# Ghostwriter v2 — Premium SaaS Frontend & Motion System (Step 6C)

_Document version: 2.1.0 — Step 6C: Premium SaaS Visual Redesign + Motion System_

This document specifies the user interface, motion system, and component architecture for Ghostwriter v2, implemented using Next.js 15 App Router (`apps/web`).

---

## 1. Design Concept: "The Signal Lab"

Ghostwriter v2 is designed as a serious evidence investigation terminal, engineered specifically to separate real evidence signals from noise, viral framing, and contextual omissions.

Rather than presenting a chatbot or generic AI dashboard, the platform fuses:

- **High-End Intelligence Software**: Precision crosshairs, telemetry readouts, cryptographic hashes, and radar scanning.
- **Investigative Journalism Rigor**: Dual-axis assessment separating factual truth from framing fidelity.
- **Modern Premium SaaS Aesthetics**: Influenced by the restrained polish of Linear, Raycast, and Stripe.

---

## 2. Color & Typography Tokens

### 2.1 Color Palette

- **Background Surfaces**:
  - Deep Graphite Canvas: `#07090E`
  - Surface Base: `#0A0E17`
  - Elevated Terminal Surfaces: `#101622` / `#161E2E`
  - Input Background: `#080C14`
- **Text & Content**:
  - Primary Soft White: `#F4F6FA`
  - Secondary Slate: `#94A1B5`
  - Muted Technical Labels: `#637188`
- **Signature Accents**:
  - Electric Periwinkle: `#8B8CFF` (`rgba(139, 140, 255, 0.18)` ambient glow)
  - Icy Cyan: `#70E1E8` (`rgba(112, 225, 232, 0.16)` accent glow)
- **Semantic Accents**:
  - Restrained Emerald (Factually Accurate / Verified): `#10B981` / `#34D399`
  - Warm Amber (Context Gaps / Partial Failure): `#F59E0B` / `#FBBF24`
  - Refined Coral (Inaccurate / Errors): `#EF4444` / `#F87171`
  - Clear Blue (Neutral / Insufficient Evidence): `#0284C7` / `#38BDF8`

### 2.2 Typography

- **Headings**: Editorial display typography with tight tracking (`-0.035em`), high contrast, and smooth gradient text fills (`linear-gradient(135deg, #FFFFFF, #E0E7FF 60%, #8B8CFF 100%)`).
- **Body Text**: High-contrast, legible sans-serif (`1.05rem`, `line-height: 1.65`).
- **Technical Provenance**: Monospace formatting (`ui-monospace`, SFMono, Consolas) for SHA-256 hashes, byte offset ranges (`[startOffset – endOffset]`), and duration timers.

---

## 3. Coordinated Component Architecture

```
apps/web/src/
├── app/
│   ├── api/investigations/route.ts   # Backend API route (POST /api/investigations)
│   ├── globals.css                   # Complete design system, tokens, and GPU animations
│   ├── layout.tsx                    # Root layout with metadata and landmarks
│   └── page.tsx                      # Primary page hosting landing experience & workspace
├── components/
│   ├── SiteHeader.tsx                # Glassmorphism navigation with crosshair brand mark
│   ├── HeroSection.tsx               # Editorial headline, proposition, CTAs, trust strip
│   ├── HeroSignalVisual.tsx          # "The Signal Lab" SVG/CSS terminal visualizer
│   ├── InvestigationWorkspace.tsx    # State coordinator & network lifecycle orchestrator
│   ├── ClaimInput.tsx                # Refined textarea, character counter, sample claim chips
│   ├── InvestigationProgress.tsx     # Monospace digital timer, radar sweep, pipeline phase pills
│   ├── InvestigationSummary.tsx      # 2-column wide desktop report with telemetry sidebar
│   ├── ClaimAssessmentCard.tsx       # Extracted claim veracity & framing cards
│   ├── EvidenceCitationCard.tsx      # Blockquote quotation, exact match badge, SHA-256 disclosure
│   ├── SourceCard.tsx                # Retrieved HTTPS source cards, trust tier, snapshot hash
│   ├── InvestigationError.tsx        # Structured error handler (503, 504, 400, network error)
│   ├── ScrollStorytelling.tsx        # "From Claim to Evidence" 5-stage interactive journey
│   ├── DifferentiationMatrix.tsx     # Architecture table contrasting Ghostwriter vs chatbots
│   ├── ContextGapsSection.tsx        # The 5 structural context-gap categories
│   └── SiteFooter.tsx                # Silicon Valley Buildathon 2026 footer & guarantees
└── lib/
    ├── api-types.ts                  # Zod request, response, citation, source, and error schemas
    ├── env.ts                        # Client & server environment configuration loader
    ├── investigation-service.ts      # Pipeline execution service with timeout guards
    └── status-labels.ts              # Human-readable labels, descriptions, and status metadata
```

---

## 4. Motion System & Micro-Interactions

Built with hardware-accelerated CSS keyframes and React state hooks, ensuring 60fps performance and zero bundle bloat:

1. **The Signal Radar Sweep**: An animated circular radar pulse in `HeroSignalVisual` and `InvestigationProgress`.
2. **Signal Flow Tracks**: Dashed SVG coordinate paths with flowing periwinkle and cyan dash arrays representing real-time evidence streaming into the verification core.
3. **Interactive Storytelling Timeline**: Step-synced tab navigation (`01` through `05`) transitioning between narrative explanations and live code telemetry.
4. **Precision Focus Treatment**: Textarea and input controls feature periwinkle ring glows (`box-shadow: 0 0 0 3px var(--accent-periwinkle-glow)`).
5. **Reduced-Motion Preference**: Fully complies with `prefers-reduced-motion: reduce`, dropping animation durations to `0.01ms` while preserving layout and readability.

---

## 5. Premium Investigation Workspace (2-Column Desktop Layout)

Once an investigation concludes, results are presented in a wide (`max-width: 1320px`), responsive 2-column grid:

- **Left Primary Column (~65% width)**:
  - **Verdict Header**: High-level verdict badge (`COMPLETED`, `PARTIAL_FAILURE`, `INSUFFICIENT_EVIDENCE`).
  - **Executive Summary**: Clear analytical synthesis of the investigation findings.
  - **Extracted Claims**: Atomic claims breaking down factual accuracy vs framing distortions.
  - **Verified Evidence Citations**: Emerald-bordered blockquotes, exact match verification badges, verified outlet links, and collapsible cryptographic provenance disclosures (`startOffset`, `endOffset`, span SHA-256).
- **Right Telemetry Sidebar (~35% width)**:
  - **Investigation Metrics**: Factual status, framing status, duration in seconds, model provenance (`gemini-3.1-flash-lite`), persistence status.
  - **Partial Failure Warning**: Alert for transient provider errors on secondary sources while highlighting preserved evidence.
  - **Uncertainty Notes**: Calibrated ambiguity and limitation disclosures.
  - **Retrieved Web Sources**: HTTPS source documents, editorial authority tiers, and snapshot SHA-256 hashes.
  - **Action Controls**: "Investigate Another Claim" and "Copy Report Summary" with instant copy feedback.

---

## 6. Local Development & Verification

### 6.1 Prerequisites & Keys

Ensure credentials exist in `apps/web/.env.local`:

```env
GEMINI_API_KEY=your_gemini_api_key_here
TAVILY_API_KEY=your_tavily_api_key_here
SEARCH_PROVIDER=tavily
```

### 6.2 Quality Verification Commands

```bash
# Typecheck all packages
pnpm typecheck

# Run full Vitest suite (including UI tests)
pnpm test

# Lint codebase
pnpm lint

# Check code formatting
pnpm format:check

# Next.js production build
pnpm build
```

---

## 7. Accessibility & Security Guarantees

1. **Semantic Landmarks**: `<main id="main-content">`, `<header role="banner">`, `<footer role="contentinfo">`, `<section>`, `<article>`, `<aside>`, and `<blockquote>`.
2. **Keyboard Navigation**: Form inputs support `⌘ + Enter` / `Ctrl + Enter` submission. Full focus rings are enabled on all interactive elements.
3. **Safe Outbound Links**: All external source links strictly enforce `target="_blank"` and `rel="noopener noreferrer"`.
4. **Deterministic Integrity**: The frontend never invents or renders citations client-side. Only quotes validated with `EXACT_MATCH_VERIFIED` or `NORMALIZED_MATCH_VERIFIED` by the backend are displayed.
5. **Zero Client Secrets**: No API keys are exposed to the client bundle.
