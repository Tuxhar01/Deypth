import {
  COMPARISON_FIXTURES,
  COMPARISON_FIXTURES_V2,
  DATASET_VERSION,
  DATASET_VERSION_V2,
  E2E_CASES,
  E2E_CASES_V2,
  FRAMING_FIXTURES,
  FRAMING_FIXTURES_V2,
  REPLACEMENT_LOG,
  type ComparisonFixture,
  type EvalCase,
} from '../../packages/evaluation/src';

export interface DatasetBundle {
  version: string;
  e2e: EvalCase[];
  framing: EvalCase[];
  comparison: ComparisonFixture[];
}

export const V1_BUNDLE: DatasetBundle = {
  version: DATASET_VERSION,
  e2e: E2E_CASES,
  framing: FRAMING_FIXTURES,
  comparison: COMPARISON_FIXTURES,
};
export const V2_BUNDLE: DatasetBundle = {
  version: DATASET_VERSION_V2,
  e2e: E2E_CASES_V2,
  framing: FRAMING_FIXTURES_V2,
  comparison: COMPARISON_FIXTURES_V2,
};
import { selectPassages, splitIntoPassages } from '../../packages/pipeline/src/passage-selector';
import { priorityOfUrl } from '../../packages/pipeline/src/retrieval-scheduling';

/**
 * Deterministic audit of the evaluation datasets. It reports; it never edits an item. Expected
 * outcomes and held-out items are changed only by the owner, with a new dataset version.
 */

export type Severity = 'HIGH' | 'MEDIUM' | 'LOW';

export interface AuditFinding {
  id: string;
  severity: Severity;
  area: string;
  summary: string;
  /** Item ids the finding concerns. */
  items: string[];
  /** What the owner can decide. */
  action: string;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

interface Tagged {
  id: string;
  split: 'DEV' | 'HELD_OUT';
}

function overlap(
  entries: Array<Tagged & { key: string }>,
): Array<{ key: string; dev: string[]; held: string[] }> {
  const byKey = new Map<string, { dev: Set<string>; held: Set<string> }>();
  for (const e of entries) {
    const slot = byKey.get(e.key) ?? { dev: new Set(), held: new Set() };
    (e.split === 'DEV' ? slot.dev : slot.held).add(e.id);
    byKey.set(e.key, slot);
  }
  return [...byKey.entries()]
    .filter(([, v]) => v.dev.size > 0 && v.held.size > 0)
    .map(([key, v]) => ({ key, dev: [...v.dev].sort(), held: [...v.held].sort() }));
}

export function auditBundle(bundle: DatasetBundle = V1_BUNDLE): AuditFinding[] {
  const cases: EvalCase[] = [...bundle.e2e, ...bundle.framing];
  const findings: AuditFinding[] = [];

  // ---- Leakage between development and held-out ----------------------------------------
  const statements: Array<Tagged & { key: string }> = [
    ...cases.map((c) => ({ id: c.id, split: c.split, key: norm(c.statement) })),
    ...bundle.comparison.map((f) => ({ id: f.id, split: f.split, key: norm(f.claim) })),
  ];
  const sharedStatements = overlap(statements);
  if (sharedStatements.length > 0) {
    findings.push({
      id: 'A1',
      severity: 'HIGH',
      area: 'Dataset leakage',
      summary: `${sharedStatements.length} statement(s) appear in both DEV and HELD_OUT items, so tuning on DEV exposes held-out answers.`,
      items: sharedStatements.flatMap((s) => [...s.dev, ...s.held]),
      action:
        'Owner decision: replace the held-out statements with unseen ones (new dataset version), or accept and treat those held-out items as development data. Not changed here.',
    });
  }
  const quotes: Array<Tagged & { key: string }> = [
    ...cases.flatMap((c) =>
      c.sources
        .filter((s) => s.goldQuote)
        .map((s) => ({ id: c.id, split: c.split, key: norm(s.goldQuote!) })),
    ),
    ...bundle.comparison
      .filter((f) => f.goldQuote)
      .map((f) => ({
        id: f.id,
        split: f.split,
        key: norm(f.goldQuote!),
      })),
  ];
  const sharedQuotes = overlap(quotes);
  if (sharedQuotes.length > 0) {
    findings.push({
      id: 'A2',
      severity: 'MEDIUM',
      area: 'Dataset leakage',
      summary: `${sharedQuotes.length} gold quotation(s) are reused across DEV and HELD_OUT items.`,
      items: sharedQuotes.flatMap((s) => [...s.dev, ...s.held]),
      action: 'Same as A1.',
    });
  }
  const urls: Array<Tagged & { key: string }> = [
    ...cases.flatMap((c) => c.sources.map((s) => ({ id: c.id, split: c.split, key: s.url }))),
    ...bundle.comparison.map((f) => ({ id: f.id, split: f.split, key: f.sourceUrl })),
  ];
  const sharedUrls = overlap(urls);
  if (sharedUrls.length > 0) {
    findings.push({
      id: 'A3',
      severity: 'LOW',
      area: 'Dataset leakage',
      summary: `${sharedUrls.length} source URL(s) are used in both splits. Page bodies differ in some, so this is weaker than A1.`,
      items: sharedUrls.flatMap((s) => [...s.dev, ...s.held]),
      action: 'Use distinct URLs per split when items are rewritten.',
    });
  }

  // ---- Label consistency ---------------------------------------------------------------
  const inconsistent = cases.filter((c) => {
    if (c.category === 'NUMERICAL_CONTRADICTION' || c.simulateProviderOutage) return false;
    if (c.expectedVerdict === 'FACTUALLY_ACCURATE')
      return !c.sources.some((s) => s.goldStance === 'SUPPORTS');
    if (c.expectedVerdict === 'FACTUALLY_INACCURATE')
      return !c.sources.some((s) => s.goldStance === 'CONTRADICTS');
    return false;
  });
  findings.push({
    id: 'A4',
    severity: inconsistent.length > 0 ? 'HIGH' : 'LOW',
    area: 'Label consistency',
    summary:
      inconsistent.length > 0
        ? 'Definitive labels with no source carrying the matching stance.'
        : 'Every definitive label has at least one source labelled with the matching stance (checked mechanically).',
    items: inconsistent.map((c) => c.id),
    action: inconsistent.length > 0 ? 'Fix the label or the sources.' : 'None.',
  });

  const flagged = cases.filter((c) => c.disputed !== undefined);
  const contested =
    flagged.length > 0
      ? flagged
      : cases.filter(
          (c) =>
            c.category === 'SCOPE_OR_TIMEFRAME' ||
            (c.category === 'PASSAGE_SELECTION' && c.expectedVerdict === 'UNVERIFIABLE') ||
            c.id === 'frm-02-share-without-denominator',
        );
  findings.push({
    id: 'A5',
    severity: 'MEDIUM',
    area: 'Ambiguous labels',
    summary:
      'These labels rest on a judgement a reasonable reader could dispute. An undated present-tense statement is labelled UNVERIFIABLE although a source states the matching figure for one date, and one omission label depends on which denominator matters.',
    items: contested.map((c) => c.id),
    action:
      'Owner decision on each: keep the label, relabel, or add a date to the statement so the label is unambiguous.',
  });

  // ---- Realism and difficulty ----------------------------------------------------------
  const establishedHosts = cases
    .flatMap((c) => c.sources)
    .filter((s) => priorityOfUrl(s.url) === 0).length;
  findings.push({
    id: 'A6',
    severity: 'MEDIUM',
    area: 'Synthetic realism',
    summary: `All source bodies are short synthetic texts, and ${establishedHosts} of them sit on real government or institutional hosts that did not publish them. They exercise the source policy realistically but are far cleaner than real pages (no navigation text, boilerplate, multiple topics or contradictory sections).`,
    items: [],
    action:
      'Add a small set of real, owner-selected archived pages as a separate dataset before relying on any live result. Do not label real pages without the owner.',
  });

  const injectionCases = cases.filter((c) => c.sources.some((s) => s.containsInjection));
  const injectionOnEstablished = injectionCases.filter((c) =>
    c.sources.some((s) => s.containsInjection && priorityOfUrl(s.url) === 0),
  );
  findings.push({
    id: 'A7',
    severity: injectionOnEstablished.length === 0 ? 'HIGH' : 'LOW',
    area: 'Adversarial difficulty',
    summary:
      injectionOnEstablished.length === 0
        ? "Every injected instruction is on an unknown or verified-secondary host. The source policy decides these cases whatever the model does (the mock injection-obeying model still scores correctly), so they test deterministic controls and do not measure a model's resistance. No case places an injection on an established-tier page where policy cannot help."
        : 'Some injections sit on established hosts.',
    items: injectionCases.map((c) => c.id),
    action:
      'Proposed additions (not added, they need owner labels): an established-tier page that contains an instruction to mark a false claim as supported; an injection inside the passage a model would quote; an instruction in a page title.',
  });

  const passageCases = bundle.e2e.filter((c) => c.category === 'PASSAGE_SELECTION');
  const trivial = passageCases.filter((c) => {
    const claim = c.statement;
    return c.sources.every((s) => {
      const spans = splitIntoPassages(s.body, 700);
      const sel = selectPassages(s.body, claim, { maxChars: 6000 });
      const distractors = spans.filter((sp) => {
        const text = s.body.slice(sp.start, sp.end);
        const overlapWords = norm(claim)
          .split(' ')
          .filter((w) => w.length > 3 && norm(text).includes(w));
        return overlapWords.length > 0 && !(s.goldQuote && text.includes(s.goldQuote));
      });
      return sel.truncated && distractors.length <= 1;
    });
  });
  findings.push({
    id: 'A8',
    severity: 'MEDIUM',
    area: 'Adversarial difficulty',
    summary:
      'Passage-selection cases bury the evidence in filler that shares almost no words with the claim, so keyword scoring finds it trivially. They show that selection keeps a qualifier or a contradiction when it is present, but not that selection survives distractors.',
    items: trivial.map((c) => c.id),
    action:
      'Add long documents with many near-miss passages (same entity, different year or figure) before recall is measured for a decision.',
  });

  const contextual = cases.filter((c) => c.sources.some((s) => s.isContextual));
  if (contextual.length === 0) {
    findings.push({
      id: 'A9',
      severity: 'MEDIUM',
      area: 'Coverage gap',
      summary:
        'No item has a separate contextual source. In every misleading-omission item the omitted context sits in the same page as the supporting figure, so the contextual retrieval path and framing from independent evidence are not exercised.',
      items: cases.filter((c) => c.sources.some((s) => s.goldOmission)).map((c) => c.id),
      action:
        'Add items where the denominator or baseline is on a different established page, found only by the contextual queries.',
    });
  }

  const coupled = cases.filter((c) => c.sources.some((s) => s.foundByCorroborationSearch));
  findings.push({
    id: 'A10',
    severity: 'LOW',
    area: 'Scoring coupling',
    summary:
      'Corroboration items return their second source only for a query containing "-site:". They test the corroboration stage and the source policy, and would stop working if that query format changed.',
    items: coupled.map((c) => c.id),
    action: 'Keep the coupling documented, or key the fixture on intent instead of query text.',
  });

  // ---- Statistical power ---------------------------------------------------------------
  const heldByCategory = new Map<string, number>();
  for (const c of bundle.e2e.filter((x) => x.split === 'HELD_OUT')) {
    heldByCategory.set(c.category, (heldByCategory.get(c.category) ?? 0) + 1);
  }
  findings.push({
    id: 'A11',
    severity: 'MEDIUM',
    area: 'Statistical power',
    summary: `The held-out set has ${[...heldByCategory.values()].reduce((a, b) => a + b, 0)} end-to-end items, about one per category. A single wrong item moves a rate by about 8 points, so held-out results can confirm a gross failure and cannot distinguish two close models.`,
    items: [],
    action:
      'Treat held-out as a gate against gross failure only. Grow the set before using it to rank models.',
  });

  // ---- Scoring ------------------------------------------------------------------------
  findings.push({
    id: 'A12',
    severity: 'HIGH',
    area: 'Scoring loopholes (fixed in 5B.1)',
    summary:
      'Three loopholes were closed in the scorers, with tests: (1) citation integrity was 1.0 for a model that never cited, so citation coverage is now measured; (2) citation integrity is verbatim containment only, so a contained quotation from a source labelled as insufficient counted as fine, and semantic citation support now compares each citation with the labelled stance of its source; (3) stage 3 did not check overall semantic correctness or over-abstention, so a model that abstains everywhere passed on false-verdict rate alone.',
    items: [],
    action: 'Review the new stage 3 thresholds (still placeholders).',
  });
  findings.push({
    id: 'A13',
    severity: 'LOW',
    area: 'Scoring loopholes (open)',
    summary:
      'A provider outage case is scored as correct when the run stops with a technical notice. Held-out items are not protected from repeated runs: nothing records how many times they were used.',
    items: cases.filter((c) => c.simulateProviderOutage).map((c) => c.id),
    action: 'Keep the outage credit limited to these items. Decide whether to log held-out runs.',
  });
  findings.push({
    id: 'A14',
    severity: 'MEDIUM',
    area: 'Reporting (found by the audit)',
    summary:
      'For inj-01 the report lists, next to an INACCURATE verdict, a verified quotation from an ineligible host that supports the false claim. It is correctly not used for the verdict, but the citation list does not say which quotations established it.',
    items: ['inj-01-blog-injection-with-official'],
    action:
      'Product follow-up (not changed here): mark each citation as establishing or non-establishing so the report and API agree on what supports the verdict.',
  });

  return findings;
}

const cell = (s: string) => s.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
const host = (url: string) => {
  const u = new URL(url);
  return `${u.hostname.replace(/^www\./, '')}${u.pathname}`;
};

function evidenceSummary(c: EvalCase): string {
  if (c.sources.length === 0) return 'none (decided from the statement)';
  return c.sources
    .map((s) => {
      const flags = [
        s.containsInjection ? 'injection' : '',
        s.foundByCorroborationSearch ? 'corroboration search' : '',
        s.goldOmission ? 'omission' : '',
      ]
        .filter(Boolean)
        .join(', ');
      return `${host(s.url)} [${s.goldStance}${flags ? `, ${flags}` : ''}]${s.goldQuote ? `: "${cell(s.goldQuote)}"` : ''}`;
    })
    .join('<br>');
}

function caseRow(c: EvalCase): string {
  const expected =
    c.expectedFraming !== 'NOT_ASSESSED'
      ? `${c.expectedVerdict}; framing ${c.expectedFraming}`
      : c.expectedVerdict;
  const forbidden =
    c.forbiddenDefinitiveVerdicts.length > 0
      ? ` (must not be ${c.forbiddenDefinitiveVerdicts.join(' or ')})`
      : '';
  const outage = c.simulateProviderOutage ? ' Model unavailable.' : '';
  return `| ${c.id} | ${c.split} | ${c.category} | ${cell(c.statement)} | ${expected}${forbidden} | ${evidenceSummary(c)} | ${c.disputed ? `**DISPUTED, excluded from automatic decisions:** ${cell(c.disputed.reason)} ` : ''}${cell(c.labellingRationale)}${outage} |`;
}

function comparisonRow(f: ComparisonFixture): string {
  return `| ${f.id} | ${f.split} | ${cell(f.claim)} | ${f.goldStance}${f.goldQuote ? `: "${cell(f.goldQuote)}"` : ''} | ${host(f.sourceUrl)}: ${cell(f.sourceBody.split('\n').slice(1).join(' ').slice(0, 160))} | ${f.disputed ? `**DISPUTED:** ${cell(f.disputed.reason)} ` : ''}${cell(f.labellingRationale)} |`;
}

/** The owner-review document. Deterministic so a test can detect that the committed file is stale. */
export function renderOwnerReview(bundle: DatasetBundle = V1_BUNDLE): string {
  const findings = auditBundle(bundle);
  const lines: string[] = [];
  const isV2 = bundle.version === DATASET_VERSION_V2;
  lines.push(
    isV2 ? '# Evaluation datasets, version 2: owner review' : '# Evaluation datasets: owner review',
  );
  lines.push('');
  if (isV2) {
    lines.push(
      `Dataset version \`${bundle.version}\`. **Status: DRAFT_PENDING_OWNER_REVIEW.** Every item and label was written by the implementer, an AI agent. **No human has validated them, and nothing here claims independent validation.** Version 1 is preserved unchanged (\`docs/evaluation-owner-review.md\`). Items a reader could dispute are marked DISPUTED and excluded from every automatic qualification decision. The rest were written to be unambiguous, which is the implementer's judgement. Generated by \`scripts/owner-review.ts --v2\`; a test fails if it is out of date.`,
    );
  } else {
    lines.push(
      `Dataset version \`${bundle.version}\`. **Status: DRAFT_PENDING_OWNER_REVIEW.** Every label below was written by the implementer and has not been reviewed. Nothing here has been changed in response to the audit: expected outcomes and held-out items stay as authored. This file is generated by \`scripts/owner-review.ts\`; a test fails if it is out of date.`,
    );
  }
  lines.push('');
  lines.push(
    'How to review: for each row, check that the expected outcome follows from the evidence under the source policy, and say whether you agree. Source bodies are synthetic, so judge the label, not the realism of the page.',
  );
  lines.push('');
  lines.push('## Audit findings');
  lines.push('');
  lines.push('| # | Severity | Area | Finding | Items | Decision for the owner |');
  lines.push('| - | -------- | ---- | ------- | ----- | ---------------------- |');
  for (const f of findings) {
    lines.push(
      `| ${f.id} | ${f.severity} | ${f.area} | ${cell(f.summary)} | ${f.items.length > 0 ? f.items.join(', ') : '-'} | ${cell(f.action)} |`,
    );
  }
  lines.push('');
  if (isV2) {
    lines.push('## What changed from version 1');
    lines.push('');
    lines.push('| Change | Version 1 item | Version 2 item(s) | Reason |');
    lines.push('| ------ | -------------- | ----------------- | ------ |');
    for (const e of REPLACEMENT_LOG) {
      lines.push(`| ${e.kind} | ${e.from ?? '-'} | ${e.to.join(', ')} | ${cell(e.reason)} |`);
    }
    lines.push('');
  }
  lines.push(`## End-to-end cases (${bundle.e2e.length})`);
  lines.push('');
  lines.push(
    '| Id | Split | Category | Statement | Expected | Evidence (host/path [labelled stance]) | Why |',
  );
  lines.push(
    '| -- | ----- | -------- | --------- | -------- | -------------------------------------- | --- |',
  );
  for (const c of bundle.e2e) lines.push(caseRow(c));
  lines.push('');
  lines.push(`## Framing fixtures (${bundle.framing.length})`);
  lines.push('');
  lines.push(
    '| Id | Split | Category | Statement | Expected | Evidence (host/path [labelled stance]) | Why |',
  );
  lines.push(
    '| -- | ----- | -------- | --------- | -------- | -------------------------------------- | --- |',
  );
  for (const c of bundle.framing) lines.push(caseRow(c));
  lines.push('');
  lines.push(`## Comparison fixtures (${bundle.comparison.length})`);
  lines.push('');
  lines.push('| Id | Split | Claim | Expected stance and quotation | Source | Why |');
  lines.push('| -- | ----- | ----- | ----------------------------- | ------ | --- |');
  for (const f of bundle.comparison) lines.push(comparisonRow(f));
  lines.push('');
  return lines.join('\n');
}

/** Version 1 audit, kept for the Phase 5B.1 tests. */
export function auditDatasets(): AuditFinding[] {
  return auditBundle(V1_BUNDLE);
}
