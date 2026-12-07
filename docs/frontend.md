# Ghostwriter v2 — Premium SaaS Frontend & Motion System (Step 6C & 6C.1)

_Document version: 2.2.0 — Step 6C.1: Scroll-Linked Storytelling, Credibility Corrections & Premium UX Refinement_

This document specifies the user interface, motion system, storytelling architecture, and component hierarchy for Ghostwriter v2, implemented using Next.js 15 App Router (`apps/web`).

---

## 1. Design Concept: "The Signal Lab"

Ghostwriter v2 is designed as a serious evidence investigation terminal, engineered specifically to separate real evidence signals from noise, viral framing, and contextual omissions.

Rather than presenting a chatbot or generic AI dashboard, the platform fuses:

- **High-End Intelligence Software**: Precision crosshairs, telemetry readouts, cryptographic hashes, and radar scanning.
- **Investigative Journalism Rigor**: Dual-axis assessment separating atomic factual veracity from framing fidelity.
- **Modern Premium SaaS Aesthetics**: Influenced by the restrained polish of Linear, Raycast, and Stripe.
- **Scientific Humility & Honest Credibility**: Avoids inflated claims like "zero hallucinations" or "absolute truth guarantees". Accurately represents deterministic span matching, SHA-256 snapshot fingerprinting, and explicit uncertainty reporting.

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
- **Citation Quotations**: Prominent blockquotes (`font-size: 1.05rem`, `line-height: 1.7`, soft white on deep graphite background with emerald accent borders).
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
│   ├── HeroSignalVisual.tsx          # "The Signal Lab" SVG/CSS terminal visualizer (illustrative simulation)
│   ├── InvestigationWorkspace.tsx    # State coordinator & network lifecycle orchestrator
│   ├── ClaimInput.tsx                # Refined textarea, character counter, sample claim chips, boundary notice
│   ├── InvestigationProgress.tsx     # Monospace digital timer, radar sweep, pipeline phase pills
│   ├── InvestigationSummary.tsx      # 2-column wide desktop report with telemetry sidebar & hierarchy strip
│   ├── ClaimAssessmentCard.tsx       # Extracted claim veracity & framing cards
│   ├── EvidenceCitationCard.tsx      # Blockquote quotation, exact match badge, SHA-256 disclosure in details
│   ├── SourceCard.tsx                # Retrieved HTTPS source cards, trust tier, snapshot hash
│   ├── InvestigationError.tsx        # Structured error handler (503, 504, 400, network error)
│   ├── ScrollStorytelling.tsx        # "From Claim to Evidence" scroll-linked 5-stage interactive journey
│   ├── DifferentiationMatrix.tsx     # Objective workflow comparison table (heuristics vs Signal Lab)
│   ├── ContextGapsSection.tsx        # The 5 structural context-gap categories
│   └── SiteFooter.tsx                # Silicon Valley Buildathon 2026 footer & guarantees
└── lib/
    ├── api-types.ts                  # Zod request, response, citation, source, and error schemas
    ├── env.ts                        # Client & server environment configuration loader
    ├── investigation-service.ts      # Pipeline execution service with timeout guards
    └── status-labels.ts              # Human-readable labels, descriptions, and status metadata
```

---

## 4. Scroll-Linked Storytelling ("From Claim to Evidence")

The storytelling section (`ScrollStorytelling.tsx`) illustrates Ghostwriter's 5-stage investigation pipeline through a synchronized scroll-and-tab interaction model:

### 4.1 Architecture & Synchronization Logic

- **IntersectionObserver Driven**: Step cards are tracked via `IntersectionObserver` with root margin `-25% 0px -40% 0px` for smooth, GPU-friendly progress updates without layout thrashing.
- **Bidirectional Support**: Supports forward scrolling, reverse scrolling, and direct tab clicks.
- **Jitter Prevention**: Programmatic tab click scrolling sets a transient flag (`isTabClickScrollingRef`) to prevent observer race conditions during `scrollIntoView`.
- **Desktop Sticky Terminal**: On viewports $\ge 900\text{px}$, the explanatory cards scroll in the left column (`storytelling-steps-col`) while the right column (`storytelling-sticky-col`) remains pinned at `position: sticky; top: 96px;`.
- **Mobile Responsive Fallback**: On viewports $< 900\text{px}$, the sticky column is hidden and each card renders an inline data preview card (`mobile-step-visual`), preventing awkward horizontal overflows.

### 4.2 Dynamic Stage Visuals

Each pipeline phase renders a dedicated visual graphic on the illustration surface:

1. **01 Ingestion & Decomposition**: Raw input banner flowing into atomic cards (`SUBJECT`, `EVENT / ACTION`, `TARGET DATE`).
2. **02 Source Discovery**: Autonomous search bar querying Tavily, flowing into discovered outlet authority badges with trust tiers.
3. **03 HTTPS Snapshot Hashing**: SSRF-guarded fetch card with cryptographic SHA-256 fingerprinting stamp.
4. **04 Contextual Comparison**: Dual-panel comparison showing candidate quote alignment against context gap detectors.
5. **05 Deterministic Verification**: Verified span bracket `[startOffset – endOffset]` with SHA-256 hash match indicator.

---

## 5. Credibility Corrections & Marketing Disciplines

In Step 6C.1, all marketing copy and product representations were rigorously audited to align with true technical boundaries:

| Old / Overconfident Claim              | Corrected Implementation Copy                               | Rationale                                                                                                          |
| :------------------------------------- | :---------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------- |
| "Zero hallucinations"                  | "Deterministically verified quotations"                     | Ghostwriter deterministically verifies quote spans; it does not claim external sources are universally infallible. |
| "Immutable snapshots"                  | "SHA-256 fingerprinted snapshots"                           | Correctly describes cryptographic content hashing rather than making absolute immutability claims.                 |
| "Mathematical verification guarantees" | "Byte-exact quotation matching & traceable provenance"      | Accurately describes string span matching and hash comparison without mathematical overstatement.                  |
| "From Claim to Verifiable Truth"       | "From Claim to Evidence: The Traceable Investigation Trail" | Emphasizes evidence traceability and auditability rather than claiming absolute universal truth.                   |
| "LIVE INSTRUMENT"                      | "ILLUSTRATIVE SIMULATION"                                   | Clarifies that the hero visualizer is an architectural model, not live pipeline telemetry.                         |
| Competitor bashing in matrix           | Objective workflow characteristics comparison               | Compares heuristic methods with deterministic verification objectively.                                            |

---

## 6. Premium Investigation Workspace (2-Column Desktop Layout)

Once an investigation concludes, results are presented in a wide (`max-width: 1320px`), responsive 2-column grid:

- **Left Primary Column (~65% width)**:
  - **Verdict Header**: High-level verdict banner (`COMPLETED`, `PARTIAL_FAILURE`, `INSUFFICIENT_EVIDENCE`).
  - **Assessment Hierarchy Strip**: Immediate visual synthesis displaying:
    1. The submitted claim quote.
    2. Human-readable Factual Veracity badge (`Factually Accurate`, `Partially Accurate`, etc.).
    3. Human-readable Framing Fidelity badge (`Accurately Framed`, `Misleading Omission`, etc.).
    4. Verified Evidence counts ($N$ citations / $M$ sources).
  - **Executive Summary**: Clear analytical synthesis of the investigation findings.
  - **Extracted Claims**: Atomic claims breaking down factual accuracy vs framing distortions.
  - **Verified Evidence Citations**: Emerald-bordered blockquotes (`1.05rem`), exact match verification badges, verified outlet links, and collapsible cryptographic provenance disclosures in `<details>` (`startOffset`, `endOffset`, span SHA-256, verification boundary disclaimer).
- **Right Telemetry Sidebar (~35% width)**:
  - **Investigation Metrics**: Human-readable factual status, human-readable framing status, duration in seconds, model provenance (`gemini-3.1-flash-lite`), persistence status.
  - **Partial Failure Warning**: Alert for transient provider errors on secondary sources while highlighting preserved evidence.
  - **Uncertainty Notes**: Calibrated ambiguity and limitation disclosures.
  - **Retrieved Web Sources**: HTTPS source documents, editorial authority tiers, and snapshot SHA-256 hashes.
  - **Action Controls**: "Investigate Another Claim" and "Copy Report Summary" with instant copy feedback.

---

## 7. Local Development & Verification

### 7.1 Prerequisites & Keys

Ensure credentials exist in `apps/web/.env.local`:

```env
GEMINI_API_KEY=your_gemini_api_key_here
TAVILY_API_KEY=your_tavily_api_key_here
SEARCH_PROVIDER=tavily
```

### 7.2 Quality Verification Commands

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

## 8. Accessibility & Security Guarantees

1. **Semantic Landmarks**: `<main id="main-content">`, `<header role="banner">`, `<footer role="contentinfo">`, `<section>`, `<article>`, `<aside>`, and `<blockquote>`.
2. **Keyboard Navigation**: Form inputs support `⌘ + Enter` / `Ctrl + Enter` submission. Full focus rings are enabled on all interactive elements.
3. **Safe Outbound Links**: All external source links strictly enforce `target="_blank"` and `rel="noopener noreferrer"`.
4. **Deterministic Integrity**: The frontend never invents or renders citations client-side. Only quotes validated with `EXACT_MATCH_VERIFIED` or `NORMALIZED_MATCH_VERIFIED` by the backend are displayed.
5. **Reduced-Motion Preference**: Supports `prefers-reduced-motion: reduce` across all animated components, disabling transitions and GPU rotations.
6. **Zero Client Secrets**: No API keys are exposed to the client bundle.

## 9. Phase 7: document input in the workspace

- **`IngestionPanel`** (`apps/web/src/components/IngestionPanel.tsx`) replaces the workspace text box with tabs for Text, Web page, PDF and Screenshot or image. Files can be picked, dropped or pasted (images). It has no visual redesign; Phase 12 owns styling.
- **Lazy loading.** `apps/web/src/lib/browser-extraction.ts` imports `pdfjs-dist` and `tesseract.js` only when a file is chosen, and starts the OCR worker only when a page or image needs OCR. Workers, WebAssembly cores and the English model load from `/vendor`, which `scripts/copy-vendor-assets.mjs` fills from `node_modules` before `next build` and `next dev`. `public/vendor` is git-ignored.
- **Review before investigation.** Blocks show page, kind, method and OCR confidence; low-confidence words are highlighted with `<mark>`. Blocks can be selected and corrected, with the extracted text shown beside a correction. A counter shows the selection against 5,000 characters, and a confirmation checkbox is required. Failures offer manual text entry.
- **Report.** `InvestigationSummary` shows a "Submitted document" section, and `ClaimAssessmentCard` shows each claim's location and any `INPUT_EXTRACTION_UNCERTAIN` note. The UI and the clipboard text share `lib/input-document-format.ts`.
- **Accessibility.** Tablist semantics, labelled inputs, `role="status"` with `aria-live` for progress, `role="alert"` for errors, native `<progress>`, keyboard operation throughout.
