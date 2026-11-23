# Ghostwriter v2 — Evidence and Citation Verification Engine

## 1. Overview & Core Mission

Ghostwriter v2 is an investigative platform designed to identify omissions, manipulated framing, and missing context in circulating claims. In conventional fact-checking tools, model-generated text or unverified citations are often accepted on faith.

In Ghostwriter, **the system must never present fabricated, mismatched, or unverified evidence as verified**.

The verification engine provides a deterministic, security-hardened validation layer that runs entirely outside of LLMs and external network providers.

---

## 2. Offset Conventions & Text Representation

### The UTF-16 Invariant

Ghostwriter establishes an explicit convention:

- **All string offsets (`startOffset`, `endOffset`) are indexed strictly by UTF-16 code units**.
- This matches native JavaScript/TypeScript string primitives (`String.prototype.length`, `String.prototype.slice()`, `String.prototype.indexOf()`), the browser DOM `Range` API, and standard JSON serialization.

### Non-BMP Characters & Surrogate Pairs

Characters outside Unicode's Basic Multilingual Plane (BMP)—such as emojis (`📈`, `📉`, `⚠️`, `🔍`) and rare historical glyphs—occupy **two UTF-16 code units** (a high surrogate followed by a low surrogate).

- Example: `📈` (`\uD83D\uDCC8`) has length `2`.
- Offsets correctly count surrogate pairs as 2 units, ensuring positional fidelity when spans encompass modern social media content.

---

## 3. Text Matching & Normalization Engine

Implemented in `packages/verification/src/text-matcher.ts`.

### 3.1 Normalization Invariants

When exact byte-for-byte slice matching fails, Ghostwriter evaluates normalized matching with an exact index map (`buildNormalizedIndexMap`):

1. **Unicode Canonical Equivalence**: Evaluates strings under Unicode NFC normalization.
2. **Smart Punctuation Normalization**:
   - Curved/smart double quotes (`“`, `”`, `«`, `»`, `„`) map to straight double quotes (`"`).
   - Smart single quotes / apostrophes (`‘`, `’`, `‹`, `›`) map to straight single quotes (`'`).
   - Typographical dashes (en-dash `–`, em-dash `—`, horizontal bar `―`) map to standard hyphen (`-`).
3. **Whitespace Normalization**:
   - Non-breaking spaces (`\u00A0`, `\u202F`) and multiple consecutive whitespaces (spaces, tabs, newlines) are collapsed to a single space (`' '`).
4. **Exact Original Offset Mapping**:
   - As characters are normalized, an index array (`indexMap: number[]`) maintains a one-to-one mapping from each normalized code unit back to its original position in the raw source snapshot.
   - Any match in normalized text maps back to verified original offsets `[startOffset, endOffset]` without speculation.

### 3.2 Exact vs. Normalized Distinction

> [!IMPORTANT]
> **Normalized matching must never be presented as byte-for-byte quotation verification.**

The verifier explicitly tags the match type:

- `EXACT_MATCH_VERIFIED`: Extracted slice byte-for-byte equals target text and SHA-256 matches. `matchType: 'EXACT'`.
- `NORMALIZED_MATCH_VERIFIED`: Text matches under Unicode/whitespace normalization, but differs in typography or formatting. `matchType: 'NORMALIZED'`. Audit logs record the discrepancy.

### 3.3 Word Boundary Correctness

To prevent substring false positives (e.g., claiming a source said `"part"` when the source contained `"department of labor"`), `isAtWordBoundaries()` verifies that the characters immediately preceding and succeeding the match are non-word characters (`[^\p{L}\p{N}_]`). Partial-word matches fail with status `PARTIAL_WORD_MATCH`.

### 3.4 Ambiguity & Repeated Quotations

If a quotation appears multiple times in a source snapshot (e.g. repeated boilerplate or re-quoted statistics):

- If provided offsets match one occurrence, it is verified at that specific location.
- If provided offsets are incorrect or missing, and $\ge 2$ occurrences exist in the snapshot, the verifier flags `AMBIGUOUS_MATCH`.
- **Arbitrary assignment is strictly prohibited**: Ghostwriter will never arbitrarily select a location when ambiguity exists.

---

## 4. Citation Integrity Rules

Implemented in `packages/verification/src/citation-verifier.ts`.

A `CitationRecord` connects an asserted claim to an evidence span. A citation is marked verified **only** when all of the following invariants hold:

1. **Source Exists**: `citation.sourceId` exists in stored evidence sources (`SOURCE_NOT_FOUND`).
2. **Snapshot Hash Matches**: Computed SHA-256 of stored snapshot matches recorded `source.snapshotHashSha256` (`SNAPSHOT_HASH_MISMATCH`).
3. **Evidence Span Exists**: `citation.evidenceSpanId` exists in evidence spans (`SPAN_NOT_FOUND`).
4. **Source Linkage**: `span.sourceId === citation.sourceId` (`SPAN_SOURCE_MISMATCH`).
5. **Positional Bounds**: $0 \le startOffset < endOffset \le snapshot.length$ (`SPAN_OUT_OF_BOUNDS`).
6. **Quoted Text Match**: `snapshot.slice(startOffset, endOffset) === span.exactText` (`TEXT_MISMATCH`).
7. **Verification Record Exists**: `citation.verificationRecordId` points to an extant `DeterministicVerificationRecord` (`VERIFICATION_RECORD_MISSING`).
8. **Record-Span Association**: `verifRecord.spanId === citation.evidenceSpanId` (`VERIFICATION_RECORD_SPAN_MISMATCH`).
9. **Record-Source Association**: `verifRecord.sourceId === citation.sourceId` (`VERIFICATION_RECORD_SOURCE_MISMATCH`).
10. **Verification Result Success**: `verifRecord.status === 'EXACT_MATCH_VERIFIED'` or `'NORMALIZED_MATCH_VERIFIED'` (`VERIFICATION_FAILED`).
11. **No Cross-Span Re-use**: A verification record issued for Span A can **never** authorize Span B (`RECORD_REUSED_ACROSS_SPANS`).

---

## 5. Claim-Source Comparison Enforcement

Implemented in `packages/verification/src/comparison-enforcer.ts`.

Structural quotation verification and semantic claim assessment are separate concerns. When a `ClaimSourceComparison` is evaluated:

1. Every matched span and omitted span is deterministically verified against the source snapshot.
2. If any evidence span is fabricated, missing, or fails verification:
   - **Withdraw Unsupported Factual Judgments**: The claim's `factualStatus` is reset to `'UNVERIFIABLE'`.
   - **Withdraw Unsupported Framing Judgments**: The claim's `framingStatus` is reset to `'DECONTEXTUALIZED'`.
   - **Calibrated Confidence**: `confidence.calibratedBand` is downgraded to `'VERY_LOW'`, and an audit reason is logged.
   - **Comparison Marked Unverifiable**: `comparison.comparisonStatus` is set to `'UNVERIFIABLE'` (or `'INSUFFICIENT_EVIDENCE'`).
   - Prevents invalid evidence from appearing as verified in final reports.

---

## 6. Missing Context Detection Enforcement

Implemented in `packages/verification/src/context-gap-enforcer.ts`.

A reported `MissingContextGap` exposes what was excluded or stripped. To be published as verified:

1. **Valid Claim Reference**: Must reference a known claim in the investigation.
2. **Supported Category**: Must belong to the 5 approved taxonomies (`MISSING_QUALIFIERS`, `OMITTED_TIME_PERIODS`, `CHANGED_DENOMINATORS`, `SELECTIVE_CROPPING`, `MISSING_SURROUNDING_TEXT`).
3. **Traceable Comparison**: Must trace to an evaluated claim-source comparison.
4. **Verified Original-Source Span**: `originalEvidenceSpanId` must exist and be verified against the source snapshot.
5. **Verified Presented Span**: If specified, the presented span must verify against the document or claim text.
6. **No Fabricated Evidence**: If any check fails, `gap.isVerified` is set to `false`. Replacement evidence is never synthesized.

---

## 7. Rejection Codes Summary

| Code                                | Trigger                                                            |
| :---------------------------------- | :----------------------------------------------------------------- |
| `SOURCE_NOT_FOUND`                  | Referenced source does not exist in investigation sources          |
| `SNAPSHOT_NOT_FOUND`                | Stored raw snapshot content is missing                             |
| `SNAPSHOT_HASH_MISMATCH`            | Computed SHA-256 of snapshot does not match source record          |
| `SOURCE_SNAPSHOT_MISMATCH`          | Evidence span checked against mismatched snapshot                  |
| `SPAN_NOT_FOUND`                    | Referenced evidence span ID does not exist                         |
| `SPAN_SOURCE_MISMATCH`              | Evidence span belongs to a different source than citation          |
| `SPAN_OUT_OF_BOUNDS`                | Offsets exceed snapshot length or are inverted ($start \ge end$)   |
| `TEXT_MISMATCH`                     | Extracted snapshot slice does not equal quoted text                |
| `HASH_MISMATCH`                     | SHA-256 of extracted slice does not equal span hash                |
| `AMBIGUOUS_MATCH`                   | Quotation occurs multiple times; ambiguous without correct offsets |
| `PARTIAL_WORD_MATCH`                | Quotation matches within a word without boundary alignment         |
| `VERIFICATION_RECORD_MISSING`       | Citation references non-existent verification record               |
| `VERIFICATION_RECORD_SPAN_MISMATCH` | Verification record was issued for a different span                |
| `RECORD_REUSED_ACROSS_SPANS`        | Single verification record reused to authorize distinct spans      |
| `VERIFICATION_FAILED`               | Underlying verification record status is a failure                 |
| `INSUFFICIENT_EVIDENCE`             | Comparison contains zero evidence spans                            |
