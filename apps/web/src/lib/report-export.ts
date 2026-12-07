import type { LensAnalysis } from '@ghostwriter/core';
import type { InvestigationResponse } from './api-types';

/**
 * Phase 11: owner-only Markdown and print-friendly HTML exports.
 *
 * Exports carry findings, verified citations (quotation, source title and URL), sources,
 * coverage, limitations and timestamps. They never carry source snapshots, snapshot hashes,
 * access or share tokens, request ids, internal record ids, model or provider provenance, or
 * credentials. HTML is built from escaped text only; nothing in a report is interpreted as markup.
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
): string {
  const out = header(meta);
  out.push(`- Report generated: ${r.generatedAt}`, `- Outcome: ${r.status}`, '');
  out.push('## Statement investigated', '', `> ${md(r.submittedText)}`, '');
  out.push('## Summary', '', md(r.summary), '');
  out.push('## Claims', '');
  for (const c of r.claims) {
    out.push(
      `### ${md(c.claimText)}`,
      '',
      `- Assessment: ${STATUS[c.factualStatus] ?? c.factualStatus}`,
    );
    for (const u of c.uncertaintyReasons ?? []) out.push(`- Uncertainty: ${md(u.message)}`);
    const cites = r.citations.filter((x) => x.claimId === c.id);
    if (cites.length === 0) out.push('- Verified citations: none');
    for (const x of cites) {
      out.push(
        `- ${x.stance === 'CONTRADICTS' ? 'Contradicting' : 'Supporting'} citation (${x.verdictRole?.toLowerCase().replace(/_/g, ' ') ?? 'role not recorded'}): “${md(x.quotation)}” — ${md(x.sourceTitle)}, ${x.sourceUrl}`,
      );
    }
    out.push('');
  }
  if (lens && lens.findings.length > 0) {
    out.push('## Lens findings', '');
    for (const f of lens.findings) {
      out.push(
        `- ${f.category} (${f.status.toLowerCase().replace(/_/g, ' ')}): ${md(f.explanation)}`,
      );
    }
    out.push('', md(lens.notice), '');
  }
  out.push('## Sources', '');
  for (const s of r.sources) out.push(`- ${md(s.title)} — ${s.url} (retrieved ${s.retrievedAt})`);
  if (r.sources.length === 0) out.push('- None');
  const cov = r.evidenceCoverage;
  out.push('', '## Coverage and limitations', '');
  if (cov) {
    out.push(
      `- Sources discovered: ${cov.totalDiscoveredSources}; evaluated: ${cov.evaluatedSources}; comparisons skipped: ${cov.skippedComparisons}`,
      `- Evaluation complete: ${cov.isComplete === false ? 'no' : cov.isComplete ? 'yes' : 'not recorded'}`,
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
