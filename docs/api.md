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
