# Ghostwriter v2 — Architectural Specification

## 1. System Vision & Objective

Ghostwriter v2 is an investigative platform engineered to detect and expose **contextual distortion**. Traditional automated fact-checkers rely on atomic binary labeling ("True", "False", "Mostly True"). This approach fails when circulating content uses technically accurate numbers or quotes while omitting the contextual boundaries that give them meaning.

Ghostwriter addresses this through **Missing Context Detection**, identifying what was excluded, stripped, or framed out.

---

## 2. The Five Context-Gap Taxonomies

Ghostwriter models omissions under five primary categories:

```mermaid
graph TD
    Root["Context-Gap Taxonomies"]
    Root --> C1["1. Missing Qualifiers"]
    Root --> C2["2. Omitted Time Periods"]
    Root --> C3["3. Changed Denominators"]
    Root --> C4["4. Selective Cropping"]
    Root --> C5["5. Missing Surrounding Text"]

    C1 --- D1["Conditions, sample bounds, confidence intervals"]
    C2 --- D2["Historical baselines, outdated statistics, seasonality"]
    C3 --- D3["Shifting base populations, absolute vs percentage"]
    C4 --- D4["Cropped charts, omitted legend/axes, clipped frames"]
    C5 --- D5["Truncated statements, preceding 'if' clauses"]
```

1. **Missing Qualifiers**: Statements stripped of conditional clauses, sample restrictions, error margins, or regional limitations (e.g., claiming "Drug X increases risk by 300%" while omitting "in mice administered 500x human clinical doses").
2. **Omitted Time Periods**: Omitting historical context, comparing non-comparable timeframes, or circulating outdated statistics as current breaking news.
3. **Changed Denominators**: Misrepresenting statistical ratios by shifting the denominator (e.g., reporting raw numerator spikes during exponential population testing without per-capita normalization).
4. **Selective Cropping**: Cropping visual graphs, tables, or charts to eliminate counter-trends, adjusted baselines, or explanatory footnotes.
5. **Missing Surrounding Text**: Quoting an individual out of context by removing immediate antecedent or consequent qualifiers (e.g., quoting "We will raise taxes" while truncating "...if and only if inflation exceeds 10%").

---

## 3. End-to-End Investigation Pipeline

The target Ghostwriter processing pipeline is structured into 10 deterministic and AI-assisted stages:

```mermaid
sequenceDiagram
    autonumber
    actor User as Investigator / Client
    participant API as Pipeline Orchestrator
    participant Extract as Claim Extraction & Graph
    participant Disc as Source Discovery
    participant Collect as Evidence Collector & SSRF Guard
    participant Quality as Lineage & Quality Analyzer
    participant Comp as Claim-Source Comparator
    participant Detect as Missing Context Detector
    participant Verifier as Deterministic Verifier
    participant Store as Repository / Database

    User->>API: Submit Input (Text, URL, Screenshot)
    API->>Extract: Extract atomic claims & dependency relationships
    Extract-->>API: Claims & Relationship Graph
    API->>Disc: Discover original primary sources & archival records
    Disc-->>API: Target Candidate URLs
    API->>Collect: Fetch & Snapshot Content (with strict SSRF boundaries)
    Collect-->>API: Raw Snapshots & Content Hashes
    API->>Quality: Evaluate source authority, reporting chains, and circularity
    Quality-->>API: Scored Sources & Lineage Tree
    API->>Comp: Cross-examine circulating claims against source text
    Comp-->>API: Identified Gaps & Candidate Spans
    API->>Detect: Classify context gaps into 5 core taxonomies
    Detect-->>API: Classified Context Gaps
    API->>Verifier: Positional offset & SHA-256 span verification
    Verifier-->>API: Cryptographic Verification Records
    API->>Store: Persist Investigation Artifacts
    API-->>User: Investigation Report (with verified evidence citations)
```

### Stage Details

1. **Input**: Ingests raw text, URLs, or image screenshots.
2. **Claim Extraction**: Deconstructs input into discrete atomic claims with offsets.
3. **Claim Relationships**: Maps relationships (supports, contradicts, qualifies, refines) to form an internal claim graph.
4. **Source Discovery**: Queries archival sources, institutional databases, and reputable indexes to identify original materials.
5. **Evidence Collection**: Fetches source documents subject to strict SSRF boundaries, producing immutable cryptographic snapshots (SHA-256).
6. **Source Quality & Lineage Analysis**: Computes provenance and filters out circular reporting.
7. **Claim-Source Comparison**: Compares circulating statements against the full source document to detect omitted information.
8. **Missing Context Detection**: Pinpoints exact omitted spans and categorizes the distortion into the 5 primary taxonomies.
9. **Deterministic Verification**: Verifies text spans and byte offsets against the stored snapshot using non-AI deterministic code.
10. **Investigation Report**: Assembles findings, verified citations, confidence calibrations, and uncertainty statements.

---

## 4. Security & Integrity Architecture

- **Untrusted Content Sanitization**: All content ingested from the web or submitted by users is treated as hostile.
- **SSRF Hardening**: Outbound fetches are intercepted and validated against internal IP ranges (RFC 1918, RFC 3927, loopback, CGNAT, cloud metadata endpoints).
- **Anti-Hallucination Guarantees**: An evidence span is rejected unless its character offsets and SHA-256 match the snapshot.
- **Calibrated Uncertainty**: If primary sources cannot be located or evidence is conflicting, the system emits an explicit `hasSufficientEvidence: false` status with uncertainty notes, rather than guessing.

---

## 5. Architectural Implementation Status

| Component                        | Status      | Location                | Notes                                                    |
| :------------------------------- | :---------- | :---------------------- | :------------------------------------------------------- |
| Workspace Infrastructure         | Implemented | Monorepo root           | pnpm workspaces, TS strict, ESLint 9, Prettier           |
| Domain Models & Contracts        | Implemented | `packages/core`         | Context-gap schemas, pipeline interfaces, Zod types      |
| Deterministic Verification       | Implemented | `packages/verification` | Exact offset matching, SHA-256 calculation & validation  |
| Provider Interfaces & SSRF Guard | Implemented | `packages/providers`    | LLM/Search/Fetch contracts, RFC1918/SSRF validator       |
| Database Contracts & Config      | Implemented | `packages/db`           | Zod configuration schema; table schemas staged for later |
| Evaluation Dataset Schema        | Implemented | `packages/evaluation`   | Benchmark schemas & metrics contract                     |
| Web Application Shell            | Implemented | `apps/web`              | Next.js App Router placeholder page & env validation     |
| AI Pipeline Orchestration        | Pending     | Later Milestone         | Scheduled for implementation in subsequent steps         |
| Full Database Migrations         | Pending     | Later Milestone         | Scheduled for implementation in subsequent steps         |
| Investigation Web UI             | Pending     | Later Milestone         | Scheduled for implementation in subsequent steps         |
