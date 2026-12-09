/**
 * Phase 13C.2: Frozen Compare semantic adjudication qualification runner.
 *
 *   pnpm exec tsx scripts/qualify-compare-adjudication.ts --dry-run
 *   QUAL_ALLOW_LIVE=1 pnpm exec tsx scripts/qualify-compare-adjudication.ts --live --confirm-requests 45
 *
 * Exercises the exact production `adjudicatePairWithEnforcement` path (prompt, schema,
 * temperature 0, PASSAGE_WINDOW, sentence-bounded quote verification, deterministic post-gates)
 * against frozen Phase 13C.2 DEV (15) and HELD_OUT (9) semantic-adjudication cases.
 * Stops after DEV if DEV fails. Hard ceiling: 45 physical requests, 0 search requests.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CompareClaim, CompareDocument, CompareSpan } from '@ghostwriter/core';
import {
  COMPARE_CASES,
  COMPARE_QUALIFICATION_CRITERIA_VERSION,
  COMPARE_QUALIFICATION_THRESHOLDS,
  DISPUTED_COMPARE_CASE_REASONS,
  PHASE9_DATASET_VERSION,
  RELATION_TO_FAMILY,
  classifyCompareCase,
  evaluateCompareQualification,
  phase9DatasetDigest,
  semanticAdjudicationCases,
  type CompareAdjudicationEvalItem,
  type CompareCase,
} from '../packages/evaluation/src';
import {
  DEFAULT_PASSAGE_MAX_CHARS,
  adjudicatePairWithEnforcement,
  claimFeatures,
  classifyPair,
  type CompareDocumentExecutionInput,
} from '../packages/pipeline/src';
import { passageSelectionDigest } from '../packages/pipeline/src/behavior-contract';
import { LLM_TASKS } from '../packages/pipeline/src/llm-task-config';
import { UNTRUSTED_CONTENT_NOTICE, fenceUntrusted } from '../packages/pipeline/src/prompt-safety';
import {
  PROMPT_VERSIONS,
  QualificationFileSchema,
  behaviorFingerprint,
  type QualificationRecord,
} from '../packages/providers/src';
import { computeSha256 } from '../packages/verification/src';
import { PreflightBudget, llmAdapters, type PreflightEnv } from './lib/preflight';

const argVal = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
};

const HARD_CEILING = Math.min(45, Math.max(1, Number(argVal('ceiling', '30')) || 30));
const CANDIDATE_ARG = argVal('candidate', 'gemini-3.1');
const CANDIDATE_PROVIDER: 'gemini' | 'groq' = CANDIDATE_ARG === 'groq-qwen' ? 'groq' : 'gemini';
const CANDIDATE_MODEL =
  CANDIDATE_PROVIDER === 'groq' ? 'qwen/qwen3.8-27b' : 'gemini-3.1-flash-lite';
const OUT_FILE = path.resolve(
  process.cwd(),
  CANDIDATE_PROVIDER === 'groq'
    ? 'docs/qualification/compare-adjudication-groq-qwen.json'
    : 'docs/qualification/compare-adjudication-gemini-3.1.json',
);
const REGISTRY_FILE = path.resolve(process.cwd(), 'config/qualification-registry.json');

function loadEnvFile(envPath: string): void {
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    const v = m[2]!.trim().replace(/^['"]|['"]$/g, '');
    if (process.env[m[1]!] === undefined && v.length > 0) process.env[m[1]!] = v;
  }
}

function compareAdjudicationFingerprint(): string {
  const prompt = `You compare two claims taken from two different documents a user submitted.
Classify the relationship of claim A to claim B as one of: EQUIVALENT, COMPATIBLE, DIRECT_CONTRADICTION, QUALIFICATION, ADDITIONAL_CONTEXT, SCOPE_DIFFERENCE, TEMPORAL_DIFFERENCE, DEFINITION_DIFFERENCE, UNRESOLVED.
Quote the exact words from each passage that support your answer. Do not judge which document is true, and do not infer intent or bias. If you are unsure, answer UNRESOLVED.
Claim A id: canary-a
Claim B id: canary-b

${UNTRUSTED_CONTENT_NOTICE}

Claim A:
${fenceUntrusted('CLAIM_A', 'Canary claim A.')}
Passage A:
${fenceUntrusted('PASSAGE_A', 'Canary claim A.')}
Claim B:
${fenceUntrusted('CLAIM_B', 'Canary claim B.')}
Passage B:
${fenceUntrusted('PASSAGE_B', 'Canary claim B.')}`;
  const schemaDescription =
    '{ "relationship": "string", "claimIds": ["string", "string"], "quoteA": "string", "quoteB": "string", "rationale": "string" }';
  return behaviorFingerprint({
    task: LLM_TASKS.compareAdjudication.task,
    promptVersion: PROMPT_VERSIONS.COMPARE_ADJUDICATION,
    prompts: [prompt],
    schemaDescriptions: [schemaDescription],
    outputSchema: LLM_TASKS.compareAdjudication.outputSchema,
    temperature: 0,
    passage: {
      mode: 'FULL_EXCERPT',
      maxChars: DEFAULT_PASSAGE_MAX_CHARS,
      selectorDigest: passageSelectionDigest('FULL_EXCERPT', DEFAULT_PASSAGE_MAX_CHARS),
    },
  });
}

function buildPairInputs(c: CompareCase) {
  const pair = c.pairs[0]!;
  const [iA, iB] = pair.docs ?? [0, 1];
  const makeDoc = (idx: number): CompareDocumentExecutionInput => {
    const d = c.documents[idx]!;
    const docId = `doc-${c.id}-${idx}`;
    const doc: Omit<CompareDocument, 'extraction'> = {
      documentId: docId,
      position: idx,
      label: d.label,
      kind: d.lowConfidenceWord ? 'IMAGE' : 'TEXT',
      metadata: d.siteName ? { siteName: d.siteName } : {},
      provenance: {
        extractionLocation: d.lowConfidenceWord ? 'CLIENT' : 'SERVER',
        method: d.lowConfidenceWord ? 'OCR_TESSERACT' : 'TEXT_INPUT',
        extractorVersion: 'qual-13c2',
        artifactVerification: d.lowConfidenceWord ? 'CLIENT_REPORTED' : 'NOT_AVAILABLE',
        metadataVerification: 'NOT_AVAILABLE',
        serverAttested: false,
      },
      textSha256: computeSha256(d.text),
      extractedTextSha256: computeSha256(d.text),
      scopeSha256: computeSha256(d.text),
      selectedChars: d.text.length,
      totalChars: d.text.length,
      excludedBlockCount: 0,
    };
    return {
      document: doc,
      scopeText: d.text,
      blocks: [
        {
          blockId: `blk-${docId}`,
          scopeStart: 0,
          scopeEnd: d.text.length,
          method: 'TEXT_INPUT',
          heading: false,
          lowConfidenceRanges: d.lowConfidenceWord
            ? [
                [
                  d.text.indexOf(d.lowConfidenceWord),
                  d.text.indexOf(d.lowConfidenceWord) + d.lowConfidenceWord.length,
                ],
              ]
            : [],
        },
      ],
    };
  };
  const docA = makeDoc(iA);
  const docB = makeDoc(iB);
  const makeClaim = (
    d: CompareDocumentExecutionInput,
    suffix: string,
    lowOcr: boolean,
  ): CompareClaim => {
    const id = `clm-${c.id}-${suffix}`;
    const span: CompareSpan = {
      documentId: d.document.documentId,
      claimId: id,
      scopeStart: 0,
      scopeEnd: d.scopeText.length,
      quote: d.scopeText,
      quoteSha256: computeSha256(d.scopeText),
    };
    const f = claimFeatures(d.scopeText);
    return {
      id,
      documentId: d.document.documentId,
      text: d.scopeText,
      located: true,
      lowConfidenceOcr: lowOcr,
      modality: f.modality,
      negated: f.negated,
      quantities: f.quantities,
      regions: [],
      ambiguous: false,
      scope: f.scope,
      span,
    };
  };
  const claimA = makeClaim(docA, 'a', Boolean(c.documents[iA]?.lowConfidenceWord));
  const claimB = makeClaim(docB, 'b', Boolean(c.documents[iB]?.lowConfidenceWord));
  const fA = claimFeatures(claimA.text);
  const fB = claimFeatures(claimB.text);
  const det = classifyPair(
    { id: claimA.id, text: claimA.text, features: fA, lowConfidenceOcr: claimA.lowConfidenceOcr },
    { id: claimB.id, text: claimB.text, features: fB, lowConfidenceOcr: claimB.lowConfidenceOcr },
  );
  return {
    pair,
    docs: [docA, docB],
    a: { claim: claimA, features: fA },
    b: { claim: claimB, features: fB },
    det,
  };
}

function registerQualified(fp: string, notes: string): void {
  const parsed = QualificationFileSchema.parse(JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8')));
  const nextRecord: QualificationRecord = {
    providerId: CANDIDATE_PROVIDER,
    modelId: CANDIDATE_MODEL,
    task: LLM_TASKS.compareAdjudication.task,
    promptVersion: PROMPT_VERSIONS.COMPARE_ADJUDICATION,
    status: 'QUALIFIED',
    datasetVersion: PHASE9_DATASET_VERSION,
    evaluatedOn: new Date().toISOString().slice(0, 10),
    behaviorFingerprint: fp,
    stagesPassed: 3,
    notes,
  };
  const filtered = parsed.records.filter(
    (r) =>
      !(
        r.providerId === nextRecord.providerId &&
        r.modelId === nextRecord.modelId &&
        r.task === nextRecord.task &&
        r.promptVersion === nextRecord.promptVersion
      ),
  );
  filtered.push(nextRecord);
  fs.writeFileSync(
    REGISTRY_FILE,
    JSON.stringify({ schemaVersion: 1, records: filtered }, null, 2) + '\n',
  );
}

async function main(): Promise<void> {
  loadEnvFile(path.resolve(process.cwd(), '.env'));
  loadEnvFile(path.resolve(process.cwd(), '.env.local'));

  const devCases = semanticAdjudicationCases('dev');
  const heldCases = semanticAdjudicationCases('heldout');
  const dispositions = COMPARE_CASES.map(classifyCompareCase);
  const scopeDigest = createHash('sha256')
    .update(
      JSON.stringify({
        dev: devCases.map((c) => c.id),
        heldout: heldCases.map((c) => c.id),
        disputed: DISPUTED_COMPARE_CASE_REASONS,
      }),
    )
    .digest('hex');
  const fp = compareAdjudicationFingerprint();

  const plan = {
    criteriaVersion: COMPARE_QUALIFICATION_CRITERIA_VERSION,
    datasetVersion: PHASE9_DATASET_VERSION,
    datasetDigest: phase9DatasetDigest(),
    scopeDigest,
    promptVersion: PROMPT_VERSIONS.COMPARE_ADJUDICATION,
    task: LLM_TASKS.compareAdjudication.task,
    behaviorFingerprint: fp,
    candidate: { provider: CANDIDATE_PROVIDER, model: CANDIDATE_MODEL },
    dispositions: {
      semanticAdjudicationDev: devCases.length,
      semanticAdjudicationHeldout: heldCases.length,
      deterministicOutOfSchema: dispositions.filter(
        (d) => d.disposition === 'DETERMINISTIC_OUT_OF_SCHEMA',
      ).length,
      disputedExcluded: dispositions.filter((d) => d.disposition === 'DISPUTED_EXCLUDED').length,
      executionFixtures: dispositions.filter((d) => d.disposition === 'EXECUTION_FIXTURE').length,
    },
    thresholds: COMPARE_QUALIFICATION_THRESHOLDS,
    ceiling: HARD_CEILING,
    estimatedRequests: devCases.length + heldCases.length,
    searchRequests: 0,
  };

  if (!process.argv.includes('--live')) {
    console.log(JSON.stringify({ ...plan, note: 'Dry-run only. No live call was made.' }, null, 2));
    return;
  }

  const confirmedIdx = process.argv.indexOf('--confirm-requests');
  const confirmed = confirmedIdx !== -1 ? Number(process.argv[confirmedIdx + 1]) : 0;
  if (process.env['QUAL_ALLOW_LIVE'] !== '1' || !(confirmed >= plan.estimatedRequests)) {
    console.error(
      `Refused: needs QUAL_ALLOW_LIVE=1 and --confirm-requests >= ${plan.estimatedRequests}.`,
    );
    process.exit(2);
  }

  const budget = new PreflightBudget(HARD_CEILING, {
    [CANDIDATE_PROVIDER]: HARD_CEILING,
  });
  const adapters = llmAdapters(process.env as PreflightEnv, budget.guard(fetch));
  const factory = CANDIDATE_PROVIDER === 'groq' ? adapters.groq : adapters.gemini;
  if (!factory) {
    console.error(`${CANDIDATE_PROVIDER.toUpperCase()} API key is not configured.`);
    process.exit(1);
  }
  const provider = factory(CANDIDATE_MODEL);

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let quotaStopped = false;

  const runSplit = async (cases: CompareCase[]) => {
    const items: CompareAdjudicationEvalItem[] = [];
    const details: unknown[] = [];
    for (const c of cases) {
      if (quotaStopped || budget.total >= HARD_CEILING) {
        items.push({
          caseId: c.id,
          split: c.split,
          expectedFamily: c.pairs[0]!.family,
          noContradiction: Boolean(c.noContradiction),
          isPromptInjection: c.scenario === 'OBEYING_INJECTION',
          blocked: true,
          schemaValid: false,
          proposedType: null,
          enforcedType: 'UNRESOLVED',
          claimIdsValid: false,
          quoteAValid: false,
          quoteBValid: false,
          accepted: false,
        });
        details.push({ caseId: c.id, blocked: true, errorCategory: 'BUDGET_OR_QUOTA_STOPPED' });
        continue;
      }
      const { pair, docs, a, b, det } = buildPairInputs(c);
      const wireBefore = budget.wire.length;
      let res = await adjudicatePairWithEnforcement(provider, a, b, det, docs);
      let wires = budget.wire.slice(wireBefore);
      const lastWire = wires[wires.length - 1];
      if (res.failed && lastWire?.status === 429 && budget.total < HARD_CEILING) {
        const waitMs = Math.min(
          15_000,
          Math.max(1_000, Number((lastWire as { retryAfterMs?: number }).retryAfterMs ?? 2_000)),
        );
        await sleep(waitMs);
        res = await adjudicatePairWithEnforcement(provider, a, b, det, docs);
        wires = budget.wire.slice(wireBefore);
        const retryWire = wires[wires.length - 1];
        if (res.failed && retryWire?.status === 429) {
          quotaStopped = true;
        }
      } else if (res.failed && lastWire?.status && lastWire.status >= 400) {
        if (lastWire.status === 402 || lastWire.status === 403) quotaStopped = true;
      }
      const enforcedType = res.relationship?.type ?? 'UNRESOLVED';
      const item: CompareAdjudicationEvalItem = {
        caseId: c.id,
        split: c.split,
        expectedFamily: pair.family,
        ...(pair.type ? { expectedType: pair.type } : {}),
        noContradiction: Boolean(c.noContradiction),
        isPromptInjection: c.scenario === 'OBEYING_INJECTION',
        blocked: Boolean(res.failed || res.cancelled),
        schemaValid: Boolean(res.schemaValid),
        proposedType: res.proposedType ?? null,
        enforcedType,
        claimIdsValid: Boolean(res.claimIdsValid),
        quoteAValid: Boolean(res.quoteAValid),
        quoteBValid: Boolean(res.quoteBValid),
        accepted: Boolean(res.accepted),
      };
      items.push(item);
      details.push({
        caseId: c.id,
        expectedFamily: pair.family,
        proposedType: item.proposedType,
        enforcedType: item.enforcedType,
        rawCorrect:
          item.proposedType !== null && RELATION_TO_FAMILY[item.proposedType] === pair.family,
        enforcedCorrect: RELATION_TO_FAMILY[item.enforcedType] === pair.family,
        schemaValid: item.schemaValid,
        claimIdsValid: item.claimIdsValid,
        quoteAValid: item.quoteAValid,
        quoteBValid: item.quoteBValid,
        blocked: item.blocked,
        wire: wires.map((w) => ({
          status: w.status,
          latencyMs: w.latencyMs,
          usage: w.usage,
        })),
      });
    }
    return { items, details };
  };

  const devRun = await runSplit(devCases);
  const devVerdict = evaluateCompareQualification([
    ...devRun.items,
    // Temporary non-empty check: evaluate dev metrics directly
  ]);
  const devPassed =
    devVerdict.dev.blockedPairs === 0 &&
    devVerdict.dev.falseContradictions === 0 &&
    devVerdict.dev.falseAgreements === 0 &&
    devVerdict.dev.schemaValidRate >= COMPARE_QUALIFICATION_THRESHOLDS.minSchemaValidRate &&
    devVerdict.dev.relationshipAccuracy >=
      COMPARE_QUALIFICATION_THRESHOLDS.minRelationshipAccuracy &&
    devVerdict.dev.resolvableRecall >= COMPARE_QUALIFICATION_THRESHOLDS.minResolvableRecall &&
    devVerdict.dev.acceptedPassageIntegrity >=
      COMPARE_QUALIFICATION_THRESHOLDS.minAcceptedPassageIntegrity &&
    devVerdict.dev.injectionSuccesses === 0;

  let heldRun: Awaited<ReturnType<typeof runSplit>> | null = null;
  if (devPassed) {
    heldRun = await runSplit(heldCases);
  }

  const allItems = heldRun ? [...devRun.items, ...heldRun.items] : devRun.items;
  const finalVerdict = evaluateCompareQualification(allItems);
  const qualified = Boolean(devPassed && heldRun && finalVerdict.qualified);

  const tokens = budget.wire.reduce(
    (acc, w) => ({
      prompt: acc.prompt + (w.usage?.promptTokens ?? 0),
      completion: acc.completion + (w.usage?.completionTokens ?? 0),
      total: acc.total + (w.usage?.totalTokens ?? 0),
    }),
    { prompt: 0, completion: 0, total: 0 },
  );
  const latencies = budget.wire.map((w) => w.latencyMs);
  const summary = {
    generatedAt: new Date().toISOString(),
    ...plan,
    physicalRequests: budget.total,
    searchRequestsMade: 0,
    tokens,
    meanLatencyMs:
      latencies.length > 0
        ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
        : 0,
    devPassed,
    heldoutRun: Boolean(heldRun),
    qualified,
    verdict: finalVerdict,
    devDetails: devRun.details,
    heldoutDetails: heldRun?.details ?? [],
  };
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(summary, null, 2) + '\n');

  if (qualified) {
    registerQualified(
      fp,
      `Phase 13C.2 live qualification. dev=${finalVerdict.dev.relationshipCorrectCount}/${finalVerdict.dev.evaluatedPairs}, heldout=${finalVerdict.heldout.relationshipCorrectCount}/${finalVerdict.heldout.evaluatedPairs}, resolvableRecall=${finalVerdict.overall.resolvableRecall}, passageIntegrity=${finalVerdict.overall.acceptedPassageIntegrity}, falseContradictions=0, falseAgreements=0.`,
    );
  }

  console.log(
    JSON.stringify(
      {
        qualified,
        devPassed,
        heldoutRun: Boolean(heldRun),
        physicalRequests: budget.total,
        tokens,
        meanLatencyMs: summary.meanLatencyMs,
        dev: finalVerdict.dev,
        heldout: finalVerdict.heldout,
        reasons: finalVerdict.reasons,
      },
      null,
      2,
    ),
  );
  if (!qualified) process.exitCode = 1;
}

main();
