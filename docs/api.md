# Ghostwriter v2 — Investigation API Reference (Step 6A)

_Document version: 2.0.0 — Step 6A: Production-Oriented Investigation API_

This document specifies the backend HTTP API for Ghostwriter v2, implemented using Next.js 15 App Router (`apps/web`).

---

## 1. Route Definition

- **Method**: `POST`
- **Path**: `/api/investigations`
- **Runtime**: Node.js (`export const runtime = 'nodejs'`)
- **Max Execution Duration**: 60 seconds (`export const maxDuration = 60`)

---

## 2. Request Specifications

### 2.1 Headers

| Header         | Value              | Requirement                                                                                               |
| :------------- | :----------------- | :-------------------------------------------------------------------------------------------------------- |
| `Content-Type` | `application/json` | **Required**. Non-JSON content types reject with HTTP 415.                                                |
| `x-request-id` | String / UUID      | _Optional_. Propagated in responses and logs for distributed tracing. Generated automatically if omitted. |

### 2.2 Payload Constraints

- **Raw Request Body Size Limit**: 32 KB (`32 * 1024` bytes). Payloads exceeding this limit reject with HTTP 413.
- **Input Text Length**: 1 to 5,000 UTF-16 characters. Empty or whitespace-only strings reject with HTTP 400.

### 2.3 Request Body Schema

```json
{
  "text": "The James Webb Space Telescope launched on December 25, 2021."
}
```

```typescript
export const InvestigationRequestSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, 'Field "text" cannot be empty or whitespace-only.')
    .max(5000, 'Field "text" exceeds maximum allowed length of 5,000 characters.'),
});
```

---

## 3. Response Contract

All successful investigations return HTTP 200 with `schemaVersion: "2.0.0"`.

### 3.1 Field Semantics

- **`schemaVersion`**: Stable version identifier (`"2.0.0"`).
- **`requestId`**: Client-supplied or server-generated tracing UUID.
- **`investigationId`**: Unique investigation session UUID.
- **`status`**: High-level outcome:
  - `COMPLETED`: Investigation executed and retrieved verified evidence citations.
  - `PARTIAL_FAILURE`: Investigation completed with verified evidence citations, but one or more sources could not be evaluated due to transient upstream provider errors.
  - `INSUFFICIENT_EVIDENCE`: Investigation executed but could not discover exact verifiable quotations.
  - `FAILED`: Fatal internal error occurred.
- **`submittedText`**: The original validated claim text.
- **`durationMs`**: End-to-end execution latency in milliseconds.
- **`modelProvenance`**: Object containing `requestedModel` and `actualModel` (e.g. if remapped for compatibility).
- **`claims`**: Atomic factual assertions extracted from input, with `factualStatus`, `framingStatus`, and optional `contextNotes`.
- **`sources`**: Accessible web sources retrieved during investigation (URLs, titles, trust tiers, SHA-256 snapshot hashes). Raw snapshot texts are strictly excluded.
- **`citations`**: Exact quotation spans verified deterministically against source snapshots (`EXACT_MATCH_VERIFIED` or `NORMALIZED_MATCH_VERIFIED`).
- **`uncertaintyNotes`**: Explicit explanations of ambiguity, conflicting credible sources, or missing publication dates.

### 3.2 Response Example

```json
{
  "schemaVersion": "2.0.0",
  "requestId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "investigationId": "5820e708-26f7-4df8-a9c0-a900e32fc981",
  "status": "COMPLETED",
  "submittedText": "The James Webb Space Telescope launched on December 25, 2021.",
  "generatedAt": "2026-11-23T13:43:01.921Z",
  "durationMs": 28400,
  "modelProvenance": {
    "requestedModel": "gemini-3.1-flash-lite",
    "actualModel": "gemini-3.1-flash-lite"
  },
  "summary": "Investigation concluded across 1 claim(s) with 2 deterministically verified evidence citation(s).",
  "claims": [
    {
      "id": "c869e54a-714a-4a25-a131-7b0f27918451",
      "claimText": "The James Webb Space Telescope launched on December 25, 2021.",
      "factualStatus": "FACTUALLY_ACCURATE",
      "framingStatus": "ACCURATELY_FRAMED",
      "contextNotes": "Temporal uncertainty: One or more evidence sources lack publication dates."
    }
  ],
  "sources": [
    {
      "id": "e21b8a5d-16f5-442a-a92c-5b23d916e781",
      "url": "https://www.stsci.edu/jwst",
      "title": "NASA's James Webb Space Telescope | STScI",
      "trustTier": "PRIMARY_OFFICIAL",
      "snapshotHashSha256": "4a713b10...",
      "retrievedAt": "2026-11-23T13:42:15.112Z"
    }
  ],
  "citations": [
    {
      "id": "18f99e4b-76b9-4a41-b842-88749a0bb3cd",
      "claimId": "c869e54a-714a-4a25-a131-7b0f27918451",
      "sourceId": "e21b8a5d-16f5-442a-a92c-5b23d916e781",
      "sourceUrl": "https://www.stsci.edu/jwst",
      "sourceTitle": "NASA's James Webb Space Telescope | STScI",
      "quotation": "The James Webb Space Telescope (JWST), NASA's flagship infrared observatory... successfully launched on December 25, 2021.",
      "offsets": {
        "startOffset": 1420,
        "endOffset": 1548
      },
      "spanHashSha256": "9a12c85e...",
      "verificationStatus": "EXACT_MATCH_VERIFIED"
    }
  ],
  "uncertaintyNotes": "Temporal uncertainty: One or more evidence sources lack a documented publication date.",
  "hasSufficientEvidence": true,
  "persisted": false,
  "persistenceStatus": "TRANSIENT_NON_PERSISTED"
}
```

---

## 4. Error Responses

Errors conform to `InvestigationErrorResponseSchema`:

| HTTP Status                    | Error Code                      | Description                                                                                                        |
| :----------------------------- | :------------------------------ | :----------------------------------------------------------------------------------------------------------------- |
| **400 Bad Request**            | `MALFORMED_JSON`                | Request body could not be parsed as valid JSON.                                                                    |
| **400 Bad Request**            | `VALIDATION_ERROR`              | Empty text, whitespace-only, or text exceeding 5,000 characters.                                                   |
| **413 Payload Too Large**      | `PAYLOAD_TOO_LARGE`             | Raw request body exceeds 32 KB.                                                                                    |
| **415 Unsupported Media Type** | `UNSUPPORTED_MEDIA_TYPE`        | Missing or non-`application/json` Content-Type header.                                                             |
| **503 Service Unavailable**    | `CONFIGURATION_ERROR`           | Required server credentials (`GEMINI_API_KEY`, Search key) are missing.                                            |
| **503 Service Unavailable**    | `SERVER_BUSY`                   | Instance is at maximum concurrent execution capacity (`MAX_CONCURRENT_INVESTIGATIONS`). Includes `Retry-After: 5`. |
| **503 Service Unavailable**    | `PROVIDER_AUTH_ERROR`           | Upstream provider authentication failed (e.g. invalid Gemini/Tavily API key).                                      |
| **503 Service Unavailable**    | `PROVIDER_RATE_LIMIT`           | Upstream LLM provider rate limit exceeded. Includes `Retry-After: 10`.                                             |
| **503 Service Unavailable**    | `UPSTREAM_PROVIDER_UNAVAILABLE` | Upstream AI provider is temporarily unavailable or experiencing high demand (503). Includes `Retry-After: 5`.      |
| **504 Gateway Timeout**        | `DEADLINE_EXCEEDED`             | Investigation exceeded server-side deadline threshold (50s).                                                       |
| **500 Internal Server Error**  | `INTERNAL_ERROR`                | Unexpected unhandled server exception. Stack traces are sanitized.                                                 |

---

## 5. Security & Resource Controls

1. **Server-Side Isolation**: Credentials (`GEMINI_API_KEY`, `TAVILY_API_KEY`, etc.) remain exclusively on the server and are never accepted from or leaked to client requests.
2. **Payload Protection**:
   - `Content-Length` enforcement before parsing.
   - 32 KB raw body buffer limit.
   - 5,000 character input text limit.
3. **SSRF Guard**: All web discovery and fetch requests pass through `SafeContentFetchProvider`, enforcing HTTPS-only URLs and connection-time IP validation to defeat DNS rebinding.
4. **Concurrency Guard**: Default limit of 2 concurrent long-running investigations per Node.js process to protect memory and prevent upstream provider exhaustion.
5. **Sanitization**: Raw source snapshot HTML/text is never returned in HTTP responses; only extracted, verified quotation spans and metadata are exposed.

---

## 6. Execution & Deployment Limitations

- **Timeout Limitation**: A real multi-source web investigation involves search, content retrieval, and LLM comparison, typically completing in 20–45 seconds. On self-hosted Node.js servers, `export const maxDuration = 60` provides sufficient headroom. However, serverless platforms with strict 10-second limits (e.g., Vercel Hobby tier) will time out synchronous calls; for those platforms, an asynchronous job/webhook model is required.
- **Abuse Control Limitation**: The in-process concurrency guard (`MAX_CONCURRENT_INVESTIGATIONS`) protects a single process instance from memory saturation. For public production deployments, external rate limiting (via Cloudflare, AWS API Gateway, or Redis-backed token bucket) and API key/session authentication must be configured to prevent automated cost abuse.

---

## 7. Local Testing

### 7.1 Automated Tests

Run the Vitest API suite:

```bash
pnpm --filter @ghostwriter/web test
```

### 7.2 Manual Local API Request (PowerShell)

With the Next.js dev or production server running (`pnpm --filter @ghostwriter/web start` or `pnpm --filter @ghostwriter/web dev`):

```powershell
$headers = @{
    "Content-Type" = "application/json"
    "x-request-id" = [guid]::NewGuid().ToString()
}

$body = @{
    text = "The James Webb Space Telescope launched on December 25, 2021."
} | ConvertTo-Json

$response = Invoke-RestMethod -Uri "http://localhost:3000/api/investigations" -Method Post -Headers $headers -Body $body
$response | ConvertTo-Json -Depth 5
```

## Phase 6: workspace API

These endpoints require a Better Auth session cookie (set by `/api/auth/*` after OAuth sign-in) and an allowlisted account. Mutations must come from the app's origin (see `docs/security.md` §3). Every response carries `Cache-Control: private, no-store, no-cache, must-revalidate` and `Vary: Cookie`. Errors use `{ "error": CODE, "message": text }`.

| Method   | Path                                                      | Purpose                                                                                                                                                                       |
| -------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`   | `/api/workspace/investigations`                           | Queue an investigation. Body `{ "text": string }` or `{ "ingestion": … }` (Phase 7, below), header `Idempotency-Key` (8 to 128 of `[A-Za-z0-9_-:.]`). `202` new, `200` replay |
| `POST`   | `/api/workspace/ingest/url`                               | Phase 7: fetch and extract a public https page for preview. Body `{ "url": string }`. No AI quota is used                                                                     |
| `GET`    | `/api/workspace/investigations/{id}/document`             | Phase 7: the owner's submitted document (blocks, original and corrected text, provenance) and scope                                                                           |
| `GET`    | `/api/workspace/investigations?limit=&before=`            | The caller's investigations, newest first; `nextCursor` paginates                                                                                                             |
| `GET`    | `/api/workspace/investigations/{id}`                      | Job state and persisted stage progress                                                                                                                                        |
| `POST`   | `/api/workspace/investigations/{id}/cancel`               | Cancel: immediate when queued, flagged when running                                                                                                                           |
| `GET`    | `/api/workspace/investigations/{id}/report`               | Stored report (same contract as the live response, no `accessToken`)                                                                                                          |
| `POST`   | `/api/workspace/investigations/{id}/save`                 | Save: keep until deleted. `DELETE` on the same path unsaves (expires 7 days after creation)                                                                                   |
| `DELETE` | `/api/workspace/investigations/{id}`                      | Delete the investigation with evidence, report, job and shares (`204`)                                                                                                        |
| `GET`    | `/api/workspace/investigations/{id}/shares`               | The investigation's shares                                                                                                                                                    |
| `POST`   | `/api/workspace/investigations/{id}/shares`               | Create a share. Body `{ "lifetimeDays": 1..30 }` (default 7). Token returned once                                                                                             |
| `DELETE` | `/api/workspace/investigations/{id}/shares/{shareId}`     | Revoke a share (`204`)                                                                                                                                                        |
| `GET`    | `/api/shared` with header `X-Share-Token`                 | Report for a valid share token (public, no session)                                                                                                                           |
| `GET`    | `/api/account`                                            | Sign-in state, providers, 24-hour usage                                                                                                                                       |
| `DELETE` | `/api/account` with `X-Confirm-Delete: DELETE MY ACCOUNT` | Delete the account and all data (session under 24 hours old)                                                                                                                  |
| `DELETE` | `/api/account/sessions`                                   | Sign out everywhere                                                                                                                                                           |

### Job status

```json
{
  "investigationId": "uuid",
  "state": "QUEUED | RUNNING | COMPLETED | PARTIAL_FAILURE | FAILED | CANCELLED | INTERRUPTED",
  "attemptCount": 1,
  "maxAttempts": 2,
  "createdAt": "…",
  "startedAt": "…",
  "finishedAt": null,
  "deadlineAt": "…",
  "currentStage": "CLAIM_SOURCE_COMPARISON",
  "stages": [
    { "stage": "INPUT_INGESTION", "status": "COMPLETED", "startedAt": "…", "completedAt": "…" }
  ],
  "cancelRequested": false,
  "errorCode": null,
  "reportAvailable": false,
  "reportStatus": null,
  "saved": false,
  "savedAt": null,
  "expiresAt": "…"
}
```

`stages` are the pipeline's own stage records as persisted by the worker. No percentage is computed or estimated.

Job state and report status are separate. `COMPLETED` means the job finished with a report whose status is `COMPLETED` or `INSUFFICIENT_EVIDENCE`. `PARTIAL_FAILURE` means a report was stored with status `EVALUATION_INCOMPLETE` or `PARTIAL_FAILURE`. `FAILED` carries an `errorCode`: the attempt's error code (for example `UPSTREAM_PROVIDER_UNAVAILABLE`), `REPORT_FAILED`, `PERSISTENCE_FAILED`, `QUEUE_DEADLINE_EXCEEDED` or `GLOBAL_ALLOWANCE_EXHAUSTED`. `INTERRUPTED` (`LEASE_EXPIRED`) means the worker was lost and no attempts remained.

### Status codes

- `401 AUTHENTICATION_REQUIRED`: no session, or a forged, expired or revoked one.
- `403 ACCOUNT_NOT_ALLOWED`, `403 CSRF_REJECTED`, `403 REAUTHENTICATION_REQUIRED`.
- `404 INVESTIGATION_NOT_FOUND`: missing, malformed or another user's id. These cases are indistinguishable.
- `409 IDEMPOTENCY_KEY_REUSED`, `409 REPORT_NOT_AVAILABLE`.
- `429 ACTIVE_JOB_LIMIT`, `429 DAILY_ALLOWANCE_EXHAUSTED`.
- `500 REPORT_INTEGRITY_FAILED`.
- `503 WORKSPACE_NOT_CONFIGURED`.

### Changes to `GET /api/investigations/{id}` (demo mode)

- Reports are served from the stored report record, so status, notices, coverage, source evaluation status, uncertainty reasons, citation roles and provenance match the live response.
- A record stored before Phase 6 has no report record and returns `409 REPORT_NOT_RECONSTRUCTABLE` instead of a rebuilt report with defaulted fields.
- A stored report that fails its integrity checks returns `500 REPORT_INTEGRITY_FAILED`.
- Workspace (owned) investigations are never served here.

## Phase 7: multi-format ingestion

### URL preview: `POST /api/workspace/ingest/url`

Body `{ "url": "https://…" }` (at most 8 KB). The server fetches the page through `SafeContentFetchProvider` (https only, SSRF checks at lookup and connection, redirects revalidated, 15 s for the chain, 2 MB received and decoded, textual content types, no cookies or credentials) and extracts the article with linkedom and Readability. The response is `{ document: NormalizedDocument, attestation: string }`. The attestation is an HMAC over the owner id and the server-established parts of the document; it is valid for 30 minutes and only for the same account.

| Status | Code                             | Meaning                                                                                    |
| ------ | -------------------------------- | ------------------------------------------------------------------------------------------ |
| 400    | `INVALID_URL`, `URL_NOT_ALLOWED` | Not a full address; not https; credentials in the URL; private, internal or blocked target |
| 422    | `NO_ARTICLE_TEXT`                | No readable article text (for example a script-rendered page)                              |
| 429    | `PREVIEW_THROTTLED`              | More than 20 previews in 10 minutes for this account                                       |
| 499    | `CANCELLED`                      | The request was aborted                                                                    |
| 502    | `ACCESS_RESTRICTED`              | HTTP 401, 402 or 403. Deypth does not bypass logins, paywalls or bot checks                |
| 502    | `FETCH_FAILED`                   | Any other retrieval failure (provider messages are never echoed)                           |
| 503    | `PREVIEW_BUSY`                   | Another extraction is running in this process; retry after 5 s                             |
| 504    | `FETCH_TIMEOUT`                  | The page did not respond in time                                                           |

### Document submission

`POST /api/workspace/investigations` accepts (body up to 2 MB; the plain `{ "text" }` shape keeps its 32 KB limit):

```json
{ "ingestion": { "kind": "TEXT", "text": "…" } }
{ "ingestion": { "kind": "URL", "document": { … }, "attestation": "…", "selection": { "blockIds": ["b0", "b3"] } } }
{ "ingestion": { "kind": "PDF", "document": { … }, "selection": { "blockIds": ["p1-b0"] } } }
{ "ingestion": { "kind": "IMAGE", "document": { … }, "selection": { "blockIds": ["p1-b2"] } } }
```

The server verifies the document: schema, text and both fingerprints recomputed from the blocks, offsets, reading order, ids, correction state, OCR word offsets, limits, user confirmation, and provenance claims (a browser-extracted file cannot claim server extraction or server verification). URL documents also need a valid attestation for the caller. The selected blocks, joined by a blank line, are the investigated text and must fit 5,000 characters.

| Status | Code                  | Meaning                                                                                       |
| ------ | --------------------- | --------------------------------------------------------------------------------------------- |
| 413    | `SCOPE_TOO_LARGE`     | Selection over 5,000 characters; `details.selectedChars`, `details.maxChars`. Never truncated |
| 422    | `INVALID_INGESTION`   | Body does not match the ingestion schema                                                      |
| 422    | `DOCUMENT_REJECTED`   | Verification failed; `details.issues` lists issue codes only                                  |
| 422    | `ATTESTATION_INVALID` | URL preview missing, expired, for another account, or altered                                 |
| 422    | `SCOPE_INVALID`       | Empty selection or unknown block ids                                                          |

### Report additions (optional, additive)

- `inputDocument`: input type, stated metadata, fetch source, extraction location and versions, file fingerprint and its verification level (`SERVER_VERIFIED`, `CLIENT_REPORTED`, `NOT_AVAILABLE`), text fingerprints, corrected and low-confidence block counts, warnings, coverage (pages, selected and total blocks and characters, pages in scope, claims without a location) and a plain scope notice.
- `claims[].inputRegions`: where the claim appears (block, page, box, block and document offsets, method, `corrected`, `lowConfidenceOcr`). This is provenance of the input, not evidence.
- `claims[].uncertaintyReasons` may contain `INPUT_EXTRACTION_UNCERTAIN`: the claim's wording comes from (or could not be located in) uncorrected low-confidence OCR text, so no definitive verdict is given.

## Phase 8: analysis and Challenge API

| Method | Path                                            | Purpose                                                                                                                                                               |
| ------ | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/workspace/investigations/{id}/analysis`   | Lens (`lensSource`: `STORED` or `DERIVED_ON_READ`), a validated Trace graph, the investigation's Challenges, and `challengePolicy` (limits, reservation, daily usage) |
| `POST` | `/api/workspace/investigations/{id}/challenges` | Queue a Challenge. Body `{ claimId, mode, target }`. Requires `Idempotency-Key`. Returns `202`, or `200` on replay                                                    |
| `GET`  | `/api/workspace/challenges/{challengeId}`       | Job status and the verified result (`null` until finished)                                                                                                            |

Cancel a Challenge with `POST /api/workspace/investigations/{challengeId}/cancel`.

Errors:

- `400 VALIDATION_ERROR`
- `404`: missing, not owned, or a Challenge id given as the parent
- `409 REPORT_NOT_AVAILABLE`
- `422 CLAIM_NOT_FOUND`
- `429 ACTIVE_JOB_LIMIT`, `429 DAILY_ALLOWANCE_EXHAUSTED`
- `500 CHALLENGE_INTEGRITY_FAILED`, `500 TRACE_INTEGRITY_FAILED`

Report additions are optional:

- `lens`: findings with `ESTABLISHED` or `UNRESOLVED_QUESTION` status, quantities, computations, framing summary, coverage and notice;
- `sourceLineage`: per-source canonical declarations and links, signal pairs, and directed attributions;
- `citations[].evidenceSpanId`.

## Phase 9: Narrative Compare API

All routes require a signed-in session and are owner-scoped. Responses are `Cache-Control: private, no-store`. Error bodies carry codes, slot numbers and counts, never submitted text.

| Method   | Path                                            | Purpose                                                                                                                                                              |
| -------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/workspace/comparisons`                    | The owner's comparisons, newest first, with labels, state and the cost policy                                                                                        |
| `POST`   | `/api/workspace/comparisons`                    | Queue a comparison. Body `{ documents: [{ label, ingestion }] }`, 2 to 4 entries. Requires `Idempotency-Key`. Returns `202`, or `200` on replay                      |
| `GET`    | `/api/workspace/comparisons/{id}`               | Job status, the verified report (`null` until finished), linked verifications with derived status, a validated Trace graph and the policy                            |
| `DELETE` | `/api/workspace/comparisons/{id}`               | Delete the comparison, its documents, result, links and linked verification investigations                                                                           |
| `POST`   | `/api/workspace/comparisons/{id}/cancel`        | Cancel a queued or running comparison                                                                                                                                |
| `POST`   | `/api/workspace/comparisons/{id}/retry`         | Re-run an incomplete comparison as a new comparison from the stored documents (no re-upload). Requires `Idempotency-Key`. A `COMPLETED` comparison cannot be retried |
| `POST`   | `/api/workspace/comparisons/{id}/verifications` | Queue an external verification. Body `{ claimIds }`, 1 to 4 located claims of this comparison. Requires `Idempotency-Key`. Returns `202`                             |

- **`ingestion`** is either `{ kind: "TEXT", text }` or a Phase 7 document submission (URL, PDF or image), verified with the same checks as an investigation. A selection over the per-document limit (5,000 characters) is refused with `413 SCOPE_TOO_LARGE`, never truncated.
- **Labels** are 1 to 80 characters, are rendered as text and are never interpreted.
- **A verification** is a normal investigation of the claims' original wording (joined by blank lines). It is refused with `413 VERIFICATION_TOO_LARGE` when that wording exceeds the 5,000-character investigation limit, never truncated. It counts as one daily attempt, is not listed among investigations, and can be opened and challenged through the investigation endpoints.
- **Comparisons are not shareable.** The investigation report, document, analysis and share endpoints return `404` or another non-200 status for a comparison id.

Errors:

- `400 VALIDATION_ERROR`, `400 MALFORMED_JSON`, `400 IDEMPOTENCY_KEY_REQUIRED`
- `404 COMPARISON_NOT_FOUND`: missing, not owned, or not a comparison
- `409 COMPARISON_NOT_AVAILABLE`, `409 RETRY_NOT_ALLOWED`, `409 IDEMPOTENCY_KEY_REUSED`
- `413 PAYLOAD_TOO_LARGE`, `413 SCOPE_TOO_LARGE`, `413 VERIFICATION_TOO_LARGE`
- `415 UNSUPPORTED_MEDIA_TYPE`
- `422 INVALID_COMPARISON`, `422 TOO_MANY_DOCUMENTS`, `422 DUPLICATE_DOCUMENT`, `422 SCOPE_INVALID`, `422 CLAIM_NOT_FOUND`, and the Phase 7 ingestion codes with the document's slot number
- `429 ACTIVE_JOB_LIMIT`, `429 DAILY_ALLOWANCE_EXHAUSTED`, `429 VERIFICATION_LIMIT` (10 per comparison)
- `500 COMPARISON_INTEGRITY_FAILED` (digest, schema, identity, document fingerprint or span re-verification failed on read), `500 TRACE_INTEGRITY_FAILED`

The report schema is `compare/1` (`CompareReportSchema` in `@ghostwriter/core`).

## Phase 10: Editorial Review API

Owner-scoped, signed-in, `private, no-store`. Errors carry codes and counts, never draft text.

| Method         | Path                                          | Purpose                                                                                                                  |
| -------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `GET`/`POST`   | `/api/workspace/reviews`                      | List reviews with the cost policy; queue triage of `{ ingestion }` (Idempotency-Key; `413 SCOPE_TOO_LARGE` over 20,000)  |
| `GET`/`DELETE` | `/api/workspace/reviews/{id}`                 | Triage report, selected draft text, selection, derived view (claims, checks, recommendations, checklist), policy; delete |
| `POST`         | `/api/workspace/reviews/{id}/cancel`          | Cancel triage and every queued or running check                                                                          |
| `PUT`          | `/api/workspace/reviews/{id}/selection`       | `{ claimIds }`; `422 CLAIM_NOT_SELECTABLE`, `422 TOO_MANY_CLAIMS_SELECTED`, `409 SELECTION_CONFIRMED`                    |
| `POST`         | `/api/workspace/reviews/{id}/checks`          | Queue checks (Idempotency-Key). Returns `queuedChecks`, `checksNotQueued` and `notQueuedReason` (active or daily limit)  |
| `PUT`          | `/api/workspace/reviews/{id}/recommendations` | `{ recommendationId, state }` with `PENDING`, `ACCEPTED` or `DISMISSED`                                                  |

## Phase 11: library, dossiers, reruns and export

Owner-scoped, signed-in, `private, no-store`.

- `GET /api/workspace/library?q=&module=&state=&saved=&from=&to=&limit=&offset=`: unified history; `nextOffset` for the next page.
- `PATCH /api/workspace/library/{id}` `{ title }`: rename (null clears).
- `GET /api/workspace/library/{id}/export?format=md|html`: owner-only export without snapshots, hashes, ids or tokens.
- `GET`/`POST /api/workspace/dossiers`; `GET`/`PATCH`/`DELETE /api/workspace/dossiers/{id}`; `POST /api/workspace/dossiers/{id}/items` `{ investigationId }` (saved reports only, `409 NOT_SAVED`); `DELETE /api/workspace/dossiers/{id}/items/{investigationId}`.
- `POST /api/workspace/investigations/{id}/rerun` (Idempotency-Key; saved, finished investigations; usual limits).
- `GET /api/workspace/investigations/{id}/versions?version=`: versions and the original-to-rerun differences.
