# Security, privacy and data handling

_Last updated: 2026-12-06 (Phase 6)._ The rules in `.kiro/steering/security.md` apply. This document describes how Phase 6 meets them for persistence, authentication and private workspaces.

## 1. Two access modes

| Mode              | Who                         | How a report is reached                                                       | Stored                                             |
| ----------------- | --------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------- |
| Public demo       | Anyone with the demo key    | Synchronous `POST /api/investigations`; demo gallery fixtures are public      | Only when `DATABASE_URL` is set, as `LEGACY_TOKEN` |
| Private workspace | Signed-in, allowlisted user | `/api/workspace/*` with a session cookie, or `/api/shared` with a share token | Always, as `OWNER`                                 |

The modes are separate. `GET /api/investigations/{id}` never serves an `OWNER` record, even with a valid legacy token; it answers exactly as for a missing id. Workspace endpoints never serve `LEGACY_TOKEN` records. Demo access keys play no part in workspace access, and sessions play no part in the demo endpoint.

## 2. Authentication

**Choice: Better Auth 1.7.29 (MIT), self-hosted, OAuth only, database sessions.**

Alternatives evaluated (December 2026):

- **Auth.js / NextAuth v5.** v5 was still labelled beta. The project is now maintained by the Better Auth team and receives security patches only ([announcement](https://github.com/nextauthjs/next-auth/discussions/13252); [July 2026 security update](https://better-auth.com/blog/security-update-july-2026)). The separately published database adapters are marked as no longer maintained ([Auth.js integrations](https://authjs.dev/getting-started/integrations)).
- **Neon Auth.** Neon's managed authentication is now built on Better Auth and stores users and sessions in the Neon database. The free plan covers 60,000 monthly active users per project ([Neon Auth overview](https://neon.com/docs/auth/overview); [plans](https://neon.com/docs/introduction/plans)). It ties sign-in to one database vendor and adds a managed service that sees every sign-in. Self-hosting the same library keeps both portable.
- **Better Auth (self-hosted).** It is maintained, open source and has no service fees. It stores sessions server-side in our PostgreSQL ([session management](https://better-auth.com/docs/concepts/session-management)) and validates origins and OAuth state on its own endpoints.

Configuration (`apps/web/src/lib/auth/server.ts`):

- **Sign-in.** OAuth only: GitHub, and Google when configured. Email and password sign-in is disabled. `auth_accounts.password` is constrained to NULL in the database.
- **Sessions.** Each session is a row in `auth_sessions`, referenced by a signed, HTTP-only, `SameSite=Lax` cookie (`deypth.session_token`). The cookie is `Secure` in production and whenever the app URL is https. Sessions last 7 days and slide when used (refreshed at most daily). The cookie cache is disabled, so every request checks the database.
- **Revocation.** Deleting the row ends the session immediately. Sign-out deletes the current session, `DELETE /api/account/sessions` deletes all of the user's sessions, and account deletion deletes everything.
- **Forged, unsigned, wrongly signed, expired and revoked cookies** all resolve to "signed out". Tests run these cases against Better Auth itself on the emulator.
- **OAuth tokens.** Provider tokens are encrypted at rest (`encryptOAuthTokens`). Implicit account linking is disabled.
- **Client IP.** IP addresses are stored with sessions and used for Better Auth's rate limit only when `TRUST_PROXY=true`. Otherwise IP tracking is off.
- **Signup policy.** `WORKSPACE_ALLOWED_EMAILS` restricts signup and use to listed addresses, enforced at user creation and on every request. Production requires the allowlist or an explicit `WORKSPACE_OPEN_SIGNUP=true`, because every account spends the shared zero-cost provider quota.
- **Secret.** `BETTER_AUTH_SECRET` must be at least 32 characters. It comes from the environment only.

## 3. CSRF and request integrity

- Better Auth validates the origin on its own endpoints only when cookies are present. Acceptance testing showed that a cookieless sign-in started from a foreign origin was accepted (200). Every `POST /api/auth/*` now also passes `checkSameOrigin`, so sign-in and sign-out started from another site, or without an `Origin` header, are refused (403). OAuth callbacks are GET redirects from the provider and rely on the server-side OAuth state instead.
- Workspace mutations (submit, cancel, delete, share, revoke, account deletion, sign out everywhere) also require an `Origin` header equal to the configured app origin. Without an `Origin` header they require `Sec-Fetch-Site: same-origin`. Everything else is refused with `403 CSRF_REJECTED`.
- The session cookie is `SameSite=Lax`, so cross-site subrequests do not carry it.
- Account deletion requires the header `X-Confirm-Delete: DELETE MY ACCOUNT` and a session created within the last 24 hours.

## 4. Ownership and isolation

- The owner id comes only from the server-side session lookup. Request bodies are parsed with a schema that has no owner field, so a client-supplied `ownerId` is ignored. A test asserts this.
- Every workspace query includes `owner_id = <session user>`. Another user's investigation and a missing id produce byte-identical `404 INVESTIGATION_NOT_FOUND` responses for status, report, cancel, share list, share creation and deletion. Malformed ids are also 404. Tests compare the two cases directly.
- The database adds composite foreign keys (jobs and shares to `(investigation_id, owner_id)`) and the `access_mode` CHECK. Row-level security is not used; `docs/database.md` §6 explains why.
- Mutation testing: removing the owner filter from the job lookup makes four isolation tests fail.

## 5. Share tokens

- A share token is 32 random bytes (base64url) and is returned once. Only its SHA-256 is stored.
- Every share expires: 7 days by default, 30 at most. Revocation takes effect immediately.
- The share link carries the token in the URL fragment (`/shared#<token>`). Browsers do not send the fragment to the server or in `Referer` headers. The page removes it from the address bar and sends it in `X-Share-Token`. Shared responses carry `Referrer-Policy: no-referrer` and `Cache-Control: private, no-store`.
- Unknown, expired and revoked tokens produce the same 404.

## 6. Caching

Every workspace and share response carries `Cache-Control: private, no-store, no-cache, must-revalidate` and `Vary: Cookie`. Only public demo gallery fixtures are cacheable. Reports are not cached in process memory.

## 7. Logging and errors

- Logs carry event codes, ids, counts, durations and error classes. They never contain input text, report content, queries, URLs, share tokens, access tokens, session tokens, email addresses or provider and database error messages. Database errors can echo row values, so persistence and retrieval failures log the error class only. The earlier `console.error(err)` calls in persistence and retrieval were replaced.
- A test runs submissions (including a failing one), sharing and share lookups with logging captured, and asserts that a confidential marker string, the report text, the share token, the auth secret, the OAuth client secret, the session cookie value and the user's email never appear.
- Error responses use fixed messages. Validation errors do not echo submitted text. A rejected database URL is reported by code only.

## 8. Database transport

TLS always verifies the certificate chain and host name (`rejectUnauthorized: true`). Production refuses to connect without TLS. `sslmode=no-verify` is refused. TLS parameters are stripped from the URL so they cannot override the policy. `DB_SSL_CA` can supply a CA bundle. This replaces the earlier `rejectUnauthorized: false`.

## 9. Privacy

- **Private by default.** Workspace investigations are visible only to their owner unless shared.
- **Deletion.** Deleting an investigation removes its evidence rows, snapshots, report, job and shares. Deleting an account removes all of the user's data. Ledger rows outlive a deleted investigation (without its id) until account deletion or ledger retention, so deletion cannot be used to reset quota. They hold no content.
- **Retention.** Saved investigations are kept until the owner deletes them. Unsaved investigations expire 7 days after creation (`UNSAVED_RETENTION_DAYS`). Anonymous demo records expire after 7 days. Share links expire independently (1 to 30 days) and are revocable; they end when their investigation is deleted or expires. Ledger rows are kept 35 days. Purges never touch an investigation with a queued or running job, and re-check the saved flag under a row lock. See `docs/database.md` §9.
- **No cross-user evidence reuse.** Sources, snapshots and spans belong to one investigation (composite keys from 001). Nothing is shared or cached across users.
- **Backups.** Deleted data can remain in provider backups until they expire. On the Neon free plan, instant restore history covers 6 hours (capped at 1 GB of changes), and there is 1 manual snapshot ([Neon free plan](https://neon.com/faqs/free-plan-limits-and-quotas)). A manual snapshot taken before a deletion keeps the data until that snapshot is deleted. Render's free web service keeps no application data: its filesystem is ephemeral.

## 10. Private storage is not confidential processing

A private workspace controls who can read a stored report. It does not make the investigation confidential. The statement, and search queries derived from it, go to the same model and search providers as a public demo run. Some free tiers allow the provider to use and human-review submitted content; unpaid Gemini is one ([provider constraints](../.kiro/steering/provider-constraints.md)). Confidential routing remains disabled. The workspace UI says this next to the input. Do not submit confidential drafts.

## 11. What this does not cover

- Authentication was tested against Better Auth with forged and real signed cookies on the emulator. The OAuth redirect and callback were not exercised against GitHub or Google, because that needs owner credentials and live calls.
- The per-IP throttle and process allowance remain in memory and per instance. The workspace adds durable per-user and all-user allowances in the database.
- No penetration test or live security test was run.

## 12. Multi-format ingestion (Phase 7)

- **Fetching.** URL previews use `SafeContentFetchProvider.fetchRawDocument`, with the same guarantees as evidence fetching: https only, private and reserved addresses blocked, DNS checked at lookup and at connection, redirects revalidated, one deadline for the chain, cancellation by the request signal, and textual content only. Phase 7 adds bounded decoding of gzip, deflate and br (received and decoded bytes are limited separately, so a compressed bomb is stopped), rejection of URLs with embedded credentials, and no cookies or credentials on any request. http URLs stay refused; the brief's request for http was not followed, because loosening the fetcher is not allowed. Logins, paywalls and bot checks are never bypassed, and there is no headless browser.
- **Parsing.** HTML goes through linkedom, which executes no scripts and loads no subresources. Active elements are removed before Readability. PDFs open with eval, XFA, font-face injection, auto-fetch, streaming and range requests disabled, and the PDF.js viewer (the only place document JavaScript could run) is not loaded. Images are validated from their header (magic bytes, size, dimensions, decoded pixels) before decoding.
- **Files stay in the browser.** PDFs and images are parsed on the user's machine with locally hosted PDF.js and Tesseract assets; no CDN is contacted. The server receives only the confirmed text blocks, so it labels their file hash and metadata `CLIENT_REPORTED` and refuses any claim of server verification.
- **Attestation.** A URL preview carries an HMAC-SHA-256 attestation. The key is derived from `BETTER_AUTH_SECRET` with a fixed label. The attestation is bound to the owner and a digest of the server-established fields, expires after 30 minutes, and is compared in constant time.
- **Prompt injection.** Document text is untrusted and reaches the model through the existing fences. The bounding controls are deterministic: claims and evidence must match text verbatim, model output never chooses URLs, tiers, offsets or hashes, and the input extraction policy withholds verdicts that depend on uncertain OCR. An adversarial test runs a model that obeys an injected instruction (see `docs/phase-7-acceptance-report.md` §5).
- **Resource limits.** Per-user preview throttle (20 per 10 minutes); one URL extraction at a time per process; 2 MB request bodies for document submissions; extraction limits in `packages/ingestion/src/limits.ts`.
- **Logging.** Preview failures log only the error class. Document text, file names, URLs, attestations and file hashes are never logged; a test captures all console output to check this.
- **Confidentiality.** Extracted text goes to the same model and search providers as any investigation. A PDF or screenshot is not processed more privately than typed text (§10).

## 13. Lens, Challenge and Trace (Phase 8)

- **Challenge fetching** uses the same SSRF-safe fetcher.
- **Search queries** are deterministic templates. Search operators and URLs are stripped from any model or claim text used in a query.
- **Model output never chooses** URLs, tiers, offsets, hashes or relations.
- **Ownership.** Owner scoping and composite foreign keys apply to Challenges. Challenges cannot be shared, nested or listed as investigations.
- **Integrity.** Results are stored with a digest and re-verified on read.
- **Logs** carry ids, counts and categories only. A test checks that no claim text, query or URL is logged during a Challenge.
- **Rendering.** Trace labels and source text are rendered as React text, never as HTML.
- **Confidentiality.** A Challenge sends the claim and derived queries to the same providers as an investigation, and the cost disclosure says so.
