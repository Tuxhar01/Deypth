# Evidence policy

The single source of truth is `packages/pipeline/src/policy/evidence-policy.ts`. Stages must call its predicates instead of testing trust tiers directly.

## Source classes

| Class              | Trust tiers                                                                                                | Effect                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Established        | `PRIMARY_OFFICIAL`, `PEER_REVIEWED_ACADEMIC`, `ESTABLISHED_RESEARCH_ORGANIZATION`, `REPUTABLE_NEWS_AGENCY` | One verified quotation can establish a conclusion.        |
| Verified secondary | `SECONDARY_REPORTING` with a verified outlet and editorial process                                         | Cannot establish a conclusion alone. Needs corroboration. |
| Unverified         | `UNKNOWN_UNVERIFIED`, `SELF_PUBLISHED_OR_SOCIAL`, other secondary                                          | Never establishes a conclusion and cannot corroborate.    |

## Factual conclusions

Rules are identical for support and contradiction.

1. Unverified sources are ignored for conclusions.
2. Eligible sources on both sides produce `CONFLICTING`. The claim stays `UNVERIFIABLE` with reason `CONFLICTING_EVIDENCE`.
3. One established source establishes the conclusion.
4. Two verified secondary sources establish it only if they are published under different registered domains and show no shared-origin signal.
5. Otherwise the claim stays `UNVERIFIABLE` with reason `UNCORROBORATED_SECONDARY_SOURCE` or `INELIGIBLE_SOURCES_ONLY`.

Verdict values (`FACTUALLY_ACCURATE`, `FACTUALLY_INACCURATE`, `PARTIALLY_ACCURATE`, `UNVERIFIABLE`) are unchanged. Reasons are carried in the optional `uncertaintyReasons` field.

## Shared-origin signals

Different registered domains or publishers do not establish independence. The policy records observable signals only: same registered domain, a canonical URL on the other source, a direct link to the other page, an attribution statement naming the other source, and large textual overlap. A signal withholds corroboration credit. It is never reported as confirmed editorial dependence. The absence of signals does not prove independence, so corroboration is always described as independence unconfirmed.

## Framing and material omissions

Stricter than factual verdicts. Only established sources can substantiate an omission, including at claim level. Verified secondary sources cannot.

## Numerical reasoning

Contradictions computed from submitted values are a separate pathway and need no citation. They do not go through this policy.

## Not yet implemented

A bounded corroboration-seeking search when a single verified secondary source would otherwise decide a claim. Under the current policy such a claim reports `UNCORROBORATED_SECONDARY_SOURCE`. This is mandatory upcoming work. Persistence fidelity for stored reports is also mandatory before persistence is enabled.

## Phase 5B additions

- Official hosts are recognised only by whole-label suffix match against a curated list (`policy/official-sources.ts`). `gov.evil.com`, `evil-gov.com`, `nasa.gov.attacker.net` and `government-services.org` are not official. Recognition does not extend to the correctness of a page.
- `candidateSchedulingPriority` orders fetches (established, then verified secondary, then unknown, then social). It grants no authority. Eligibility is still decided by `classifyEvidenceSource` and `assessFactualEvidence`.
- When one verified secondary source would otherwise decide a claim, one bounded search looks for a second on a different registered domain. A different domain is still not independence: shared-origin signals still withhold credit. Failing to find one is reported on the claim as `CORROBORATION_NOT_FOUND` and does not mean none exists.
