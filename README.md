# 🔎 Deypth

### Beyond what is said.

**Evidence & Narrative Intelligence Platform**

*Because the truth isn't always missing. Sometimes, it's the context.*

[![Live App](https://img.shields.io/badge/🌐_LIVE-Explore_Deypth-0B776E?style=for-the-badge)](https://deypth-web.onrender.com/)
[![Source](https://img.shields.io/badge/⌘_SOURCE-GitHub-24292F?style=for-the-badge)](https://github.com/Tuxhar01/Deypth)
![Release](https://img.shields.io/badge/🚀_RELEASE-V1-C9A66B?style=for-the-badge)
![Buildathon](https://img.shields.io/badge/🏆_EVENT-Silicon_Valley_Buildathon_2026-4B5563?style=for-the-badge)

---

## 🕵️ The case of the missing context

> **A statement can be factually accurate—and still lead you to the wrong conclusion.**

Imagine reading:

**"Unemployment dropped by 20%."**

Sounds convincing.

But what if the actual change was from 10% to 8%? That's a **2-percentage-point drop**, or a **20% relative reduction**.

Both calculations are valid. They communicate different things.

Now imagine the baseline, timeframe, or affected population was omitted entirely.

That's the problem Deypth investigates.

**Not just whether a claim is true. But whether the evidence, framing, and context tell the complete story.**

---

## 🚀 Enter the investigation room

**🌐 [Launch Deypth](https://deypth-web.onrender.com/) · 💻 [Explore the code](https://github.com/Tuxhar01/Deypth)**

*An independent project built for Silicon Valley Buildathon 2026.*

### 🧭 Your investigation toolkit

| | Module | Your mission |
|---|---|---|
| 🔍 | **Investigate** | Break down statements into atomic claims and evaluate supporting evidence. |
| 🧠 | **Lens** | Find missing context, questionable comparisons, and numerical inconsistencies. |
| ⚔️ | **Challenge** | Test conclusions against counterevidence and alternative interpretations. |
| 🕸️ | **Trace** | Explore the connections between claims, sources, and evidence in an interactive graph. |
| ⚖️ | **Compare** | Examine numerical, negation, and scope differences across documents. |
| 📝 | **Editorial Review** | Review content and findings through a dedicated editorial workspace. |
| 📚 | **Library** | Return to previous investigations, manage history, and access exports or shares. |

**One platform. Seven connected perspectives. A more inspectable investigation.**

---

## 🧩 Five ways context disappears

Deypth uses a structured taxonomy of context gaps.

| Signal | What to look for |
|---|---|
| 🧷 **Missing qualifiers** | Conditions, uncertainty, restrictions, and caveats that change a claim's meaning. |
| ⏳ **Omitted time periods** | Missing dates, baselines, comparison windows, or outdated information. |
| 📊 **Changed denominators** | Shifts between absolute and relative values, reference populations, and measurement bases. |
| ✂️ **Selective cropping** | Missing portions of images, tables, charts, or diagrams. |
| 💬 **Missing surrounding text** | Quotations detached from the sentences that explain or qualify them. |

The purpose isn't to manufacture doubt.

It's to identify **which contextual questions the available evidence can—and cannot—answer**.

---

## 🧬 Under the microscope: How Deypth works

An investigation moves through ten stages, from submitted content to an inspectable report.

```mermaid
flowchart TD
    A["📥 Input ingestion"] --> B["🧩 Atomic claim extraction"]
    B --> C["🔗 Claim relationships"]
    C --> D["🌐 Source discovery"]
    D --> E["📚 Evidence collection"]
    E --> F["🧬 Quality & lineage"]
    F --> G["⚖️ Claim–source comparison"]
    G --> H["🧠 Missing-context detection"]
    H --> I["🔐 Deterministic verification"]
    I --> J["📋 Investigation report"]
```

### 🤖 AI proposes. Verification decides.

Deypth separates AI-assisted reasoning from deterministic evidence checks.

AI helps extract claims, identify relationships, and analyze relevant material.

The verification layer checks proposed quotations against archived source content using positional matching and SHA-256-based integrity mechanisms.

**A model-generated quotation is not automatically accepted as evidence.**

That distinction is fundamental to the platform's design.

---

## 🛡️ Built around evidence, not confidence theater

**🔐 Verifiable citations**

Evidence should resolve to archived source content and a verifiable passage—not an invented quotation.

**🧬 Source lineage**

Multiple websites repeating the same original report are not necessarily independent sources.

**🎭 Facts versus framing**

Factual accuracy and contextual completeness are evaluated as separate questions.

**🎯 Explicit uncertainty**

Insufficient evidence is a valid outcome. Raw LLM self-reported confidence is not treated as calibrated confidence.

**🚧 Zero-trust retrieval**

External content is treated as untrusted. Retrieval includes SSRF-oriented safeguards against private-network and metadata-service access.

**🧪 Testable by design**

Typed contracts, deterministic verification, evaluation fixtures, and automated tests help keep the pipeline inspectable.

---

## 🏗️ Inside the engine

Deypth is organized as a TypeScript monorepo using `pnpm` workspaces.

```text
deypth/
│
├── 🌐 apps/
│   └── web/                  Next.js application
│
├── 📦 packages/
│   ├── core/                 Domain models & contracts
│   ├── verification/         Evidence span verification
│   ├── providers/            AI, search, fetch & security
│   ├── db/                   Persistence & migrations
│   └── evaluation/           Fixtures & evaluation harness
│
├── 📖 docs/
│   ├── architecture.md
│   ├── implementation-status.md
│   └── decisions/
│
├── .env.example
├── pnpm-workspace.yaml
├── tsconfig.base.json
└── vitest.config.ts
```

**⚡ Technology:** Next.js · TypeScript · PostgreSQL · pnpm · Vitest

The architecture keeps domain logic, provider integrations, verification, and persistence separated so that critical investigation behavior can be tested independently of the interface.

---

## 💻 Run your own investigation lab

### 📋 Prerequisites

- Node.js 22+
- pnpm 10+
- Required provider and database configuration

### 🛠️ Installation

```bash
git clone https://github.com/Tuxhar01/Deypth.git
cd Deypth

pnpm install

# Configure environment variables
cp .env.example .env.local

# Start the development server
pnpm --filter @deypth/web dev
```

Configure `.env.local` using `.env.example`. Never commit secrets or API credentials.

### 🧪 Developer commands

| Command | Action |
|---|---|
| `pnpm run build` | 🏗️ Production build |
| `pnpm run typecheck` | 🔎 TypeScript validation |
| `pnpm run lint` | 🧹 Lint checks |
| `pnpm run format:check` | 📐 Formatting checks |
| `pnpm run test` | 🧪 Automated tests |
| `pnpm --filter @deypth/web dev` | 🚀 Start development |

---

## 🚦 The reality check — V1 limitations

Deypth is a working V1 release, not an infallible truth engine.

**⚖️ Compare is intentionally constrained.** Deterministic numerical, negation, and scope checks are supported. Broader semantic adjudication remains behind qualification gates; unresolved pairs are not presented as confirmed conclusions.

**🌐 Evidence coverage has limits.** Some sources may be inaccessible, incomplete, or insufficient for a reliable conclusion.

**🧪 Offline fixtures are labelled.** Curated demonstration examples are distinguished from live investigations.

**🔑 Demo access may be restricted.** Public demo investigations can require a `DEMO_ACCESS_KEY`; authenticated or configured access may be necessary for other workflows.

For the detailed implementation matrix, see [`docs/implementation-status.md`](docs/implementation-status.md).

---

## 🏆 Silicon Valley Buildathon 2026

<text color="secondary">An independent, solo-built project.</text>

Deypth was created around a question:

**What if fact-checking didn't stop at the verdict?**

The aim is to make the path from a statement to its evidence more transparent—and to expose contextual gaps that binary labels alone can miss.

The long-term direction is a system where investigations are not merely generated, but **traceable, inspectable, and open to challenge**.

---

### 🔎 Deypth

**Beyond what is said.**

*Don't just read the claim. Investigate the context.*
