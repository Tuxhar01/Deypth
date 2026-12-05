---
inclusion: always
---

# Security

## Fetching and SSRF

`SafeContentFetchProvider` is the only way to retrieve source pages. It enforces https only, private and reserved IP blocking, DNS validation at lookup and at connection time (rebinding), redirect revalidation, response size limits and text-only content types. One total deadline covers the whole redirect chain, and the investigation `AbortSignal` cancels DNS, sockets and redirects. Never bypass it. Never loosen these checks.

## Untrusted content and prompt injection

Web pages, page titles, URLs and user text are untrusted. Use `fenceUntrusted` and `sanitizeInlineUntrusted` for anything placed in a prompt, and keep the untrusted-content notice outside the fence. Delimiters reduce risk and do not eliminate it. Never claim otherwise.

The controls that actually bound damage are deterministic: verbatim span verification, schema validation, stance gating, tier-based eligibility, and never letting model output choose URLs, tiers, offsets or hashes. Add an adversarial fixture whenever a new prompt consumes external content.

## Secrets and logging

- API keys come from the environment only. Never log, return or commit them.
- Never log secrets, prompts, user text, source snapshots, search queries, URLs with paths or query strings, or provider error bodies.
- Logs and telemetry carry counts, durations, enum codes and failure categories. Telemetry fields are allowlisted by construction.
- The only free-form telemetry input is the deployed commit, accepted only as hexadecimal.
- Error responses must not echo provider messages or submitted text.

## Provider calls

- Provider and search errors carry a status and category only. Response bodies are never copied into errors, logs or reports.
- Confidential content never reaches a route without a verified data policy, and never falls back to a public route. Search vendors count as routes.
- Router telemetry holds provider ids, model ids and counts only.

## Access control

Demo access key is required in production and compared in constant time. Per-IP throttling and the process allowance are in memory and single instance. Private investigation retrieval requires a hashed access token. `TRUST_PROXY` must reflect the real proxy.

## Out of scope without approval

Rotating secrets, changing environment variables, deploying, pushing, or live security testing.
