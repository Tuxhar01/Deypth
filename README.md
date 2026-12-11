# Deypth

> **Evidence & Narrative Intelligence Platform — Beyond what is said.**
> V1 Release (Silicon Valley Buildathon 2026)

---

## Project Vision & Philosophy

Ghostwriter investigates potentially misleading content by identifying **missing, omitted, outdated, or manipulated context**.

Unlike conventional fact-checking tools that primarily classify claims as binary true/false, Ghostwriter reconstructs what was lost between the original evidence and circulating versions.

### Signature Capability: Missing Context Detection

Ghostwriter explicitly models and detects the five primary structural context-gap categories:

1. **Missing Qualifiers**: Omits conditional clauses, sample restrictions, margins of error, or scope limitations.
2. **Omitted Time Periods**: Omits historical duration, specific baseline intervals, or presents outdated figures as current.
3. **Changed Denominators**: Alters the reference base, population scale, absolute vs. percentage counts, or currency adjustments.
4. **Selective Cropping**: Truncates visual, tabular, or diagrammatic information to remove clarifying or contradictory data.
5. **Missing Surrounding Text**: Truncates immediate conversational or textual antecedents and consequents.

---

## Core Engineering Principles

- **No Fabricated Evidence or Citations**: Every citation must resolve to an archived source and cryptographically/positionally verified text span.
- **Separate Factual Accuracy from Misleading Framing**: A factually true statement can still be framed in a deeply misleading manner through context omission.
- **Source Lineage & Independent Corroboration**: Track primary sources through secondary reporting chains to identify circular reporting.
- **Calibrated Uncertainty**: Never use raw LLM self-reported confidence as calibrated confidence; explicitly represent insufficient evidence.
- **Zero-Trust Retrieval & Strict SSRF Security**: Treat retrieved content as untrusted; enforce strict network boundaries (RFC 1918 blocks, cloud metadata IP guards).
- **Deterministic Verification**: Exact string matches and SHA-256 span verification are executed deterministically, separate from AI inference.
- **Maintainability & Testability**: Complete type safety, strict mode, zero speculative code, and comprehensive automated test coverage.

---

## Workspace Structure

The project is structured as a TypeScript monorepo using `pnpm` workspaces:

```text
ghostwriter/
├── apps/
│   └── web/                   # Next.js web application (App Router)
├── packages/
│   ├── core/                  # Domain models, context gap schemas, pipeline contracts
│   ├── verification/          # Deterministic text span & cryptographic hash verification
│   ├── providers/             # Provider interfaces, adapters, and SSRF security guards
│   ├── db/                    # Database schemas, migrations, and connection configuration
│   └── evaluation/            # Benchmark datasets, test fixtures, and evaluation harness
├── docs/
│   ├── architecture.md        # Architecture specification and end-to-end data flow
│   ├── implementation-status.md # Implemented, mocked, and pending tracking matrix
│   └── decisions/             # Architecture Decision Records (ADRs)
│       └── 0001-monorepo.md   # ADR on pnpm monorepo structure
├── .env.example               # Environment variables template
├── eslint.config.mjs          # Root ESLint configuration (v9 flat config)
├── pnpm-workspace.yaml        # pnpm workspace definition
├── tsconfig.base.json         # Shared strict TypeScript configuration
└── vitest.config.ts           # Vitest root test runner configuration
```

---

## Getting Started

### Prerequisites

- **Node.js**: `v22.x` or higher (verified with `v22.17.0`)
- **pnpm**: `v10.x` or higher (verified with `v12.21.0`)

### Installation

```bash
# Clone the repository
git clone <repository-url>
cd GhostWriter

# Install workspace dependencies
pnpm install

# Setup local environment variables
cp .env.example .env.local
```

### Development & Operational Commands

| Command                              | Action                                                       |
| :----------------------------------- | :----------------------------------------------------------- |
| `pnpm run build`                     | Builds the Next.js production web application                |
| `pnpm run typecheck`                 | Typechecks all packages and apps with TypeScript strict mode |
| `pnpm run lint`                      | Runs ESLint across all packages and apps                     |
| `pnpm run lint:fix`                  | Runs ESLint with automatic fixes                             |
| `pnpm run format`                    | Formats all code files with Prettier                         |
| `pnpm run format:check`              | Verifies formatting across all files with Prettier           |
| `pnpm run test`                      | Runs the full Vitest automated test suite                    |
| `pnpm --filter @ghostwriter/web dev` | Starts the Next.js development server                        |

---

## Investigation Pipeline Overview

The complete Ghostwriter pipeline progresses through 10 distinct stages:

```mermaid
flowchart LR
    A["1. Input (Text/URL/Screenshot)"] --> B["2. Claim Extraction"]
    B --> C["3. Claim Relationships"]
    C --> D["4. Source Discovery"]
    D --> E["5. Evidence Collection"]
    E --> F["6. Quality & Lineage Analysis"]
    F --> G["7. Claim-Source Comparison"]
    G --> H["8. Missing Context Detection"]
    H --> I["9. Deterministic Verification"]
    I --> J["10. Investigation Report"]
```

---

## V1 Release Scope & Known Limitations

- **Implemented Modules:** Investigate, Lens (contextual & numerical reasoning), Challenge (counterevidence & scope testing), Trace (interactive evidence graph & list view), Compare, Editorial Review, and Workspace Library (PostgreSQL persistence, exports, expiring shares).
- **Deterministic-Only Compare:** Semantic adjudication (`compare-adjudication/v1`) is blocked by qualification gates; Compare executes deterministic numerical, negation, and scope checks and marks non-deterministic semantic pairs as unresolved.
- **Demo & Judge Access:** Public demo investigations are gated by `DEMO_ACCESS_KEY` (`x-demo-access-key` / modal prompt). Bundled curated demonstration fixtures are explicitly labelled as offline fixtures and separated from live investigations.
