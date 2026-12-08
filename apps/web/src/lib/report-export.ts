import type { ChallengeResult, LensAnalysis } from '@ghostwriter/core';
import type { InvestigationResponse } from './api-types';

/**
 * Phase 11 / 11.5: owner-only Markdown and print-friendly HTML exports.
 *
 * Exports carry findings, reasoning, numerical computations & assumptions, framing/Lens findings,
 * optional Challenge results (marked separate from the original investigation), verified citations
 * (quotation, source title and URL), sources, coverage, limitations and timestamps. They never
 * carry source snapshots, snapshot hashes, access or share tokens, request ids, internal record ids,
 * model or provider provenance, or credentials. HTML is built from escaped text only; nothing in a
 * report is interpreted as markup.
 */

export interface ExportMeta {
  title: string;
  module: 'Investigation' | 'Comparison' | 'Editorial review';
  createdAt: string;
  exportedAt: string;
}

const STATUS: Record<string, string> = {
  FACTUALLY_ACCURATE: 'Factually accurate',
  FACTUALLY_INACCURATE: 'Factually inaccurate',
  PARTIALLY_ACCURATE: 'Conflicting or partial evidence',
  UNVERIFIABLE: 'Unverifiable with the evaluated evidence',
};

/** One line of Markdown text: no raw HTML, no line breaks. */
const md = (t: string) =>
  t.replace(/[\r\n]+/g, ' ').replace(/[<>]/g, (c) => (c === '<' ? '‹' : '›'));

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return url;
  }
}

function header(meta: ExportMeta): string[] {
  return [
    `# ${md(meta.title)}`,
    '',
    `- Module: ${meta.module}`,
    `- Created: ${meta.createdAt}`,
    `- Exported: ${meta.exportedAt}`,
    '- Exported from a private Deypth workspace. Containment of a quotation in a source shows the words are there, not that the source is right.',
    '',
  ];
}

export function investigationMarkdown(
  r: InvestigationResponse,
  lens: LensAnalysis | null,
  meta: ExportMeta,
  challenges: ChallengeResult[] = [],
): string {
  const out = header(meta);
  const cov = r.evidenceCoverage;
  const evaluationComplete =
    cov?.isComplete === false ? 'no (incomplete)' : cov?.isComplete ? 'yes' : 'not recorded';
  out.push(
    `- Report generated: ${r.generatedAt}`,
    `- Outcome: ${r.status}`,
    `- Evidence evaluation complete: ${evaluationComplete}`,
    '',
  );
  out.push('## Statement investigated', '', `> ${md(r.submittedText)}`, '');
  out.push('## Summary', '', md(r.summary), '');
  out.push('## Claims', '');
  const sourceById = new Map(r.sources.map((s) => [s.id, s]));
  const verdictEstablishingIds = new Set(
    r.citations
      .filter((c) => c.verdictRole === 'ESTABLISHED_VERDICT' || c.verdictRole === 'CONFLICTING')
      .map((c) => c.sourceId),
  );
  for (const c of r.claims) {
    out.push(
      `### ${md(c.claimText)}`,
      '',
      `- Assessment: ${STATUS[c.factualStatus] ?? c.factualStatus}`,
    );
    if (c.contextNotes && c.contextNotes.trim().length > 0) {
      out.push(`- Assessment note: ${md(c.contextNotes)}`);
    }
    for (const u of c.uncertaintyReasons ?? []) out.push(`- Uncertainty: ${md(u.message)}`);
    const cites = r.citations.filter((x) => x.claimId === c.id);
    if (cites.length === 0) out.push('- Verified citations: none');
    const seenQuotes = new Set<string>();
    const seenHosts = new Set<string>();
    let duplicateNotice = false;
    for (const x of cites) {
      const qNorm = x.quotation.trim().toLowerCase();
      const hNorm = hostOf(x.sourceUrl);
      if (seenQuotes.has(qNorm) || seenHosts.has(hNorm)) duplicateNotice = true;
      seenQuotes.add(qNorm);
      seenHosts.add(hNorm);
      out.push(
        `- ${x.stance === 'CONTRADICTS' ? 'Contradicting' : 'Supporting'} citation (${x.verdictRole?.toLowerCase().replace(/_/g, ' ') ?? 'role not recorded'}): “${md(x.quotation)}” — ${md(x.sourceTitle)}, ${x.sourceUrl}`,
      );
    }
    if (duplicateNotice) {
      out.push(
        '- Corroboration note: Multiple citations for this claim share an identical quotation or host; duplicate entries are not counted as independent corroboration.',
      );
    }
    out.push('');
  }

  if (r.statementFraming || lens) {
    out.push('## Statement framing and Lens analysis', '');
    if (r.statementFraming) {
      const sf = r.statementFraming;
      out.push(
        `- Statement framing: ${sf.framingClassification} (evidence: ${sf.evidenceOutcome}; verified: ${sf.isVerified ? 'yes' : 'no'})`,
      );
      if (sf.explanation) out.push(`- Framing explanation: ${md(sf.explanation)}`);
      if (sf.missingContext && sf.isVerified) {
        out.push(`- Substantiated missing context: ${md(sf.missingContext)}`);
      }
      if (sf.materialImplication && sf.isVerified) {
        out.push(`- Material implication: ${md(sf.materialImplication)}`);
      }
      if (sf.contextualCoverageStatus) {
        out.push(`- Contextual coverage: ${sf.contextualCoverageStatus}`);
      }
      if (!sf.isVerified) {
        out.push(
          '- Framing verification note: Statement framing is not verified by eligible contextual evidence.',
        );
      }
    }
    if (lens) {
      out.push(`- Lens status: ${lens.status}`, `- Lens observation: ${md(lens.notice)}`);
      for (const f of lens.findings) {
        out.push(
          `- [${f.category}; ${f.status.toLowerCase().replace(/_/g, ' ')}]: ${md(f.explanation)}`,
        );
        if (f.missingContext) out.push(`  - Missing context: ${md(f.missingContext)}`);
        if (f.clarification) out.push(`  - Clarification note: ${md(f.clarification)}`);
        for (const ev of f.evidence.slice(0, 3)) {
          const es = sourceById.get(ev.sourceId);
          out.push(
            `  - Evidence: “${md(ev.quotation)}”${es ? ` — ${md(es.title)}, ${es.url}` : ''}`,
          );
        }
      }
      if (lens.computations.length > 0) {
        out.push('- Numerical calculations and assumptions:');
        for (const k of lens.computations) {
          const inputsLabel = k.inputs
            .map((i) => `"${md(i.text)}" (${i.provenance.toLowerCase().replace(/_/g, ' ')})`)
            .join(', ');
          out.push(
            `  - ${k.method}: ${md(k.explanation)}${k.displayResult ? ` [result: ${md(k.displayResult)}]` : ''} Inputs: ${inputsLabel}. Rounding: ${md(k.rounding)}. Assumptions: ${md(k.assumptions.join(' ')) || 'none recorded'}.`,
          );
        }
      }
      if (lens.capabilities) {
        if (lens.capabilities.questionOnly.length > 0) {
          out.push(
            `- Question-only categories (prompts, never findings): ${lens.capabilities.questionOnly.join(', ')}.`,
          );
        }
        if (lens.capabilities.notAnalyzed.length > 0) {
          out.push(
            `- Unsupported categories (not analyzed): ${lens.capabilities.notAnalyzed.join(', ')}.`,
          );
        }
      }
    }
    out.push('');
  }

  if (challenges.length > 0) {
    out.push(
      '## Challenges (separate from original investigation)',
      '',
      'Challenge runs test an individual claim against additional queries and retrieved sources. A Challenge never mutates the original investigation verdict above.',
      '',
    );
    for (const ch of challenges) {
      out.push(
        `### Challenge: ${md(ch.target.claimText)}`,
        '',
        `- Mode: ${ch.request.mode}`,
        `- Outcome: ${ch.outcome} (combined policy outcome: ${ch.combinedPolicyOutcome})`,
        `- Summary: ${md(ch.summary)}`,
      );
      if (ch.proposedAssessment) {
        out.push(
          `- Proposed assessment (advisory only, original verdict unchanged): ${ch.proposedAssessment.factualStatus} — ${md(ch.proposedAssessment.basis)}`,
        );
      }
      for (const alt of ch.alternativeExplanations) {
        out.push(
          `- Model-proposed hypothesis [${alt.status.toLowerCase().replace(/_/g, ' ')}]: ${md(alt.text)} (${md(alt.note)})`,
        );
      }
      const chSources = new Map(ch.sources.map((s) => [s.sourceId, s]));
      for (const p of ch.passages.slice(0, 6)) {
        const cs = chSources.get(p.sourceId);
        out.push(
          `- Challenge passage (${p.stance.toLowerCase()}): “${md(p.quotation)}”${cs ? ` — ${md(cs.title)}, ${cs.url}` : ''}`,
        );
      }
      if (ch.dependenceSignals.length > 0) {
        out.push(
          `- Shared-origin note: ${ch.dependenceSignals.length} shared-origin / overlap signal(s) detected; dependent sources are not counted as independent corroboration.`,
        );
      }
      out.push('');
    }
  }

  out.push('## Sources', '');
  for (const s of r.sources) {
    const roleFlag = verdictEstablishingIds.has(s.id) ? '; verdict-bearing' : '';
    const evalFlag = s.evaluationStatus
      ? `; evaluation: ${s.evaluationStatus.toLowerCase().replace(/_/g, ' ')}`
      : '';
    out.push(
      `- ${md(s.title)} — ${s.url} (tier: ${s.trustTier}${evalFlag}${roleFlag}; retrieved ${s.retrievedAt})`,
    );
  }
  if (r.sources.length === 0) out.push('- None');
  out.push('', '## Coverage and limitations', '');
  if (cov) {
    out.push(
      `- Sources discovered: ${cov.totalDiscoveredSources}; retained in report: ${r.sources.length}; evaluated: ${cov.evaluatedSources}; verdict-establishing or conflicting: ${verdictEstablishingIds.size}; comparisons skipped: ${cov.skippedComparisons}`,
      `- Evaluation complete: ${evaluationComplete}`,
    );
  } else {
    out.push(
      `- Sources retained in report: ${r.sources.length}; verdict-establishing or conflicting: ${verdictEstablishingIds.size}`,
    );
  }
  for (const n of r.technicalNotices ?? []) out.push(`- Technical notice: ${md(n.message)}`);
  if (r.uncertaintyNotes) out.push(`- ${md(r.uncertaintyNotes)}`);
  if (r.inputDocument) out.push(`- ${md(r.inputDocument.scopeNotice)}`);
  out.push('- Only the claims listed above were assessed, against the sources listed above.');
  return out.join('\n');
}

/** Wraps already-built plain lines (Compare and Review summaries) in the export header. */
export function linesMarkdown(lines: string[], meta: ExportMeta): string {
  return [...header(meta), '```text', ...lines.map((l) => l.replace(/```/g, "'''")), '```'].join(
    '\n',
  );
}

const esc = (t: string) =>
  t.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

/** Print-friendly standalone HTML from the export Markdown (headings, lists, quotes, text). */
export function printHtml(markdown: string, title: string): string {
  const body: string[] = [];
  let list = false;
  let pre = false;
  const closeList = () => {
    if (list) {
      body.push('</ul>');
      list = false;
    }
  };
  for (const line of markdown.split('\n')) {
    if (line.startsWith('```')) {
      closeList();
      body.push(pre ? '</pre>' : '<pre>');
      pre = !pre;
      continue;
    }
    if (pre) {
      body.push(esc(line));
      continue;
    }
    const isItem = line.startsWith('- ');
    if (!isItem) closeList();
    if (isItem) {
      if (!list) {
        body.push('<ul>');
        list = true;
      }
      body.push(`<li>${esc(line.slice(2))}</li>`);
    } else if (line.startsWith('### ')) body.push(`<h3>${esc(line.slice(4))}</h3>`);
    else if (line.startsWith('## ')) body.push(`<h2>${esc(line.slice(3))}</h2>`);
    else if (line.startsWith('# ')) body.push(`<h1>${esc(line.slice(2))}</h1>`);
    else if (line.startsWith('> ')) body.push(`<blockquote>${esc(line.slice(2))}</blockquote>`);
    else if (line.trim()) body.push(`<p>${esc(line)}</p>`);
  }
  if (list) body.push('</ul>');
  if (pre) body.push('</pre>');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta name="robots" content="noindex">
<style>body{font:15px/1.5 Georgia,serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#111}
h1,h2,h3{font-family:system-ui,sans-serif}blockquote{border-left:3px solid #999;margin:0;padding-left:1rem}
pre{white-space:pre-wrap;font-size:13px}li{margin:.25rem 0;overflow-wrap:anywhere}
@media print{body{margin:0;max-width:none}a{color:inherit}}</style></head><body>
${body.join('\n')}
</body></html>`;
}
