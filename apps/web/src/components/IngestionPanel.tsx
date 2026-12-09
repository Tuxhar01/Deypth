'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyCorrections,
  BLOCK_SEPARATOR,
  confirmDocument,
  INGESTION_LIMITS,
  type NormalizedDocument,
  type TextBlock,
} from '@ghostwriter/ingestion';
import type { ExtractionProgress } from '../lib/browser-extraction';

type Tab = 'TEXT' | 'URL' | 'PDF' | 'IMAGE';

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'TEXT', label: 'Text' },
  { id: 'URL', label: 'Web page' },
  { id: 'PDF', label: 'PDF' },
  { id: 'IMAGE', label: 'Screenshot or image' },
];

function TabIcon({ id }: { id: Tab }) {
  if (id === 'TEXT') {
    return (
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <path d="M4 6h16M4 12h16M4 18h10" />
      </svg>
    );
  }
  if (id === 'URL') {
    return (
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
      </svg>
    );
  }
  if (id === 'PDF') {
    return (
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <path d="M14 2v6h6M8 13h8M8 17h5" />
      </svg>
    );
  }
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <path d="m21 15-5-5L5 21" />
    </svg>
  );
}

const DEFAULT_MAX_SCOPE = INGESTION_LIMITS.investigationMaxChars;

const COMPOSER_EXAMPLES: Array<{ label: string; text: string }> = [
  {
    label: 'Factual check',
    text: 'The James Webb Space Telescope launched on December 25, 2021, aboard an Ariane 5 rocket from Kourou, French Guiana.',
  },
  {
    label: 'Missing context',
    text: 'The Titanic carried 20 lifeboats on its 1912 maiden voyage, exceeding the British Board of Trade safety regulations of the era.',
  },
  {
    label: 'Numerical reasoning',
    text: "India's population decreased from approximately 1.21 billion in 2011 to 1.4 billion in 2023.",
  },
];

function detectSingleHttpsUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (!/^https:\/\/[^\s]+$/i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export interface IngestionSubmitResult {
  ok: boolean;
  message?: string;
}

interface Props {
  /** Sends a workspace submission body; returns whether it was queued (or accepted). */
  submit: (body: unknown, idempotencyKey: string) => Promise<IngestionSubmitResult>;
  /** Element id prefix, so several panels can share a page (Compare slots). */
  idPrefix?: string;
  heading?: string;
  hideHeading?: boolean;
  submitLabel?: string;
  /** Render the centered welcoming hero composer for the main Investigate view. */
  heroMode?: boolean;
  /** Selected-character limit; the investigation limit by default (Editorial Review: 20,000). */
  maxScope?: number;
  /** Optional daily allowance status shown near submission controls. */
  allowance?: { used: number; limit: number };
}

function scopeChars(doc: NormalizedDocument, selected: Set<string>): number {
  const chosen = doc.blocks.filter((b) => selected.has(b.id));
  if (chosen.length === 0) return 0;
  return (
    chosen.reduce((s, b) => s + b.text.length, 0) + BLOCK_SEPARATOR.length * (chosen.length - 1)
  );
}

/** Block text with uncorrected low-confidence OCR words highlighted. */
function BlockText({ block }: { block: TextBlock }) {
  const words = block.corrected ? [] : (block.ocr?.lowConfidenceWords ?? []);
  if (words.length === 0) return <span>{block.text}</span>;
  const parts: React.ReactNode[] = [];
  let at = 0;
  [...words]
    .sort((a, b) => a.start - b.start)
    .forEach((w, i) => {
      if (w.start < at) return;
      if (w.start > at) parts.push(block.text.slice(at, w.start));
      parts.push(
        <mark key={i} title={`Recognition confidence ${(w.confidence * 100).toFixed(0)}%`}>
          {block.text.slice(w.start, w.end)}
        </mark>,
      );
      at = w.end;
    });
  if (at < block.text.length) parts.push(block.text.slice(at));
  return <span>{parts}</span>;
}

export function IngestionPanel({
  submit,
  idPrefix = 'ingest',
  heading = 'New investigation',
  hideHeading = false,
  submitLabel = 'Investigate',
  heroMode = idPrefix === 'ingest',
  maxScope = DEFAULT_MAX_SCOPE,
  allowance,
}: Props) {
  const remainingAllowance = allowance ? Math.max(0, allowance.limit - allowance.used) : null;
  const allowanceExhausted = allowance ? allowance.used >= allowance.limit : false;
  const MAX_SCOPE = maxScope;
  // The default prefix keeps the original element ids.
  const legacy = idPrefix === 'ingest';
  const ids = {
    prefix: idPrefix,
    heading: `${idPrefix}-heading`,
    url: `${idPrefix}-url`,
    file: `${idPrefix}-file`,
    previewHeading: `${idPrefix}-preview-heading`,
    pages: `${idPrefix}-pages`,
    confirm: `${idPrefix}-confirm`,
    text: legacy ? 'workspace-text' : `${idPrefix}-text`,
    block: legacy ? 'blk-' : `${idPrefix}-blk-`,
    edit: legacy ? 'edit-' : `${idPrefix}-edit-`,
  };
  const [tab, setTab] = useState<Tab>('TEXT');
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [pageRange, setPageRange] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<ExtractionProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [doc, setDoc] = useState<NormalizedDocument | null>(null);
  const [attestation, setAttestation] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const draftKey = useRef<string | null>(null);
  const submittingRef = useRef(false);

  useEffect(() => () => abortRef.current?.abort(), []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setProgress(null);
    setError(null);
    setDoc(null);
    setAttestation(null);
    setSelected(new Set());
    setEditing(null);
    setConfirmed(false);
    setNotice(null);
    draftKey.current = null;
  }, []);

  const loadDocument = (next: NormalizedDocument, att: string | null = null) => {
    setDoc(next);
    setAttestation(att);
    setConfirmed(false);
    setEditing(null);
    draftKey.current = null;
    const all = new Set(next.blocks.map((b) => b.id));
    if (scopeChars(next, all) <= MAX_SCOPE) {
      setSelected(all);
      setNotice(null);
    } else {
      // Never cut silently: nothing is preselected when the whole document does not fit.
      setSelected(new Set());
      setNotice(
        `The extracted text is ${next.text.length.toLocaleString()} characters. This step accepts at most ${MAX_SCOPE.toLocaleString()}. Select the passages to investigate.`,
      );
    }
  };

  const runExtraction = async (kind: 'PDF' | 'IMAGE', f: File, pages?: number[]): Promise<void> => {
    reset();
    setTab(kind);
    setFile(f);
    const controller = new AbortController();
    abortRef.current = controller;
    setProgress({ label: 'Starting…' });
    try {
      const mod = await import('../lib/browser-extraction');
      const actual = await mod.sniffFileKind(f);
      if (actual !== kind) {
        throw new Error(
          kind === 'PDF'
            ? 'This file is not a PDF.'
            : 'Only PNG, JPEG and WebP images are supported.',
        );
      }
      const result =
        kind === 'PDF'
          ? await mod.extractPdfInBrowser(f, {
              ...(pages ? { pages } : {}),
              signal: controller.signal,
              onProgress: setProgress,
            })
          : await mod.extractImageInBrowser(f, {
              signal: controller.signal,
              onProgress: setProgress,
            });
      if (controller.signal.aborted) return;
      if (result.blocks.length === 0) {
        setError(
          'No text could be extracted. The pages may be images beyond the OCR limit, or blank. You can type or paste the text in the Text tab.',
        );
        return;
      }
      loadDocument(result);
    } catch (err) {
      if (controller.signal.aborted) {
        setError('Extraction cancelled.');
      } else {
        setError(
          `${err instanceof Error ? err.message : 'Extraction failed.'} You can type or paste the text in the Text tab instead.`,
        );
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setProgress(null);
    }
  };

  const onFiles = async (files: FileList | File[] | null) => {
    const f = files && files.length > 0 ? files[0] : null;
    if (!f) return;
    const { sniffFileKind } = await import('../lib/browser-extraction');
    const kind = await sniffFileKind(f);
    if (!kind) {
      reset();
      setError('Unsupported file. Use a PDF, or a PNG, JPEG or WebP image.');
      return;
    }
    await runExtraction(kind, f);
  };

  const previewUrl = async () => {
    reset();
    const controller = new AbortController();
    abortRef.current = controller;
    setProgress({ label: 'Fetching and extracting the page…' });
    try {
      const res = await fetch('/api/workspace/ingest/url', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url.trim() }),
        signal: controller.signal,
      });
      const body = (await res.json().catch(() => null)) as {
        document?: NormalizedDocument;
        attestation?: string;
        message?: string;
      } | null;
      if (res.status === 200 && body?.document && body.attestation) {
        loadDocument(body.document, body.attestation);
      } else {
        setError(
          `${body?.message ?? 'The page could not be loaded.'} You can paste the article text in the Text tab.`,
        );
      }
    } catch {
      setError(controller.signal.aborted ? 'Cancelled.' : 'The page could not be loaded.');
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setProgress(null);
    }
  };

  const saveEdit = async () => {
    if (!doc || !editing) return;
    try {
      const next = await applyCorrections(doc, { [editing.id]: editing.value });
      setDoc(next);
      setEditing(null);
      setConfirmed(false);
      draftKey.current = null;
      if (scopeChars(next, selected) > MAX_SCOPE) {
        setNotice(`The selection is now over ${MAX_SCOPE.toLocaleString()} characters.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The correction could not be applied.');
    }
  };

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    draftKey.current = null;
  };

  const submitText = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || submittingRef.current) return;
    submittingRef.current = true;
    setIsSubmitting(true);
    setError(null);
    draftKey.current ??= crypto.randomUUID();
    try {
      const res = await submit({ text }, draftKey.current);
      if (res.ok) {
        setText('');
        draftKey.current = null;
      } else {
        setError(res.message ?? 'The investigation could not be queued.');
      }
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const submitDocument = async () => {
    if (!doc || !confirmed || submittingRef.current) return;
    const blockIds = doc.blocks.filter((b) => selected.has(b.id)).map((b) => b.id);
    if (blockIds.length === 0) return;
    submittingRef.current = true;
    setIsSubmitting(true);
    setError(null);
    draftKey.current ??= crypto.randomUUID();
    const confirmedDoc = confirmDocument(doc);
    try {
      const res = await submit(
        {
          ingestion: {
            kind: doc.kind,
            document: confirmedDoc,
            ...(doc.kind === 'URL' && attestation ? { attestation } : {}),
            selection: { blockIds },
          },
        },
        draftKey.current,
      );
      if (res.ok) {
        reset();
        setFile(null);
      } else {
        setError(res.message ?? 'The investigation could not be queued.');
      }
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const onPaste = (e: React.ClipboardEvent) => {
    const image = Array.from(e.clipboardData.files).find((f) => f.type.startsWith('image/'));
    if (image) {
      e.preventDefault();
      void runExtraction('IMAGE', image);
    }
  };

  const chars = doc ? scopeChars(doc, selected) : 0;
  const overLimit = chars > MAX_SCOPE;
  const usesOcr = doc?.blocks.some((b) => b.method === 'OCR_TESSERACT') ?? false;
  const lowConfidenceBlocks = doc
    ? doc.blocks.filter((b) => !b.corrected && (b.ocr?.lowConfidenceWords.length ?? 0) > 0).length
    : 0;

  const detectedUrl = tab === 'TEXT' ? detectSingleHttpsUrl(text) : null;

  return (
    <section
      aria-labelledby={ids.heading}
      className={heroMode ? 'composer-hero-box' : 'composer-shell'}
      onPaste={onPaste}
    >
      {heroMode ? (
        <header>
          <h1 id={ids.heading} className="composer-hero-title">
            Look beyond the claim.
          </h1>
          <p className="composer-hero-subtitle">Check the facts. Discover what&apos;s missing.</p>
        </header>
      ) : hideHeading ? (
        <span id={ids.heading} className="sr-only">
          {heading}
        </span>
      ) : (
        <h2 id={ids.heading}>{heading}</h2>
      )}
      <div className={heroMode ? 'composer-surface' : undefined}>
        <div role="tablist" aria-label="Input type">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`${ids.prefix}-tab-${t.id}`}
              aria-selected={tab === t.id}
              aria-controls={`${ids.prefix}-panel-${t.id}`}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
              onClick={() => {
                if (tab !== t.id) reset();
                setTab(t.id);
              }}
            >
              <TabIcon id={t.id} />
              {t.label}
            </button>
          ))}
        </div>

        <div
          role="tabpanel"
          id={`${ids.prefix}-panel-${tab}`}
          aria-labelledby={`${ids.prefix}-tab-${tab}`}
        >
          {tab === 'TEXT' && (
            <form onSubmit={(e) => void submitText(e)}>
              <label htmlFor={ids.text}>Statement, claim, or article excerpt</label>
              <textarea
                id={ids.text}
                value={text}
                maxLength={MAX_SCOPE}
                rows={heroMode ? 4 : 5}
                placeholder="Paste a claim, speech quote, URL, or drop a screenshot…"
                onChange={(e) => {
                  setText(e.target.value);
                  draftKey.current = null;
                }}
                style={{ width: '100%', marginTop: '0.45rem' }}
              />
              {detectedUrl && (
                <div className="status-banner" style={{ marginTop: '0.55rem' }}>
                  <span>Web page URL detected. Preview extracted text before investigating.</span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      reset();
                      setTab('URL');
                      setUrl(detectedUrl);
                    }}
                  >
                    Switch to Web page
                  </button>
                </div>
              )}
              {allowanceExhausted && allowance && (
                <div className="status-banner" role="status" style={{ marginTop: '0.6rem' }}>
                  <span>
                    Daily allowance reached ({allowance.used} of {allowance.limit} used). New checks
                    resume when your 24-hour window resets.
                  </span>
                </div>
              )}
              <div className="composer-footer-row">
                <span className="char-counter">
                  {text.length.toLocaleString()} / {MAX_SCOPE.toLocaleString()} characters · Paste
                  or drop an image anytime
                </span>
                <div
                  style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}
                >
                  {allowance && (
                    <span
                      className={`ws-allowance-chip${allowanceExhausted ? ' is-exhausted' : ''}`}
                    >
                      {allowanceExhausted
                        ? `${allowance.used}/${allowance.limit} used`
                        : `${remainingAllowance} of ${allowance.limit} daily checks left`}
                    </span>
                  )}
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={!text.trim() || isSubmitting}
                  >
                    {isSubmitting ? 'Starting…' : submitLabel}
                  </button>
                </div>
              </div>
            </form>
          )}

          {tab === 'URL' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void previewUrl();
              }}
            >
              <label htmlFor={ids.url}>Public https:// address</label>
              <input
                id={ids.url}
                type="url"
                inputMode="url"
                value={url}
                placeholder="https://"
                onChange={(e) => setUrl(e.target.value)}
                style={{ width: '100%', marginTop: '0.45rem' }}
              />
              <div className="composer-footer-row">
                <span className="composer-lead" style={{ marginBottom: 0 }}>
                  The server fetches the page once and extracts the article text. Paywalled or
                  login-gated pages are not bypassed. Loading a preview uses no AI quota.
                </span>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={!url.trim() || !!progress}
                >
                  Load preview
                </button>
              </div>
            </form>
          )}

          {(tab === 'PDF' || tab === 'IMAGE') && (
            <div>
              <div
                className={`composer-dropzone ${dragOver ? 'is-dragover' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  void onFiles(e.dataTransfer.files);
                }}
              >
                <label htmlFor={ids.file}>
                  {tab === 'PDF'
                    ? `Choose or drop a PDF (up to ${INGESTION_LIMITS.pdfMaxBytes / 1048576} MB, ${INGESTION_LIMITS.pdfMaxPages} pages per pass, OCR for up to ${INGESTION_LIMITS.ocrMaxPdfPages} scanned pages)`
                    : `Choose, drop or paste a PNG, JPEG or WebP image (up to ${INGESTION_LIMITS.imageMaxBytes / 1048576} MB and ${INGESTION_LIMITS.imageMaxDimension} pixels per side)`}
                </label>
                <input
                  id={ids.file}
                  type="file"
                  accept={
                    tab === 'PDF' ? 'application/pdf,.pdf' : 'image/png,image/jpeg,image/webp'
                  }
                  onChange={(e) => void onFiles(e.target.files)}
                />
              </div>
              <p className="composer-lead" style={{ marginTop: '0.65rem', marginBottom: 0 }}>
                The file is read in your browser and is not uploaded. Only the text you confirm is
                sent. Text recognition reports what it can read; it does not reconstruct cut-off
                text, read values from charts, or judge whether an image is authentic.
              </p>
            </div>
          )}
        </div>

        {progress && (
          <div role="status" aria-live="polite">
            <p>{progress.label}</p>
            {progress.fraction !== undefined ? (
              <progress value={progress.fraction} max={1} aria-label="Extraction progress" />
            ) : (
              <progress aria-label="Extraction progress" />
            )}{' '}
            <button
              type="button"
              className="btn"
              onClick={() => {
                abortRef.current?.abort();
              }}
            >
              Cancel
            </button>
          </div>
        )}

        {error && (
          <p role="alert">
            {error}{' '}
            {tab !== 'TEXT' && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  reset();
                  setTab('TEXT');
                }}
              >
                Enter text manually
              </button>
            )}
          </p>
        )}

        {doc && (
          <section aria-labelledby={ids.previewHeading}>
            <h3 id={ids.previewHeading}>Review the extracted text</h3>
            <DocumentHeader doc={doc} />
            {doc.warnings.length > 0 && (
              <ul aria-label="Extraction warnings">
                {doc.warnings.slice(0, 20).map((w, i) => (
                  <li key={i}>
                    {w.page ? `Page ${w.page}: ` : ''}
                    {w.message}
                  </li>
                ))}
                {doc.warnings.length > 20 && <li>{doc.warnings.length - 20} more warnings.</li>}
              </ul>
            )}
            {doc.kind === 'PDF' && (doc.coverage.pagesNotProcessed?.length ?? 0) > 0 && file && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void (async () => {
                    const { parsePageRange } = await import('../lib/browser-extraction');
                    const pages = parsePageRange(pageRange, doc.coverage.totalPages ?? 100_000);
                    if (!pages) {
                      setError(
                        `Enter pages such as "41-80" (at most ${INGESTION_LIMITS.pdfMaxPages} pages).`,
                      );
                      return;
                    }
                    await runExtraction('PDF', file, pages);
                  })();
                }}
              >
                <label htmlFor={ids.pages}>Extract other pages instead (for example 41-80)</label>
                <input
                  id={ids.pages}
                  value={pageRange}
                  onChange={(e) => setPageRange(e.target.value)}
                />
                <button type="submit" className="btn">
                  Extract these pages
                </button>
              </form>
            )}
            {notice && <p role="status">{notice}</p>}
            <p>
              <button
                type="button"
                className="btn"
                onClick={() => setSelected(new Set(doc.blocks.map((b) => b.id)))}
              >
                Select all
              </button>{' '}
              <button type="button" className="btn" onClick={() => setSelected(new Set())}>
                Clear selection
              </button>
            </p>
            <ol style={{ listStyle: 'none', padding: 0, maxHeight: '32rem', overflowY: 'auto' }}>
              {doc.blocks.map((block) => (
                <li key={block.id} style={{ marginBottom: '0.75rem' }}>
                  <input
                    type="checkbox"
                    id={`${ids.block}${block.id}`}
                    checked={selected.has(block.id)}
                    onChange={() => toggle(block.id)}
                  />{' '}
                  <label htmlFor={`${ids.block}${block.id}`}>
                    {block.page ? `Page ${block.page} · ` : ''}
                    {block.kind.toLowerCase().replace('_', ' ')}
                    {block.method === 'OCR_TESSERACT' && block.ocr
                      ? ` · recognized text, ${(block.ocr.meanConfidence * 100).toFixed(0)}% confidence`
                      : ''}
                    {block.corrected ? ' · corrected by you' : ''}
                  </label>
                  {editing?.id === block.id ? (
                    <div>
                      <label htmlFor={`${ids.edit}${block.id}`}>Corrected text</label>
                      <textarea
                        id={`${ids.edit}${block.id}`}
                        value={editing.value}
                        rows={4}
                        style={{ width: '100%' }}
                        onChange={(e) => setEditing({ id: block.id, value: e.target.value })}
                      />
                      <button type="button" className="btn" onClick={() => void saveEdit()}>
                        Save correction
                      </button>{' '}
                      <button type="button" className="btn" onClick={() => setEditing(null)}>
                        Discard
                      </button>
                      {block.originalText && (
                        <p>
                          Extracted text: <q>{block.originalText}</q>
                        </p>
                      )}
                    </div>
                  ) : (
                    <div>
                      <BlockText block={block} />{' '}
                      <button
                        type="button"
                        className="btn"
                        aria-label={`Edit block ${block.readingOrder + 1}`}
                        onClick={() => setEditing({ id: block.id, value: block.text })}
                      >
                        Edit
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ol>
            <p aria-live="polite">
              Selected {selected.size} of {doc.blocks.length} blocks, {chars.toLocaleString()} of at
              most {MAX_SCOPE.toLocaleString()} characters.
              {overLimit ? ' The selection is too long; deselect some passages.' : ''}
            </p>
            {usesOcr && lowConfidenceBlocks > 0 && (
              <p>
                {lowConfidenceBlocks} block(s) contain highlighted words recognized with low
                confidence. Claims drawn from uncorrected low-confidence text are reported without a
                definitive conclusion. Correct them against the original to avoid this.
              </p>
            )}
            <p>
              <input
                type="checkbox"
                id={ids.confirm}
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />{' '}
              <label htmlFor={ids.confirm}>
                I reviewed the selected text and it matches the original document.
              </label>
            </p>
            <div className="composer-footer-row">
              <button
                type="button"
                className="btn btn-primary"
                disabled={!confirmed || selected.size === 0 || overLimit || isSubmitting}
                onClick={() => void submitDocument()}
              >
                {isSubmitting ? 'Starting…' : submitLabel}
              </button>
              <button type="button" className="btn btn-secondary" onClick={reset}>
                Discard
              </button>
            </div>
          </section>
        )}
      </div>

      {heroMode && !doc && (
        <div className="composer-examples" aria-label="Example claims">
          {COMPOSER_EXAMPLES.map((ex) => (
            <button
              key={ex.label}
              type="button"
              className="example-card-btn"
              onClick={() => {
                setTab('TEXT');
                setText(ex.text);
                draftKey.current = null;
              }}
            >
              <strong>{ex.label}</strong>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function DocumentHeader({ doc }: { doc: NormalizedDocument }) {
  const c = doc.coverage;
  const src = doc.provenance.source;
  return (
    <dl>
      {doc.metadata.title && (
        <>
          <dt>Title</dt>
          <dd>{doc.metadata.title}</dd>
        </>
      )}
      {doc.metadata.author && (
        <>
          <dt>Author (as stated by the page)</dt>
          <dd>{doc.metadata.author}</dd>
        </>
      )}
      {doc.metadata.publishedAt && (
        <>
          <dt>Published (as stated by the page)</dt>
          <dd>{doc.metadata.publishedAt}</dd>
        </>
      )}
      {doc.metadata.filename && (
        <>
          <dt>File</dt>
          <dd>{doc.metadata.filename}</dd>
        </>
      )}
      {src && (
        <>
          <dt>Fetched from</dt>
          <dd>
            {src.finalUrl}
            {src.redirectCount > 0 ? ` (after ${src.redirectCount} redirect(s))` : ''}
          </dd>
        </>
      )}
      <dt>Coverage</dt>
      <dd>
        {c.totalPages !== undefined
          ? `${c.processedPages ?? 0} of ${c.totalPages} pages processed${c.ocrPages ? `, ${c.ocrPages} by text recognition` : ''}. `
          : ''}
        {c.charCount.toLocaleString()} characters in {c.blockCount} blocks.
        {c.truncated
          ? ' Extraction stopped at a limit; the rest of the document was not read.'
          : ''}
        {c.pagesNotProcessed?.length
          ? ` Pages not processed: ${summarizePages(c.pagesNotProcessed)}.`
          : ''}
      </dd>
      <dt>Provenance</dt>
      <dd>
        {doc.provenance.extraction.location === 'SERVER'
          ? 'Fetched and extracted by the Deypth server.'
          : 'Extracted in your browser; the server cannot confirm the text came from this file.'}
      </dd>
    </dl>
  );
}

function summarizePages(pages: number[]): string {
  const ranges: string[] = [];
  let start = pages[0]!;
  let prev = start;
  for (const p of pages.slice(1).concat([Number.NaN])) {
    if (p === prev + 1) {
      prev = p;
      continue;
    }
    ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = p;
    prev = p;
  }
  return ranges.join(', ');
}
