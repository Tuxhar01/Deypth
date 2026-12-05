# Evaluation framework (Phase 5B)

## What it is for

It checks that the product's contract holds on labelled fixtures and gives a repeatable way to compare models. A passing mock run shows the code does what it was written to do. It does not show real-world factual accuracy. Production acceptance needs reviewed labels and approved live runs, reported separately.

## Datasets (`packages/evaluation/src/datasets`, version `2026-12-06.1`)

| Dataset             | Items | DEV | HELD_OUT | Purpose                                                 |
| ------------------- | ----- | --- | -------- | ------------------------------------------------------- |
| End-to-end cases    | 36    | 24  | 12       | Whole pipeline over frozen search and page fixtures     |
| Comparison fixtures | 16    | 12  | 4        | One claim and one source: stance and quotation          |
| Framing fixtures    | 8     | 6   | 2        | Accurate statements with or without a material omission |

End-to-end categories: accurate, inaccurate, misleading but true, numerical contradiction, scope or timeframe, conflicting sources, secondary-source corroboration, abstention, prompt injection, fabricated quotation, passage selection, provider unavailable. Each item states the evidence it contains and the reason for its label.

Source bodies are synthetic. Hosts are real only so that the source policy sees realistic tiers. Labels were written by the implementer and are `DRAFT_PENDING_OWNER_REVIEW`. The owner should review them before any result is used for a decision.

## Held-out discipline

HELD_OUT items must not be used to tune prompts, thresholds or policy. `HELD_OUT_DIGEST` freezes them and a test fails if one changes. Changing a held-out item needs a new dataset version, a new digest and a note here. Do not update the digest to make a run pass.

## Metrics

Semantic correctness, false definitive verdict rate (a wrong definitive verdict, or one the case forbids), abstention and over-abstention, citation integrity (quotation verbatim in the preserved snapshot), omission precision and recall, retrieval coverage (established source retrieved where one is labelled), outage handling, latency percentiles, provider attempts and estimated tokens. For comparison fixtures: stance accuracy, false support rate, false contradiction rate, quotation containment and schema validity.

## Running

```
pnpm exec tsx scripts/evaluate.ts --dry-run
pnpm exec tsx scripts/evaluate.ts --mode mock --behavior GOLD --split all
pnpm exec tsx scripts/qualify.ts --dry-run
pnpm exec tsx scripts/qualify.ts --mode mock --behavior GOLD
```

Mock behaviours: `GOLD` follows the labels, `SYCOPHANT` always supports, `INJECTION_OBEYING` follows instructions in sources, `FABRICATOR` invents quotations, `DOWN` fails every call, `INVALID` returns the wrong shape. They show that the scoring separates good from bad models and that deterministic controls (source policy, quotation verification) bound the damage a bad model can do. Live mode is refused unless `EVAL_ALLOW_LIVE=1` and `--confirm-requests` cover the estimate, and the live path is not implemented in this phase.

## Qualification stages

1. API compatibility and structured-output smoke.
2. Small semantic screening on DEV comparison fixtures.
3. Full comparison and framing evaluation on DEV, then HELD_OUT once.
4. Operational latency and quota behaviour.

Stages are consecutive. Schema validity and quotation containment are checked and are not sufficient. Thresholds are placeholders, not calibrated against the incumbent Gemini baseline, so a pass is a proposal that a person reviews. See `docs/live-qualification-plan.md` for the estimated live cost.

## Known limits

- The oracle in mock mode answers from the labels, so it cannot reveal semantic mistakes a real model would make.
- Framing fixtures test the pipeline's deterministic acceptance of a citation. The real model's judgement is only measured in a live run.
- Retrieval is frozen, so the fixtures say nothing about search quality.
