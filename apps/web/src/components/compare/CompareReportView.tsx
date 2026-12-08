'use client';

import React, { useMemo, useState } from 'react';
import type {
  CompareReport,
  CompareSpan,
  CompareVerification,
  CrossDocRelationType,
  TraceGraph,
} from '@ghostwriter/core';
import { EPISTEMIC_LABEL, LENS_CATEGORY_LABEL } from '../../lib/analysis-format';
import {
  CELL_LABEL,
  DISAGREEMENT_TYPES,
  NARRATIVE_LABEL,
  RELATION_TYPE_LABEL,
  VERIFICATION_LABEL,
  claimVerificationStatus,
  compareLines,
} from '../../lib/compare-format';
import { TraceView } from '../report/TraceView';
import styles from '../report/report.module.css';

type Tab = 'overview' | 'matrix' | 'disagreements' | 'narrative' | 'trace' | 'documents';
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'matrix', label: 'Claim matrix' },
  { id: 'disagreements', label: 'Disagreements' },
  { id: 'narrative', label: 'Narrative differences' },
  { id: 'trace', label: 'Trace' },
  { id: 'documents', label: 'Documents' },
];

export interface ComparisonDocumentText {
  documentId: string;
  label: string;
  kind: string;
  scopeText: string;
  selectedChars: number;
  totalChars: number;
}

export interface VerificationPolicy {
  verificationReservedModelRequests: number;
  dailyAttemptsUsed: number;
  dailyAttemptLimit: number;
}

interface Props {
  report: CompareReport;
  verifications: CompareVerification[];
  trace: TraceGraph | null;
  documents: ComparisonDocumentText[];
  policy?: VerificationPolicy | null;
  onVerify?: (claimIds: string[]) => Promise<string | null>;
  onOpenInvestigation?: (investigationId: string) => void;
  initialTab?: Tab;
}

/** A verified passage, highlighted inside its document's selected text. */
function Passage({ span, documents }: { span: CompareSpan; documents: ComparisonDocumentText[] }) {
  const d = documents.find((x) => x.documentId === span.documentId);
  if (!d) return <blockquote className={styles.quote}>“{span.quote}”</blockquote>;
  const before = d.scopeText.slice(Math.max(0, span.scopeStart - 120), span.scopeStart);
  const after = d.scopeText.slice(span.scopeEnd, span.scopeEnd + 120);
  return (
    <blockquote className={styles.quote}>
      <span className={styles.muted}>…{before}</span>
      <mark>{d.scopeText.slice(span.scopeStart, span.scopeEnd)}</mark>
      <span className={styles.muted}>{after}…</span>
      <footer className={styles.muted}>
        {d.label} · verified verbatim in the submitted text (containment, not proof)
      </footer>
    </blockquote>
  );
}

export function CompareReportView({
  report,
  verifications,
  trace,
  documents,
  policy,
  onVerify,
  onOpenInvestigation,
  initialTab = 'overview',
}: Props) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [filter, setFilter] = useState<'ALL' | CrossDocRelationType>('ALL');
  const [selected, setSelected] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string[] | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const label = (id: string) =>
    report.documents.find((d) => d.documentId === id)?.label ?? 'Document';
  const claimById = useMemo(() => new Map(report.claims.map((c) => [c.id, c])), [report]);
  const disagreements = report.relationships.filter((r) => DISAGREEMENT_TYPES.has(r.type));
  const shown = disagreements.filter((r) => filter === 'ALL' || r.type === filter);
  const active = report.relationships.find((r) => r.id === selected) ?? shown[0] ?? null;
  const c = report.coverage;
  const count = (t: CrossDocRelationType[]) =>
    report.relationships.filter((r) => t.includes(r.type)).length;

  const verify = async (claimIds: string[]) => {
    if (!onVerify || isVerifying) return;
    setIsVerifying(true);
    try {
      const id = await onVerify(claimIds);
      setConfirming(null);
      setMessage(
        id
          ? 'Verification queued as a separate investigation. Its status appears here.'
          : 'The verification could not be queued.',
      );
    } finally {
      setIsVerifying(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(compareLines(report, verifications).join('\n'));
      setMessage('Comparison copied.');
    } catch {
      setMessage('Copy failed.');
    }
  };

  return (
    <div>
      <div role="tablist" aria-label="Comparison views" className={styles.tabs}>
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`compare-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`compare-panel-${t.id}`}
            className={styles.tab}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {message && <p role="status">{message}</p>}
      <div
        role="tabpanel"
        id={`compare-panel-${tab}`}
        aria-labelledby={`compare-tab-${tab}`}
        className={styles.panel}
      >
        {tab === 'overview' && (
          <div>
            <p role="status">{report.summary}</p>
            <p>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void copy()}
              >
                Copy comparison
              </button>
            </p>
            <h3 className="section-title">Compared documents</h3>
            <ul>
              {report.documents.map((d) => (
                <li key={d.documentId}>
                  <strong>{d.label}</strong> · {d.kind.toLowerCase()} ·{' '}
                  {d.selectedChars.toLocaleString()} of {d.totalChars.toLocaleString()} characters
                  selected · provenance{' '}
                  {d.provenance.artifactVerification.toLowerCase().replace(/_/g, ' ')}
                  {d.provenance.serverAttested ? ' (fetched by the server)' : ''} · extraction{' '}
                  {d.extraction.status.toLowerCase()} ({d.extraction.claimsKept} claims
                  {d.extraction.claimsOmitted
                    ? `, ${d.extraction.claimsOmitted} beyond the limit`
                    : ''}
                  )
                </li>
              ))}
            </ul>
            <h3 className="section-title">At a glance</h3>
            <ul>
              <li>
                {report.groups.length} aligned group(s) of agreeing claims (agreement is not
                verification)
              </li>
              <li>{count(['DIRECT_CONTRADICTION', 'NUMERICAL_INCONSISTENCY'])} contradiction(s)</li>
              <li>
                {count(['SCOPE_DIFFERENCE', 'TEMPORAL_DIFFERENCE', 'DEFINITION_DIFFERENCE'])} scope,
                period or definition difference(s)
              </li>
              <li>{report.narrative.length} narrative observation(s)</li>
              <li>{c.unresolvedRelationships} unresolved relationship(s)</li>
              <li>{verifications.length} external verification(s) requested</li>
            </ul>
            <h3 className="section-title">Coverage</h3>
            <ul className={styles.muted}>
              <li>
                {c.documentsProcessed} of {c.documentsSubmitted} documents processed;{' '}
                {c.charactersSelected.toLocaleString()} characters selected,{' '}
                {c.charactersExcluded.toLocaleString()} not selected.
              </li>
              <li>
                {c.claimsExtracted} claims extracted, {c.claimsKept} compared,{' '}
                {c.claimsOmittedByLimit} beyond limits, {c.claimsUnlocated} not located verbatim.
              </li>
              <li>
                {c.candidatePairsScored} claim pairs scored, {c.candidatesGenerated} candidates,{' '}
                {c.candidatesEvaluated} evaluated, {c.candidatesOmittedByLimit} beyond the limit.
              </li>
              <li>
                Semantic adjudication:{' '}
                {c.capabilities.semanticAdjudication === 'QUALIFICATION_BLOCKED'
                  ? `unavailable: the adjudication prompt is not qualified for any model (${c.adjudicationsRequested} pair(s) needed it and remain unresolved).`
                  : `${c.adjudicationsRun} of ${c.adjudicationsRequested} run.`}
              </li>
              <li>
                Hyperlink lineage: not implemented. External verification: only when you request it.
              </li>
              <li>
                {c.complete
                  ? 'Analysis complete within its limits.'
                  : 'Analysis incomplete; see the limitations below.'}
              </li>
              {c.limitations.map((l) => (
                <li key={l}>{l}</li>
              ))}
              {report.notices.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </div>
        )}

        {tab === 'matrix' && (
          <div className={styles.matrixWrap}>
            <table className={styles.matrix}>
              <caption className={styles.muted}>
                Aligned claims across documents. An empty-looking cell means only what it says: not
                identified in the selected content, or not evaluated. It never means the whole
                document lacks the assertion.
              </caption>
              <thead>
                <tr>
                  <th scope="col">Claim</th>
                  {report.documents.map((d) => (
                    <th scope="col" key={d.documentId}>
                      {d.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.matrix.rows.map((row) => (
                  <tr key={row.id}>
                    <th scope="row">{row.label}</th>
                    {row.cells.map((cell) => (
                      <td key={cell.documentId}>
                        <span className={styles.pill}>{CELL_LABEL[cell.status]}</span>
                        {cell.claimIds.map((id) => (
                          <div key={id}>
                            {claimById.get(id)?.span?.quote ?? claimById.get(id)?.text}
                          </div>
                        ))}
                        {cell.relationshipIds.length > 0 && cell.status !== 'ASSERTED' && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              setSelected(cell.relationshipIds[0]!);
                              setTab('disagreements');
                            }}
                          >
                            Inspect
                          </button>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'disagreements' && (
          <div>
            <label htmlFor="compare-filter">Show </label>
            <select
              id="compare-filter"
              value={filter}
              onChange={(e) => setFilter(e.target.value as typeof filter)}
            >
              <option value="ALL">All disagreements and unresolved ({disagreements.length})</option>
              {[...new Set(disagreements.map((r) => r.type))].map((t) => (
                <option key={t} value={t}>
                  {RELATION_TYPE_LABEL[t]}
                </option>
              ))}
            </select>
            {shown.length === 0 && <p className={styles.muted}>None.</p>}
            <ul className={styles.list}>
              {shown.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    className={`${styles.listButton} ${active?.id === r.id ? styles.highlight : ''}`}
                    aria-current={active?.id === r.id ? 'true' : undefined}
                    onClick={() => setSelected(r.id)}
                  >
                    {RELATION_TYPE_LABEL[r.type]}: {claimById.get(r.claimIds[0])?.text}
                  </button>
                </li>
              ))}
            </ul>
            {active && (
              <article className={styles.card} aria-label="Disagreement inspector">
                <p>
                  <span className={styles.pill}>{RELATION_TYPE_LABEL[active.type]}</span>
                  <span className={styles.pill}>{EPISTEMIC_LABEL[active.epistemic]}</span>
                  <span className={styles.pill}>
                    {active.derivation.replace(/_/g, ' ').toLowerCase()}
                  </span>
                </p>
                <p>{active.explanation}</p>
                <div className={styles.sideBySide}>
                  {active.claimIds.map((id, i) => {
                    const claim = claimById.get(id);
                    const span = active.spans.find((s) => s.claimId === id) ?? claim?.span;
                    return (
                      <section key={id} aria-label={label(active.documentIds[i]!)}>
                        <h4>{label(active.documentIds[i]!)}</h4>
                        <p className={styles.muted}>Extracted claim: {claim?.text}</p>
                        {span ? (
                          <Passage span={span} documents={documents} />
                        ) : (
                          <p className={styles.muted}>Wording not located.</p>
                        )}
                        <p className={styles.muted}>
                          {claim?.modality.toLowerCase()}
                          {claim?.attribution ? ` · attributed to ${claim.attribution}` : ''} ·{' '}
                          {VERIFICATION_LABEL[claimVerificationStatus(id, verifications)]}
                        </p>
                      </section>
                    );
                  })}
                </div>
                <details>
                  <summary>Scope comparison</summary>
                  <ul>
                    {Object.entries(active.scopeComparison).map(([dim, v]) => {
                      const [a, b] = active.claimIds.map(
                        (id) =>
                          claimById.get(id)?.scope[dim as keyof typeof active.scopeComparison],
                      );
                      return (
                        <li key={dim}>
                          {dim.replace(/_/g, ' ').toLowerCase()}: {v.toLowerCase()} (
                          {a ?? 'not stated'} / {b ?? 'not stated'})
                        </li>
                      );
                    })}
                  </ul>
                </details>
                {active.numerical && (
                  <div className={styles.card} aria-label="Numerical comparison">
                    <p>
                      <strong>
                        Computation ({active.numerical.method.replace(/_/g, ' ').toLowerCase()}):
                      </strong>{' '}
                      {active.numerical.status.replace(/_/g, ' ').toLowerCase()}
                    </p>
                    <p>
                      Operands:{' '}
                      {active.numerical.operands
                        .map((o) => `${o.text} = ${o.value} ${o.unit}`)
                        .join('; ')}
                    </p>
                    <p>Formula: {active.numerical.formula}</p>
                    <p>Result: {active.numerical.result}</p>
                    <p className={styles.muted}>
                      Assumptions:{' '}
                      {active.numerical.assumptions.join(' ').replace(/\.$/, '') || 'none'}.{' '}
                      {active.numerical.reason}
                    </p>
                  </div>
                )}
                {active.uncertainty.length > 0 && (
                  <details>
                    <summary>Uncertainty ({active.uncertainty.length})</summary>
                    <ul>
                      {active.uncertainty.map((u) => (
                        <li key={u.code}>{u.message}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {onVerify && (
                  <div>
                    {confirming && confirming.join() === active.claimIds.join() ? (
                      <p role="alert">
                        This starts a separate investigation of both claims’ original wording. It
                        reserves up to {policy?.verificationReservedModelRequests ?? 'the usual'}{' '}
                        model requests and makes web searches, counts as one daily attempt (
                        {policy
                          ? `${policy.dailyAttemptsUsed} of ${policy.dailyAttemptLimit} used`
                          : 'see your allowance'}
                        ), and sends the wording to the same AI and search providers as an
                        investigation.{' '}
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={isVerifying}
                          onClick={() => void verify(active.claimIds)}
                        >
                          {isVerifying ? 'Queuing…' : 'Start verification'}
                        </button>{' '}
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => setConfirming(null)}
                        >
                          Cancel
                        </button>
                      </p>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setConfirming([...active.claimIds])}
                      >
                        Verify externally…
                      </button>
                    )}
                  </div>
                )}
                {verifications
                  .filter((v) => v.claimIds.some((id) => active.claimIds.includes(id)))
                  .map((v) => (
                    <p key={v.investigationId}>
                      {VERIFICATION_LABEL[v.status]}
                      {onOpenInvestigation &&
                        v.status !== 'VERIFICATION_QUEUED' &&
                        v.status !== 'VERIFICATION_IN_PROGRESS' && (
                          <>
                            {' '}
                            <button
                              type="button"
                              className="btn"
                              onClick={() => onOpenInvestigation(v.investigationId)}
                            >
                              Open the investigation (and Challenge it)
                            </button>
                          </>
                        )}
                    </p>
                  ))}
              </article>
            )}
          </div>
        )}

        {tab === 'narrative' && (
          <div>
            <p className={styles.muted}>
              Differences in presentation, each linked to its passages. No intent, bias or deception
              is inferred. “Present in one selection” is not an omission finding; a misleading
              omission needs eligible external evidence (Lens, through an investigation).
            </p>
            {report.narrative.length === 0 && (
              <p className={styles.muted}>No narrative observations.</p>
            )}
            {report.narrative.map((n) => (
              <article key={n.id} className={styles.card} aria-label={NARRATIVE_LABEL[n.kind]}>
                <p>
                  <span className={styles.pill}>{NARRATIVE_LABEL[n.kind]}</span>
                  <span className={styles.pill}>{EPISTEMIC_LABEL[n.epistemic]}</span>
                </p>
                <p>{n.explanation}</p>
                <div className={styles.sideBySide}>
                  {n.spans.map((s) => (
                    <Passage key={`${s.claimId}-${s.scopeStart}`} span={s} documents={documents} />
                  ))}
                </div>
                {n.uncertainty.map((u) => (
                  <p key={u.code} className={styles.muted}>
                    {u.message}
                  </p>
                ))}
              </article>
            ))}
            <h3 className="section-title">Lens questions per document</h3>
            {report.lens.map((l) => (
              <details key={l.documentId}>
                <summary>
                  {label(l.documentId)}: {l.lens.findings.length} item(s)
                </summary>
                <ul>
                  {l.lens.findings.map((f) => (
                    <li key={f.id}>
                      <span className={styles.pill}>{LENS_CATEGORY_LABEL[f.category]}</span>{' '}
                      {f.status === 'ESTABLISHED' ? 'Finding' : 'Question (not a finding)'}:{' '}
                      {f.explanation}
                    </li>
                  ))}
                </ul>
                <p className={styles.muted}>
                  Not analyzed by Lens in this version:{' '}
                  {(l.lens.capabilities?.notAnalyzed ?? [])
                    .map((x) => LENS_CATEGORY_LABEL[x])
                    .join('; ')}
                  .
                </p>
              </details>
            ))}
            <h3 className="section-title">Provenance between documents</h3>
            {report.lineage.pairs.length === 0 && (
              <p className={styles.muted}>
                No shared-origin signals. This does not establish independence.
              </p>
            )}
            <ul>
              {report.lineage.pairs.map((p) => (
                <li key={p.documentIds.join('-')}>
                  {label(p.documentIds[0])} / {label(p.documentIds[1])}: possible shared origin
                  (signal only):{' '}
                  {p.signals
                    .map(
                      (s) =>
                        `${s.kind.replace(/_/g, ' ').toLowerCase()} (${EPISTEMIC_LABEL[s.epistemic]})`,
                    )
                    .join(', ')}
                </li>
              ))}
            </ul>
            <ul className={styles.muted}>
              {report.lineage.publicationDates.map((d) => (
                <li key={d.documentId}>
                  {label(d.documentId)}: published {d.publishedAt} (as stated)
                </li>
              ))}
              {report.lineage.limitations.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </div>
        )}

        {tab === 'trace' &&
          (trace ? (
            <TraceView graph={trace} submittedText="" />
          ) : (
            <p className={styles.muted}>Trace is not available.</p>
          ))}

        {tab === 'documents' && (
          <div className={styles.sideBySide}>
            {documents.map((d) => (
              <section key={d.documentId} aria-label={d.label}>
                <h4>{d.label}</h4>
                <p className={styles.muted}>
                  {d.kind.toLowerCase()} · {d.selectedChars.toLocaleString()} of{' '}
                  {d.totalChars.toLocaleString()} characters selected (only the selection was
                  compared)
                </p>
                <p style={{ whiteSpace: 'pre-wrap' }}>{d.scopeText}</p>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default CompareReportView;
