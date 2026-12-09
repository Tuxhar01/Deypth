import type {
  FactualStatus,
  FramingStatus,
  SourceTrustTier,
  VerificationStatus,
} from '@ghostwriter/core';

export interface StatusMeta {
  label: string;
  description: string;
  variant: 'success' | 'warning' | 'danger' | 'info' | 'neutral';
}

/**
 * Human-readable mapping for FactualStatus values.
 */
export const FACTUAL_STATUS_META: Record<FactualStatus, StatusMeta> = {
  FACTUALLY_ACCURATE: {
    label: 'Factually Accurate',
    description:
      'Atomic assertions in this claim are corroborated by verified quotations in independent sources.',
    variant: 'success',
  },
  FACTUALLY_INACCURATE: {
    label: 'Factually Inaccurate',
    description:
      'Verified quotations in independent sources directly contradict key assertions in this claim.',
    variant: 'danger',
  },
  PARTIALLY_ACCURATE: {
    label: 'Partially Accurate',
    description:
      'Some assertions are supported by evidence, but critical details or figures are disputed or incorrect.',
    variant: 'warning',
  },
  UNVERIFIABLE: {
    label: 'Could Not Verify',
    description:
      'Available public evidence was insufficient or too ambiguous to confirm or refute this assertion.',
    variant: 'neutral',
  },
};

/**
 * Human-readable mapping for FramingStatus values.
 */
export const FRAMING_STATUS_META: Record<FramingStatus, StatusMeta> = {
  ACCURATELY_FRAMED: {
    label: 'Accurately Framed',
    description:
      'The presentation preserves original context without omitting critical qualifiers, dates, or denominators.',
    variant: 'success',
  },
  MISLEADING_OMISSION: {
    label: 'Misleading Omission',
    description:
      'Key context or qualifiers were omitted, leading to an altered perception of the underlying facts.',
    variant: 'warning',
  },
  DECONTEXTUALIZED: {
    label: 'Decontextualized',
    description:
      'The statement extracts real facts or quotes but isolates them from the context necessary to understand them.',
    variant: 'warning',
  },
  EXAGGERATED_MAGNITUDE: {
    label: 'Exaggerated Magnitude',
    description:
      'The assertion overstates the scope, certainty, impact, or significance of the underlying finding.',
    variant: 'warning',
  },
  DISTORTED_DENOMINATOR: {
    label: 'Distorted Denominator',
    description:
      'Presents raw numbers without the relevant population, baseline, or denominator needed for accurate comparison.',
    variant: 'warning',
  },
  UNDETERMINED: {
    label: 'Framing Undetermined',
    description:
      'Evidence is insufficient to reach an objective conclusion regarding contextual framing.',
    variant: 'neutral',
  },
};

/**
 * Human-readable mapping for SourceTrustTier values.
 */
export const SOURCE_TRUST_TIER_META: Record<SourceTrustTier, { label: string; badge: string }> = {
  PRIMARY_OFFICIAL: {
    label: 'Primary / Official Source',
    badge: 'Official',
  },
  PEER_REVIEWED_ACADEMIC: {
    label: 'Academic / Institutional Source',
    badge: 'Academic',
  },
  ESTABLISHED_RESEARCH_ORGANIZATION: {
    label: 'Established Research Organization',
    badge: 'Research',
  },
  REPUTABLE_NEWS_AGENCY: {
    label: 'Reputable News Agency',
    badge: 'News',
  },
  SECONDARY_REPORTING: {
    label: 'Secondary Reporting',
    badge: 'Secondary',
  },
  SELF_PUBLISHED_OR_SOCIAL: {
    label: 'Self-Published / Social Media',
    badge: 'Social',
  },
  UNKNOWN_UNVERIFIED: {
    label: 'Unclassified Web Source',
    badge: 'Web',
  },
};

/**
 * Human-readable mapping for VerificationStatus values.
 */
export const VERIFICATION_STATUS_META: Record<
  VerificationStatus,
  { label: string; description: string; isVerified: boolean }
> = {
  EXACT_MATCH_VERIFIED: {
    label: 'Exact Match Verified',
    description:
      'Character-exact text-span match aligned to UTF-16 code-unit offsets within the preserved source snapshot.',
    isVerified: true,
  },
  NORMALIZED_MATCH_VERIFIED: {
    label: 'Normalized Match Verified',
    description:
      'Matches source snapshot after normalizing non-semantic whitespace and punctuation.',
    isVerified: true,
  },
  OFFSET_MISMATCH: {
    label: 'Offset Mismatch',
    description: 'Quotation offsets do not align with snapshot content.',
    isVerified: false,
  },
  HASH_MISMATCH: {
    label: 'Hash Mismatch',
    description: 'Span cryptographic hash does not match computed snapshot hash.',
    isVerified: false,
  },
  SOURCE_UNREACHABLE: {
    label: 'Source Unreachable',
    description: 'Original source could not be retrieved during verification.',
    isVerified: false,
  },
  SOURCE_SNAPSHOT_MISMATCH: {
    label: 'Snapshot Mismatch',
    description: 'Stored snapshot differs from retrieved source state.',
    isVerified: false,
  },
  AMBIGUOUS_MATCH: {
    label: 'Ambiguous Match',
    description: 'Quotation occurs in multiple conflicting locations in the source.',
    isVerified: false,
  },
  PARTIAL_WORD_MATCH: {
    label: 'Partial Word Match',
    description: 'Quotation truncates word boundaries.',
    isVerified: false,
  },
  UNVERIFIED: {
    label: 'Unverified',
    description: 'Quotation has not completed deterministic verification.',
    isVerified: false,
  },
};

/**
 * Human-readable mapping for investigation outcome status.
 */
export const INVESTIGATION_STATUS_META: Record<
  'COMPLETED' | 'INSUFFICIENT_EVIDENCE' | 'EVALUATION_INCOMPLETE' | 'PARTIAL_FAILURE' | 'FAILED',
  { label: string; description: string; variant: 'success' | 'warning' | 'info' | 'danger' }
> = {
  COMPLETED: {
    label: 'Investigation Complete',
    description:
      'Public sources retrieved, analyzed, and supported by deterministically verified citations.',
    variant: 'success',
  },
  PARTIAL_FAILURE: {
    label: 'Completed with Partial Technical Errors',
    description:
      'Verified citations were recovered, but one or more sources could not be analyzed due to transient provider issues.',
    variant: 'warning',
  },
  INSUFFICIENT_EVIDENCE: {
    label: 'Insufficient Verifiable Evidence',
    description:
      'Evidence sources were retrieved and evaluated, but independent quotations did not confirm or refute the claim.',
    variant: 'info',
  },
  EVALUATION_INCOMPLETE: {
    label: 'Evaluation Incomplete (Provider Budget Cap)',
    description:
      'Claims and sources were discovered, but evidence comparisons could not be completed within the allocated provider quota.',
    variant: 'warning',
  },
  FAILED: {
    label: 'Investigation Failed',
    description: 'The investigation encountered an irrecoverable server or pipeline error.',
    variant: 'danger',
  },
};

/**
 * Human-readable mapping for known backend error codes.
 */
export const ERROR_CODE_META: Record<
  string,
  { title: string; explanation: string; retryable: boolean }
> = {
  UPSTREAM_PROVIDER_UNAVAILABLE: {
    title: 'Upstream AI Provider Unavailable',
    explanation:
      'The AI analysis service is experiencing high demand or transient downtime (HTTP 503). You can try again in a few moments.',
    retryable: true,
  },
  DEADLINE_EXCEEDED: {
    title: 'Investigation Deadline Exceeded',
    explanation:
      'The investigation took longer than the server execution threshold (115 seconds) while retrieving and analyzing multi-source evidence. You can retry the request.',
    retryable: true,
  },
  CLIENT_THROTTLED: {
    title: 'Too Many Requests',
    explanation:
      'You have submitted multiple investigations recently. Please wait a short moment before submitting another statement.',
    retryable: true,
  },
  DEMO_ACCESS_REQUIRED: {
    title: 'Demo Access Key Required',
    explanation:
      'This preview deployment requires an authorized demo access key to execute live investigations.',
    retryable: true,
  },
  PROVIDER_RATE_LIMIT: {
    title: 'Upstream Rate Limit Reached',
    explanation:
      'The external model provider rate limit was exceeded. Please wait a short moment before retrying.',
    retryable: true,
  },
  SERVER_BUSY: {
    title: 'Server at Capacity',
    explanation:
      'The server is currently processing the maximum number of concurrent investigations. Please try again in 5–10 seconds.',
    retryable: true,
  },
  CONFIGURATION_ERROR: {
    title: 'Server Configuration Incomplete',
    explanation:
      'Required API credentials (GEMINI_API_KEY, TAVILY_API_KEY) are missing or invalid on the server.',
    retryable: false,
  },
  PROVIDER_AUTH_ERROR: {
    title: 'Provider Authentication Failed',
    explanation: 'The configured model or search API key was rejected by the upstream service.',
    retryable: false,
  },
  VALIDATION_ERROR: {
    title: 'Invalid Claim Input',
    explanation:
      'The submitted text did not pass validation (empty, whitespace-only, or exceeded 5,000 characters).',
    retryable: false,
  },
  MALFORMED_JSON: {
    title: 'Malformed Request',
    explanation: 'The request body could not be parsed as valid JSON.',
    retryable: false,
  },
  INTERNAL_ERROR: {
    title: 'Internal Server Error',
    explanation: 'An unexpected internal error occurred during the investigation pipeline.',
    retryable: true,
  },
};

/**
 * Human-readable mapping for statement framing evidence outcomes.
 */
export const STATEMENT_FRAMING_OUTCOME_META: Record<
  string,
  { label: string; description: string }
> = {
  QUOTE_NOT_IN_SNAPSHOT: {
    label: 'Quote Verification Rejected',
    description:
      'Proposed evidence quotation was not found verbatim in source snapshot. Evaluated closed as Undetermined to prevent citation hallucination.',
  },
  QUOTE_NOT_IN_EXCERPT: {
    label: 'Outside Selected Excerpt',
    description: 'Evidence quotation was located in snapshot but outside candidate window.',
  },
  SPAN_HASH_MISMATCH: {
    label: 'Hash Mismatch',
    description: 'Snapshot cryptographic hash did not match verification record.',
  },
  OFFSET_MISMATCH: {
    label: 'Offset Mismatch',
    description: 'Passage boundaries did not align with source text.',
  },
  NO_OMISSION_OBSERVED: {
    label: 'No Omission Observed',
    description:
      'No material omission or framing distortion was observed within the evaluated sample of contextual evidence (limited observation over evaluated sample; does not guarantee exhaustive or complete framing accuracy).',
  },
  SOURCE_UNREACHABLE: {
    label: 'Source Unreachable',
    description: 'Snapshot text was missing or unreachable during verification.',
  },
  CONTRADICTORY_CONTEXTUAL_EVIDENCE: {
    label: 'Contradictory Evidence',
    description: 'Contextual sources disagree on baselines or denominators.',
  },
  PREMISE_DISPUTED: {
    label: 'Premise Disputed',
    description: 'Underlying factual premises remain unverifiable or disputed.',
  },
  INSUFFICIENT_EVIDENCE: {
    label: 'Insufficient Evidence',
    description: 'Public evidence is insufficient to verify narrative framing.',
  },
  PROVIDER_QUOTA_EXCEEDED: {
    label: 'Quota Limit Exceeded',
    description: 'Provider request allowance reached before framing synthesis completed.',
  },
  INVESTIGATION_TIMEOUT: {
    label: 'Execution Timeout',
    description: 'Investigation deadline reached before framing synthesis completed.',
  },
  BUDGET_EXHAUSTED: {
    label: 'Request Budget Exhausted',
    description:
      'The investigation request budget was used up before framing synthesis could run. This is an internal limit, not a provider outage.',
  },
  PROVIDER_UNAVAILABLE: {
    label: 'Provider Unavailable',
    description: 'The AI provider was unavailable when framing synthesis was attempted.',
  },
  LOW_CREDIBILITY_SOURCE: {
    label: 'Low Credibility Source',
    description:
      'Proposed evidence source did not meet institutional editorial credibility standards required to substantiate a material framing omission.',
  },
  CRYPTOGRAPHICALLY_VERIFIED: {
    label: 'Exact Quotation Match',
    description:
      'Quoted text matches the captured source snapshot character-for-character (confirms quotation accuracy, not factual truth).',
  },
  PREMISE_INACCURATE: {
    label: 'Premise Inaccurate',
    description:
      'One or more underlying factual subclaims are refuted by evidence; factual inaccuracy takes precedence.',
  },
  SEMANTIC_SUPPORT_UNVERIFIED: {
    label: 'Semantic Support Unverified',
    description:
      'Cited evidence does not substantiate the alleged missing context or represents ordinary brevity.',
  },
  INSUFFICIENT_CONTEXTUAL_COVERAGE: {
    label: 'Insufficient Contextual Coverage',
    description:
      'Zero contextual sources were retrieved to check for omitted denominators or historical context.',
  },
  UNVERIFIED: {
    label: 'Unverified',
    description: 'Framing assessment could not be deterministically verified.',
  },
};

export const PERSISTENCE_STATUS_LABEL: Record<string, string> = {
  PERSISTED: 'Saved in private workspace',
  TRANSIENT_NON_PERSISTED: 'Temporary session (not saved)',
  PERSISTENCE_FAILED: 'Save failed (temporary session)',
};

export function humanizeEnumCode(code: string | null | undefined): string {
  if (!code) return 'Not recorded';
  const framing = FRAMING_STATUS_META[code as FramingStatus];
  if (framing) return framing.label;
  const factual = FACTUAL_STATUS_META[code as FactualStatus];
  if (factual) return factual.label;
  const outcome = STATEMENT_FRAMING_OUTCOME_META[code];
  if (outcome) return outcome.label;
  return code
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * Translates durable workspace job execution states and module result statuses into plain,
 * non-misleading language (e.g. Review triage finishing never reads as "Completed" verification).
 */
export function humanizeWorkspaceJob(
  state: string,
  resultStatus: string | null | undefined,
  module: 'INVESTIGATION' | 'COMPARE' | 'REVIEW',
): string {
  if (state === 'QUEUED') return 'Queued';
  if (state === 'RUNNING') return module === 'REVIEW' ? 'Triaging draft…' : 'Running…';
  if (state === 'CANCELLED') return 'Cancelled';
  if (state === 'INTERRUPTED') return 'Interrupted before finishing';
  if (state === 'FAILED') return 'Failed';
  if (state === 'PARTIAL_FAILURE') {
    return module === 'REVIEW' ? 'Partial triage result' : 'Finished with partial errors';
  }
  if (state === 'COMPLETED') {
    if (module === 'REVIEW') {
      return resultStatus === 'PARTIAL'
        ? 'Partial triage (select claims to check)'
        : 'Triage ready (select claims to check)';
    }
    if (module === 'COMPARE') {
      return resultStatus === 'PARTIAL'
        ? 'Comparison finished (partial coverage)'
        : 'Comparison ready';
    }
    if (resultStatus === 'EVALUATION_INCOMPLETE') return 'Finished · Evaluation incomplete';
    if (resultStatus === 'INSUFFICIENT_EVIDENCE') return 'Finished · Insufficient evidence';
    if (resultStatus === 'PARTIAL_FAILURE') return 'Finished · Partial result';
    return 'Finished';
  }
  return humanizeEnumCode(state);
}

export const PIPELINE_STAGE_LABEL: Record<string, string> = {
  CLAIM_EXTRACTION: 'Identifying claims',
  SOURCE_DISCOVERY: 'Finding relevant sources',
  EVIDENCE_COLLECTION: 'Collecting source pages',
  CLAIM_SOURCE_COMPARISON: 'Checking evidence',
  MISSING_CONTEXT_DETECTION: 'Examining missing context',
  STATEMENT_FRAMING_SYNTHESIS: 'Examining missing context',
  REPORT_RECONSTRUCTION: 'Preparing findings',
};

export function humanizePipelineStage(stage: string | null | undefined): string {
  if (!stage) return 'Processing';
  const mapped = PIPELINE_STAGE_LABEL[stage.toUpperCase()];
  if (mapped) return mapped;
  return humanizeEnumCode(stage);
}
