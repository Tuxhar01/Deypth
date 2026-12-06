---
inclusion: always
---

# Evidence integrity invariants

These safeguards are non-negotiable. Do not weaken, bypass or reinterpret them.

## Quotations and snapshots

- Model-proposed quotations must be found verbatim in the preserved snapshot. Unmatched quotations never become evidence.
- Offsets are UTF-16 code units. Snapshot and span SHA-256 hashes must match stored content.
- Exact quotation containment does not establish semantic correctness, and it is not proof the source is truthful. Containment is separate from semantic support.
- Cryptographic snapshot integrity is not cryptographic proof of semantic truth. Never describe it that way.
- Unsupported model conclusions fail closed.

## Numerical reasoning

Internal contradictions are computed deterministically from submitted values and need no citation. This is a separate evidence pathway and does not go through the source policy. Unsupported fractions, percentages and ranges never become verified findings.

## Source policy (single module: `policy/evidence-policy.ts`)

| Class                                                  | May establish a conclusion | Corroboration                                                                                          |
| ------------------------------------------------------ | -------------------------- | ------------------------------------------------------------------------------------------------------ |
| Established (primary, academic, research, news agency) | Yes, alone                 | Not required                                                                                           |
| Verified secondary (for example encyclopedias)         | No, not alone              | Needs a second verified secondary source on a different registered domain with no shared-origin signal |
| Unknown, social, self-published                        | Never                      | Cannot corroborate                                                                                     |

- Support and contradiction use identical thresholds.
- Eligible evidence on both sides means CONFLICTING. A definitive conclusion is not drawn from a disputed record.
- A different domain or publisher does not establish independence. Domain diversity is a scheduling heuristic.
- Canonical links, hyperlinks, attribution statements and text overlap are signals. They withhold corroboration credit. They must not be treated as confirmed editorial dependence, and their absence does not prove independence.
- Framing and material-omission eligibility is stricter: only established sources.
- Official hosts are recognised only by whole-label suffix match against a curated list of registry-restricted government suffixes (`policy/official-sources.ts`). A host that merely looks governmental is not official. Recognition says who published a page, not that it is correct.
- Scheduling priority (`candidateSchedulingPriority`) decides what to fetch first. It grants no authority.
- A claim decided only by an internal numerical contradiction skips atomic comparisons. Contextual sources are still compared.
- Never weaken evidence requirements to force a verdict. Never force a demo verdict.

## Framing

Keep atomic factual accuracy distinct from overall framing. Verified contextual evidence is required for a finding. NO_OMISSION_OBSERVED is a limited observation over the evaluated sample, not proof of complete framing.

A verified span that adds no word or number beyond the statement cannot be omitted context (`spanAddsContextBeyondStatement`). A finding with only such spans is UNDETERMINED.

Evidence-linked narratives (`narrative-grounding.ts`): every generated framing sentence is classified as verified context (linked to span ids), model interpretation, deterministic calculation or unverified. Unverified sentences are removed and counted, never shown as findings. A finding whose omitted context has no verified or calculated sentence fails closed. Lexical grounding shows a sentence is drawn from evidence, not that it is true.

## Deterministic stance consistency (comparison)

`evidence-consistency.ts` and `core/numeric-compatibility.ts` can only withhold a stance, never create one:

- Figures are compared at their stated precision and scope (rounding, "exactly" vs "approximately", units, rate denominators, ranges, inequalities, years, scope qualifiers). No universal percentage tolerance. Unestablished precision or scope abstains.
- A projection ("could eventually", "up to") cannot establish or refute a reported figure.
- A quotation inside instruction-like source text is not evidence; a stance matching an embedded instruction is withheld. Pattern-based and incomplete: not immunity.
- A contradiction whose quotation restates the claim without negation or a conflicting figure, and a support whose quotation negates the claim, are withheld.

## Provenance

When a fallback serves any call, the API (`providersUsed`), UI and clipboard list every provider and model that served the report.

## Reporting

- Claim-specific uncertainty lives on its claim (`uncertaintyReasons`). Never promote it to the investigation-level note.
- Distinguish provider unavailability, rate limit, request timeout, deadline exhaustion, budget exhaustion, insufficient evidence and conflicting evidence.
- Do not present an incomplete investigation as exhaustive. Technical notices and `evidenceCoverage.isComplete` carry that.
- API, UI and clipboard reports must agree.

## Requirements for later phases

- Compare must distinguish numerical contradiction, semantic contradiction, scope difference and unresolved alignment.
- Trace must not infer editorial dependence from hyperlinks, canonical links, attribution statements or text overlap.
- Every evidence-bearing model must pass semantic evaluation before activation. Schema validity and quotation containment are not enough.
