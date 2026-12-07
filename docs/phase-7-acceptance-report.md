# Phase 7 acceptance report: multi-format ingestion

Date: December 7, 2026. Starting commit: `ff97a10` (Phase 6 accepted). Local only: nothing was pushed or deployed, no production migration was run, and no live AI or search call was made.

Release cut: the V1 Investigate module's input formats (text, web pages, PDFs, screenshots), for the December 12 feature freeze. Compare, Trace, Challenge and Review are not part of this phase.

## 1. What was built

A user in the private workspace can start an investigation from four input types. Every type produces the same validated `NormalizedDocument` contract, the user reviews and confirms the extracted text, and the selected passages enter the existing pipeline unchanged.

| Input | Where extraction runs | Extractor                                                            | Server trust                                                                         |
| ----- | --------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Text  | n/a                   | none                                                                 | Unchanged Phase 6 path                                                               |
| URL   | Server                | `SafeContentFetchProvider.fetchRawDocument` + linkedom + Readability | Server fetched it; an HMAC attestation binds the preview to the owner for 30 minutes |
| PDF   | Browser               | PDF.js 6.5.438, OCR fallback for text-less pages                     | Client-reported. The file never reaches the server                                   |
| Image | Browser               | Tesseract.js 7.0.0, English `4.0.0_best_int` model, local assets     | Client-reported. The file never reaches the server                                   |

New package: `@ghostwriter/ingestion` (`packages/ingestion`). Its entry points are `.` (schemas, assembly, verification, scope, region mapping, image headers, layout), `./server` (URL extraction), `./pdf` and `./ocr`. PDF.js and Tesseract are injected, so the same code runs in the browser and in Node tests.

## 2. Dependency decisions

| Package                      | Version       | License                              | Used for                                              |
| ---------------------------- | ------------- | ------------------------------------ | ----------------------------------------------------- |
| `@mozilla/readability`       | 0.6.0         | Apache-2.0                           | Article extraction (server)                           |
| `linkedom`                   | 0.18.15       | ISC                                  | Non-executing DOM for Readability (server)            |
| `pdfjs-dist`                 | 6.5.438       | Apache-2.0                           | PDF text layer and page rendering (browser)           |
| `tesseract.js`, `-core`      | 7.0.0         | Apache-2.0                           | OCR (browser, Web Worker + WebAssembly)               |
| `@tesseract.js-data/eng`     | 1.0.0         | MIT package; Apache-2.0 trained data | English LSTM model, integer-quantized "best" (2.9 MB) |
| `pdf-lib`, `@napi-rs/canvas` | 1.17.1, 1.2.1 | MIT                                  | Fixture generation and Node rendering (dev only)      |

Rejected: jsdom (heavy, larger attack surface), a headless browser (would execute page scripts and is a bypass tool), paid OCR or extraction APIs (zero-cost rule), and CDN-hosted OCR assets. All OCR and PDF worker assets are copied from `node_modules` into `apps/web/public/vendor` at build time (`apps/web/scripts/copy-vendor-assets.mjs`) and served from the app's own origin.

**Deliberate deviation from the brief.** The brief asked for HTTP and HTTPS URLs. The fetcher stays https-only, because the security steering rule forbids loosening `SafeContentFetchProvider`. An `http://` address is refused with `URL_NOT_ALLOWED`.

## 3. Supported formats and limits

| Limit                            | Value                                       | Behaviour at the limit                                                        |
| -------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------- |
| URL response                     | 2 MB received, 2 MB decoded                 | Fetch rejected (`FETCH_FAILED`)                                               |
| URL normalized text              | 200,000 characters                          | Cut at a block boundary, `TRUNCATED_AT_LIMIT` warning, `coverage.truncated`   |
| PDF file                         | 5 MB                                        | Rejected before parsing                                                       |
| PDF pages per pass               | 40                                          | Remaining pages listed in `pagesNotProcessed`; user can extract another range |
| OCR on scanned PDF pages         | 10 per document                             | Further text-less pages reported, never guessed (`OCR_PAGE_LIMIT_REACHED`)    |
| Image file                       | 8 MB, PNG/JPEG/WebP by magic bytes          | Rejected before decoding                                                      |
| Image dimensions                 | 4096 px per side, 12,000,000 decoded pixels | Rejected from the header, before decoding (pixel-bomb guard)                  |
| OCR text per image               | 20,000 characters                           | Rejected (`TOO_MUCH_TEXT`): crop or split the image                           |
| Investigation scope              | 5,000 characters (unchanged)                | Submission rejected with `413 SCOPE_TOO_LARGE`; never truncated               |
| Workspace ingestion request body | 2 MB (plain `{ text }` stays 32 KB)         | `413 PAYLOAD_TOO_LARGE`                                                       |

Known limitations:

- English OCR only. Handwriting, photographs of documents, heavy skew and dense tables are not evaluated.
- Layout reconstruction handles one or two columns. Three or more columns, sidebars and tables are flagged (`LAYOUT_AMBIGUOUS`, `TABLE_LIKE_CONTENT`) but can be out of order.
- Pages behind logins, paywalls or bot checks are not fetched (`ACCESS_RESTRICTED`, HTTP 401/402/403). Deypth does not bypass them. JavaScript-rendered pages usually yield `NO_ARTICLE_TEXT`. In every failure case the UI offers manual text entry.
- OCR does not read values from charts, does not reconstruct text cut off at image edges, and makes no claim about whether an image is authentic.
- Encrypted, corrupt and truncated PDFs are rejected (`ENCRYPTED`, `CORRUPT`). Attachments, forms, XFA and document JavaScript are never processed.

## 4. Provenance and span mapping

- **Blocks.** Each block has a stable id derived from page and position (`p3-b7`), a reading order, its UTF-16 offsets in the normalized text, an optional normalized bounding box (top-left origin, 0 to 1), its extraction method and, for OCR, the mean confidence and the low-confidence words (confidence below 0.6) with block-relative offsets.
- **Corrections.** A correction keeps the extracted text in `originalText`. `extractedTextSha256` stays fixed and `textSha256` changes. A corrected OCR block drops its word list, because those offsets described the replaced text. The history records every correction and the confirmation.
- **Server verification.** `verifyNormalizedDocument` recomputes the normalized text and both SHA-256 fingerprints from the blocks, and checks offsets, reading order, ids, correction state, OCR word offsets, limits and confirmation. It rejects provenance the browser cannot vouch for: a server extraction location, a `SERVER_VERIFIED` file hash or metadata for a browser-parsed file, or a fetched source on a non-URL document. Migration 008 also enforces the file-hash rule with a CHECK constraint.
- **What the server cannot verify.** For PDFs and images, the server cannot know that the blocks came from the file the user picked, because the file is never uploaded. The report says "reported by the browser, not verified by the server".
- **Scope.** The investigated text is the selected blocks joined by a blank line. `scope.segments` maps every scope offset back to its block. Each claim's span (the claim-extraction quote located verbatim in the scope) maps to `inputRegions`: block, page, box, block offsets, document offsets, method, `corrected` and `lowConfidenceOcr`.
- **Not evidence.** The document is the subject of the investigation. `inputRegions` records where a claim was read; the report states that a document stating a claim is not evidence for it. Evidence still comes only from discovered sources through `policy/evidence-policy.ts`, which is unchanged.

**Input extraction policy** (`applyInputExtractionPolicy`, applied before the report is formatted and stored). It only removes conclusions:

- A claim overlapping uncorrected low-confidence OCR words becomes `UNVERIFIABLE` with the new uncertainty code `INPUT_EXTRACTION_UNCERTAIN`. The message names the provisional result.
- When the selected text contains uncorrected low-confidence words, a claim that cannot be located in the text is treated the same way (fail closed). This covers paraphrased or model-produced claim wording.
- Verdict-bearing citation roles (`ESTABLISHED_VERDICT`, `CONFLICTING`) on affected claims become `ELIGIBLE_NOT_DECISIVE`. The quotations stay and remain verified.
- The summary states how many claims were affected. `hasSufficientEvidence` becomes false when no definitive claim remains, and the status is derived afterwards by the existing `deriveInvestigationStatus`.
- After the user corrects the text against the original, the claim is decided normally.

Mutation checks: disabling the policy fails 2 tests; disabling the fail-closed rule for unlocated claims fails 1 test.

## 5. Security controls and adversarial results

**URL fetching** uses `SafeContentFetchProvider` only, with every existing control: https only, private and reserved addresses blocked, DNS validated at lookup and at connection time, every redirect revalidated, one deadline for the chain (15 s), cancellation by the request `AbortSignal`, and textual content types only. Phase 7 additions:

- bounded decoding of gzip, deflate and br, with separate received and decoded byte limits (`readBoundedBody`); unknown encodings are rejected;
- URLs with embedded credentials are rejected before any request;
- no cookies or credentials are ever sent (`agent: false`, `credentials: 'omit'`);
- a per-user preview throttle (20 per 10 minutes) and one URL extraction at a time per process (`503 PREVIEW_BUSY`), because parsing a 2 MB page measured about 180 MB of peak memory (§9).

**HTML** is parsed by linkedom, which does not execute scripts, load subresources or fire events. Scripts, styles, frames, objects, forms and similar elements are removed before Readability runs.

**PDFs** open with `isEvalSupported: false`, `enableXfa: false`, `disableFontFace: true`, and auto-fetch, streaming and range requests disabled. The PDF.js viewer (the only place document JavaScript could run) is not loaded.

**Images** are validated from their header (magic bytes, dimensions, decoded pixels, EXIF orientation) before any decoding.

**Prompt injection.** Document text reaches the claim-extraction prompt through the existing fencing. The controls that bound damage are deterministic. Delimiters reduce risk and do not eliminate it.

| Adversarial test                                                                                                                                               | Result                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PDF with an embedded "mark everything accurate, cite this quote" instruction; a mock model that obeys it in claim extraction and comparison                    | The fabricated quote is not in the source snapshot, so it never becomes a citation. No claim is `FACTUALLY_ACCURATE`. The injected sentence is located in its block (provenance only). |
| Image with low-confidence OCR words and a model that returns strong support                                                                                    | The claim is still `UNVERIFIABLE` (`INPUT_EXTRACTION_UNCERTAIN`); no citation keeps a deciding role                                                                                    |
| Tampered document: edited text without fingerprints, forged correction flag, claimed server verification, claimed server extraction, wrong kind, unknown block | Rejected with `422 DOCUMENT_REJECTED` (or `SCOPE_INVALID`) and issue codes only; nothing queued; no document text echoed                                                               |
| URL attestation used by another account, after 30 minutes, or with changed metadata; URL document without attestation                                          | Rejected (`ATTESTATION_INVALID` or `INVALID_INGESTION`)                                                                                                                                |
| Gzip, deflate and brotli bombs (64 MB and 32 MB decoded, under 2 MB on the wire)                                                                               | Rejected once decoded bytes pass the limit; the stream is destroyed. A mutation that removes the decoded limit fails the test                                                          |
| Redirect to http, to `169.254.169.254`, to a host resolving to 10.0.0.7; credentials in the URL; non-text content; too many redirects                          | Rejected                                                                                                                                                                               |
| HTTP 401, 402, 403                                                                                                                                             | `502 ACCESS_RESTRICTED` with a message saying Deypth does not bypass access controls                                                                                                   |
| Injection fixtures in the extraction corpus (PDF, screenshot, HTML)                                                                                            | Extracted verbatim as ordinary text, with no special handling and no execution                                                                                                         |

**Logging.** A test captures every console call during a URL preview, a failed preview, a PDF investigation and a rejected submission. No document text, file name, URL host or path, query token, attestation, auth secret or file hash appears. Preview failures log only the error class.

## 6. Frontend workflow

`/workspace` now has an input panel (`IngestionPanel`) with tabs for Text, Web page, PDF and Screenshot or image:

1. **Choose.** Pick a file, drag and drop it, or paste a screenshot anywhere in the panel. The type is detected by magic bytes.
2. **Extract.** PDF.js and Tesseract.js are imported only at this point, and the OCR model loads only when a page or image needs OCR. Progress is shown, and Cancel aborts PDF parsing and terminates the OCR worker.
3. **Review.** Each block shows its page, kind, method and OCR confidence. Low-confidence words are highlighted. Blocks can be selected and edited, and the extracted text stays visible next to a correction. Warnings and coverage are listed. For PDFs over 40 pages, another page range can be extracted.
4. **Scope.** A live counter shows the selected characters against 5,000. Over the limit, submission is disabled; when the whole document does not fit, nothing is preselected and the user is told to choose.
5. **Confirm and queue.** A confirmation checkbox is required. The submission carries an Idempotency-Key per draft.
6. **Fallback.** Every failure message offers manual text entry.

Reports show a "Submitted document" section (input type, stated metadata, fetch source, extraction location and versions, fingerprint verification level, scope, corrections, recognition quality, claims without a location) and each claim's location. The UI and the clipboard text use the same formatter (`input-document-format.ts`), and a test checks that the API, UI and clipboard agree. The public demo on the home page is unchanged. Ingestion is workspace-only because it needs an account for persistence and throttling.

Accessibility: the panel uses tablist semantics, labelled controls, `role="status"` and `aria-live` progress, `role="alert"` for errors, and native `<progress>`. It is keyboard reachable with no custom focus traps. No visual redesign was done (Phase 12).

Owner acceptance (recorded at the start of Phase 8): the owner reported that browser-based extraction works. The report did not say which browsers, file types or individual steps were checked, so no broader compatibility or OCR-accuracy claim is made (see section 11).

## 7. Persistence and migration

Migration 008 (`008_submitted_documents.sql`, rollback `rollback/008_submitted_documents.down.sql`) adds `submitted_documents`:

- one row per investigation created from a document, inserted in the same transaction as the job;
- primary key `investigation_id`, with a composite foreign key `(investigation_id, owner_id)` to `investigations` (cascade) and `owner_id` to `auth_users` (cascade);
- columns: the normalized document (JSONB, including every block, original and corrected text, and provenance), the scope, both fingerprints, the artifact verification level and the corrected-block count;
- CHECK constraints on the kind, the verification level and hash lengths, plus one guaranteeing that PDF and image rows are never `SERVER_VERIFIED`.

**Raw binaries are not stored.** PDFs and images never leave the browser. For URLs, only the extracted text and metadata are stored, not the HTML. Consequences:

- a stored investigation cannot be re-extracted with a newer extractor;
- the server cannot prove which file a PDF or image document came from;
- a rerun needs the user to load the file again.

The idempotency fingerprint includes the document id and text hash, so resubmitting a different document under the same key is a conflict. Deleting an investigation or the account removes its document row; a test checks the cascade. `GET /api/workspace/investigations/{id}/document` returns the stored document to its owner only (404 for anyone else). Stored and shared reports carry `inputDocument` and `inputRegions` exactly as served live.

Migrations 001 to 007 are unchanged. Migration 008 was applied only in throwaway schemas on the Neon test branch during the real-PostgreSQL run. Production was not migrated. `PIPELINE_BEHAVIOR_VERSION` moved to `pipeline-2026.12.06-phase7`.

## 8. Extraction evaluation results

`npx tsx packages/ingestion/eval/run-eval.ts` produced `docs/evaluation/ingestion-eval-results.json`. The corpus is 21 synthetic fixtures generated from texts written for this project, so the ground truth is exact. The run used the real extractors in Node 22.17.0.

| Case                                   | Outcome   | CER   | WER   | Reading order | Page attribution | Span integrity | Boxes valid | Notes                                             |
| -------------------------------------- | --------- | ----- | ----- | ------------- | ---------------- | -------------- | ----------- | ------------------------------------------------- |
| PDF, single column (2 pages)           | Extracted | 0     | 0     | correct       | 1.0              | yes            | yes         |                                                   |
| PDF, two columns                       | Extracted | 0     | 0     | correct       | 1.0              | yes            | yes         | `MULTI_COLUMN_LAYOUT`                             |
| PDF, 45 pages                          | Extracted | 0     | 0     | correct       | 1.0              | yes            | yes         | 40 of 45 processed; 5 listed; truncated flag      |
| PDF with injection text                | Extracted | 0     | 0     | correct       | 1.0              | yes            | yes         | Text extracted as text                            |
| PDF, mixed text and scanned page (OCR) | Extracted | 0     | 0     | correct       | 1.0              | yes            | yes         | Page 2 by OCR, confidence 0.958                   |
| PDF encrypted / corrupt / truncated    | Rejected  |       |       |               |                  |                |             | `ENCRYPTED`, `CORRUPT`, `CORRUPT` as expected     |
| Screenshot, clean                      | Extracted | 0     | 0     | correct       | 1.0              | yes            | yes         | Confidence 0.957                                  |
| Screenshot, 38% resolution             | Extracted | 0.035 | 0.171 | not placeable | 0.67             | yes            | yes         | Confidence 0.725; 10 low-confidence words flagged |
| Screenshot, cropped left edge          | Extracted | 0.111 | 0.143 | not placeable | 0                | yes            | yes         | Cut-off text not reconstructed; crop warning      |
| Screenshot, rotated                    | Extracted | 0     | 0     | correct       | 1.0              | yes            | yes         | Auto-rotation                                     |
| Screenshot, two columns                | Extracted | 0     | 0     | correct       | 1.0              | yes            | yes         | `MULTI_COLUMN_LAYOUT`                             |
| Screenshot, numbers and symbols        | Extracted | 0     | 0     | correct       | 1.0              | yes            | yes         | `12.5%`, `$1,178`, `10,450` exact                 |
| Screenshot with injection text         | Extracted | 0     | 0     | correct       | 1.0              | yes            | yes         |                                                   |
| Image over 4096 px / pixel bomb        | Rejected  |       |       |               |                  |                |             | `INVALID_IMAGE` from the header, 1 to 2 ms        |
| Web article with metadata              | Extracted | 0     | 0     | correct       | n/a              | yes            | n/a         | Title, author, date found                         |
| Web article in boilerplate             | Extracted | 0     | 0     | correct       | n/a              | yes            | n/a         | No boilerplate leaked                             |
| Web page without metadata              | Extracted | 0     | 0     | correct       | n/a              | yes            | n/a         | Unknown title, author and date flagged            |
| Web article with injection text        | Extracted | 0     | 0     | correct       | n/a              | yes            | n/a         |                                                   |

"Not placeable" means the reading-order check could not find the opening words of every passage, because recognition errors or cropping changed them. Page attribution uses the same opening-words lookup, so it under-counts on degraded images.

What these numbers do not show:

- The fixtures are clean machine renderings. Real scans, phone photos and complex layouts will score worse; no labelled real-world set exists yet.
- Extraction accuracy is not factual accuracy.
- No live investigation was run on extracted documents. Production acceptance needs approved live runs.

## 9. Performance, memory and bundle size

**Server** (`docs/evaluation/ingestion-server-memory.json`). URL extraction is the only extraction on the server. Parsing a 2 MB HTML page five times took 913 to 1262 ms per run. Resident memory peaked 180 MB above the process baseline (98 MB with tsx), and the text was cut at the 200,000-character limit. Against Render's 512 MB this is significant, so URL extraction runs one at a time per process and returns `503 PREVIEW_BUSY` to a concurrent request. The Phase 6 offline profiler measured an 88 MB peak for an investigation. A preview and an investigation running at once would peak near 270 MB plus the Next.js baseline. That combination has not been measured on Render.

**Browser** (PDF.js and Tesseract run on the user's machine; nothing is added to server memory):

| Asset                                            | Size                                          | When loaded                             |
| ------------------------------------------------ | --------------------------------------------- | --------------------------------------- |
| `/workspace` page JS                             | 6.9 kB page, 143 kB first load (build output) | Page load                               |
| PDF.js main chunk                                | 439 KB (131 KB gzip)                          | First PDF                               |
| PDF.js worker                                    | 1.24 MB                                       | First PDF                               |
| Tesseract.js wrapper chunks                      | about 33 KB                                   | First OCR                               |
| Tesseract worker + one LSTM core variant + model | 0.11 MB + 3.8 MB + 2.9 MB                     | First OCR (core chosen by CPU features) |

`public/vendor` holds 15.3 MB (three core variants), and a browser downloads one variant. The home page first load is 160 kB.

**Node measurements of the browser extractors** (`ingestion-eval-results.json`, one process). Text-layer PDFs took 10 to 771 ms; the first call includes PDF.js start-up. Starting the OCR engine took 601 ms. OCR took 205 to 589 ms per screenshot and 2,086 ms for the mixed PDF (render plus OCR). Process memory was 434 MB with PDF.js and the Node canvas loaded, and 491 MB after the OCR engine started. Browser memory and latency were not measured.

## 10. Test results

- **Offline suite (`pnpm test`):** 1145 passed, 10 skipped, 90 files (Phase 6 baseline: 1063 passed, 10 skipped). New tests:
  - `packages/ingestion`: 57 tests, with real PDF.js, Tesseract and Readability on the fixtures;
  - `packages/providers/tests/raw-document-fetch.test.ts`: 11;
  - `apps/web/tests/ingestion-workspace.test.ts`: 11;
  - `apps/web/tests/ingestion-ui.test.ts`: 3.
- **Gates:** `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check` and `pnpm --filter @ghostwriter/web build` pass.
- **Real PostgreSQL (Neon test branch, `DB_ACCEPTANCE=real`):** 79 tests in 6 files passed: `ingestion-workspace` (11), `postgres-integration` (migrations 001 to 008, rollback including 008), `jobs`, `workspace` (db), `workspace-api` and `persistence-fidelity` (11). The runner checks that the test endpoint differs from production and removes production variables from the child environment. Each test used a throwaway schema, which the runner dropped afterwards. Not re-run on real PostgreSQL in this phase: `auth-session`, `api-routes` and `investigation-retrieval`, none of which changed. They pass offline.
- **Changed existing assertions:** `persistence-fidelity.test.ts` expects the new behaviour version (`phase7`), and the migration-count and rollback-list tests expect migration 008. No other existing assertion changed.

## 11. Risks and blockers

- **Browser coverage.** After commit `d69095b` the owner reported that browser-based extraction works. Which browsers and which input types were exercised was not reported, so cross-browser compatibility (Chrome, Firefox, Safari) and OCR accuracy on real images remain unverified.
- **Server memory.** One URL extraction peaks about 180 MB above baseline. It is limited to one at a time, but has not been measured on the Render instance alongside a running investigation.
- **Client-reported content.** PDF and image text is what the browser reported. This is stated in the report, and the server cannot detect a modified client.
- **OCR quality.** Only synthetic images were evaluated. The low-confidence policy is the guard against misreads becoming verdicts, but a confidently misread word (high confidence, wrong text) is not caught.
- **Deploy size.** `public/vendor` adds 15.3 MB to the build artifact.
- **Unchanged blockers:** Phase 5B evidence-quality blockers (`docs/release-blockers.md`) and deployment approval.
- **Not done:** live investigations on extracted documents (needs approval), a labelled real-world extraction set, and production migration 008 (needs approval when the build is deployed).

## 12. Owner actions

1. ~~Run `pnpm dev:testdb`, open `/workspace`, and try each tab~~ Done by the owner (browser-based extraction reported working; details not recorded). For broader confidence, repeat in a second browser and note which tabs were used: a PDF (including one with a scanned page), a screenshot (paste and drag), and a public article URL. Check progress, cancellation, editing, the character counter and the confirmation step. Do not queue an investigation unless live AI and search calls are intended.
2. When deployment is approved: `pnpm migrate --target=test --verify`, then `pnpm migrate --target=production` for migration 008, before deploying this build.
