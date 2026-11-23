# 1. Monorepo Repository Structure

Date: 2026-11-23

## Status

Accepted

## Context

Ghostwriter v2 is an AI-powered investigation system combining deterministic verification, ML/LLM pipelines, web application interfaces, database state, provider integrations, and benchmark evaluation suites.

We evaluated three potential repository architectures:

1. **Polyrepo**: Independent git repositories for the frontend, core pipeline, and verification utilities.
2. **Single Unstructured Application**: Monolithic Next.js project with mixed frontend and backend pipeline logic in subfolders.
3. **Pnpm Workspaces Monorepo**: Single repository partitioned into focused packages (`packages/*`) and applications (`apps/*`) sharing common tooling.

## Decision

We chose a **pnpm workspaces monorepo** with the following directory boundaries:

- `apps/web`: Next.js frontend application (App Router).
- `packages/core`: Pure domain models, Zod schemas, and pipeline contracts with zero heavy runtime dependencies.
- `packages/verification`: Deterministic verification logic (cryptographic hashes, character offset boundaries).
- `packages/providers`: External provider adapters (LLM, search, fetch) and network security controls (SSRF guard).
- `packages/db`: Database schemas, migrations, and repository access layers.
- `packages/evaluation`: Benchmark datasets, test fixtures, and evaluation harnesses.
- `docs`: Architecture documentation, ADRs, and implementation trackers.

## Consequences

### Positive

- **Strong Separation of Concerns**: Strict boundary between deterministic verification (`packages/verification`) and untrusted external providers (`packages/providers`).
- **Pipeline Reusability**: The core domain contracts and verification engine can be consumed by CLI tools, background workers, or evaluation scripts without importing frontend dependencies.
- **Fast and Strict Tooling**: pnpm hard links prevent phantom dependencies and ensure atomic dependency isolation.
- **Unified CI/CD**: Single command invocation for repository-wide typechecking, linting, formatting, and unit testing.

### Negative / Trade-offs

- Slightly higher initial configuration overhead for workspace package linking and TypeScript project references.
- Requires workspace-aware build scripts and package naming conventions (`@ghostwriter/*`).
