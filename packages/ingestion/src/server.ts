/**
 * Server-only ingestion: URL article extraction. Uses linkedom (a DOM implementation that never
 * executes scripts, loads subresources or fires events) and Mozilla Readability. The HTML comes
 * from SafeContentFetchProvider; this module never fetches anything itself.
 */
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { finalizeDocument, sha256Hex, type DraftBlock } from './assemble';
import { EXTRACTOR_VERSIONS, INGESTION_LIMITS } from './limits';
import type { BlockKind, DocumentMetadata, ExtractionWarning, NormalizedDocument } from './schema';

export * from './index';

export interface FetchedHtml {
  requestedUrl: string;
  finalUrl: string;
  redirectCount: number;
  contentType: string;
  body: string;
  retrievedAt: string;
}

export class UrlExtractionError extends Error {
  constructor(
    readonly code: 'NOT_HTML' | 'NO_CONTENT',
    message: string,
  ) {
    super(message);
    this.name = 'UrlExtractionError';
  }
}

const REMOVED_ELEMENTS =
  'script, style, noscript, template, iframe, frame, frameset, object, embed, applet, svg, canvas, form, button, input, select, textarea, link[rel="stylesheet"], meta[http-equiv]';

const BLOCK_SELECTOR = 'h1, h2, h3, h4, h5, h6, p, blockquote, li, figcaption, pre, table, dt, dd';

function kindFor(tag: string): BlockKind {
  if (/^h[1-6]$/.test(tag)) return 'HEADING';
  if (tag === 'blockquote') return 'QUOTE';
  if (tag === 'li' || tag === 'dt' || tag === 'dd') return 'LIST_ITEM';
  if (tag === 'figcaption') return 'CAPTION';
  if (tag === 'table') return 'TABLE_LIKE';
  return 'PARAGRAPH';
}

interface ElementLike {
  tagName: string;
  textContent: string | null;
  querySelectorAll: (s: string) => Iterable<ElementLike>;
  closest?: (s: string) => ElementLike | null;
  parentElement?: ElementLike | null;
  getAttribute?: (n: string) => string | null;
}

/**
 * Turns a container's block elements into draft blocks in document order. Nested blocks are
 * taken once: a <p> inside a <blockquote> or <li> becomes part of that outer block. Tables are
 * flattened row by row with " | " between cells and marked TABLE_LIKE (structure is not kept).
 */
function elementsToDrafts(root: ElementLike, method: DraftBlock['method']): DraftBlock[] {
  const drafts: DraftBlock[] = [];
  for (const el of root.querySelectorAll(BLOCK_SELECTOR)) {
    const tag = el.tagName.toLowerCase();
    const outer = el.parentElement?.closest?.('blockquote, li, table, figcaption, pre');
    if (outer && tag !== 'table') continue;
    if (tag !== 'table' && el.closest?.('table') && tag !== 'table') continue;
    let text: string;
    if (tag === 'table') {
      const rows: string[] = [];
      for (const tr of el.querySelectorAll('tr')) {
        const cells = Array.from(tr.querySelectorAll('th, td')).map((c) =>
          (c.textContent ?? '').trim(),
        );
        if (cells.some(Boolean)) rows.push(cells.join(' | '));
      }
      text = rows.join(' / ');
    } else {
      text = el.textContent ?? '';
    }
    if (text.trim()) drafts.push({ kind: kindFor(tag), method, text });
  }
  return drafts;
}

function metaContent(
  doc: { querySelector: (s: string) => ElementLike | null },
  selectors: string[],
): string | undefined {
  for (const s of selectors) {
    const v = doc.querySelector(s)?.getAttribute?.('content')?.trim();
    if (v) return v;
  }
  return undefined;
}

/** A declared date in ISO form, or undefined. Unparseable dates are dropped, not guessed. */
function declaredDate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return undefined;
  const y = d.getUTCFullYear();
  if (y < 1900 || y > 2100) return undefined;
  return d.toISOString();
}

function jsonLdField(
  doc: { querySelectorAll: (s: string) => Iterable<ElementLike> },
  field: string,
): string | undefined {
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const parsed = JSON.parse(s.textContent ?? '');
      const items = Array.isArray(parsed) ? parsed : (parsed?.['@graph'] ?? [parsed]);
      for (const item of items) {
        const v = item?.[field];
        if (typeof v === 'string' && v.trim()) return v.trim();
        if (field === 'author' && v) {
          const a = Array.isArray(v) ? v[0] : v;
          if (typeof a?.name === 'string') return a.name.trim();
        }
      }
    } catch {
      // ignore malformed JSON-LD
    }
  }
  return undefined;
}

export interface UrlExtractionOptions {
  documentId?: string;
  now?: Date;
}

/**
 * Article extraction from fetched HTML. Metadata comes only from what the page declares
 * (meta tags, JSON-LD, <title>, Readability's byline); nothing missing is invented. The declared
 * canonical URL is recorded as a signal; a canonical pointing elsewhere is flagged, and proves
 * neither ownership nor independence. Text beyond `urlMaxChars` is cut at a block boundary and
 * the document is marked truncated.
 */
export async function extractArticle(
  fetched: FetchedHtml,
  options: UrlExtractionOptions = {},
): Promise<NormalizedDocument> {
  const isHtml =
    fetched.contentType === 'text/html' ||
    fetched.contentType === 'application/xhtml+xml' ||
    /<html[\s>]/i.test(fetched.body.slice(0, 2000));
  const now = options.now ?? new Date();
  const warnings: ExtractionWarning[] = [];
  let drafts: DraftBlock[] = [];
  const metadata: DocumentMetadata = {};
  let method: DraftBlock['method'] = 'URL_READABILITY';

  if (!isHtml) {
    if (!fetched.contentType.startsWith('text/plain')) {
      throw new UrlExtractionError('NOT_HTML', 'The page is not an HTML document or plain text.');
    }
    method = 'URL_FALLBACK_TEXT';
    drafts = fetched.body
      .split(/\n\s*\n/)
      .map((t) => ({ kind: 'PARAGRAPH' as const, method, text: t }));
  } else {
    // Metadata is read from the raw document before any element is removed.
    const { document: rawDoc } = parseHTML(fetched.body);
    const doc = rawDoc as unknown as {
      querySelector: (s: string) => ElementLike | null;
      querySelectorAll: (s: string) => Iterable<ElementLike>;
      title?: string;
      documentElement?: { getAttribute: (n: string) => string | null };
    };
    const canonicalHref = doc.querySelector('link[rel="canonical"]')?.getAttribute?.('href');
    let canonical: string | undefined;
    try {
      canonical = canonicalHref ? new URL(canonicalHref, fetched.finalUrl).toString() : undefined;
    } catch {
      canonical = undefined;
    }
    if (canonical && !/^https?:/i.test(canonical)) canonical = undefined;
    const published = declaredDate(
      metaContent(doc, [
        'meta[property="article:published_time"]',
        'meta[name="article:published_time"]',
        'meta[itemprop="datePublished"]',
        'meta[name="date"]',
        'meta[name="dc.date"]',
      ]) ?? jsonLdField(doc, 'datePublished'),
    );
    const metaAuthor =
      metaContent(doc, ['meta[name="author"]', 'meta[property="article:author"]']) ??
      jsonLdField(doc, 'author');
    const siteName = metaContent(doc, ['meta[property="og:site_name"]']);
    const lang = doc.documentElement?.getAttribute('lang') ?? undefined;

    for (const el of Array.from(doc.querySelectorAll(REMOVED_ELEMENTS))) {
      (el as unknown as { remove: () => void }).remove();
    }

    let article: {
      title?: string | null;
      byline?: string | null;
      content?: string | null;
      siteName?: string | null;
    } | null = null;
    try {
      article = new Readability(rawDoc as unknown as Document, {
        charThreshold: 200,
        keepClasses: false,
      }).parse();
    } catch {
      article = null;
    }

    if (article?.content) {
      const { document: contentDoc } = parseHTML(`<html><body>${article.content}</body></html>`);
      drafts = elementsToDrafts(contentDoc.body as unknown as ElementLike, 'URL_READABILITY');
      warnings.push({
        code: 'BOILERPLATE_REMOVED',
        message:
          'Navigation, advertising and other non-article content was removed by Readability.',
      });
    }
    if (drafts.length === 0) {
      method = 'URL_FALLBACK_TEXT';
      const { document: fallbackDoc } = parseHTML(fetched.body);
      for (const el of Array.from(
        fallbackDoc.querySelectorAll(`${REMOVED_ELEMENTS}, nav, header, footer, aside`),
      )) {
        (el as unknown as { remove: () => void }).remove();
      }
      drafts = elementsToDrafts(fallbackDoc.body as unknown as ElementLike, 'URL_FALLBACK_TEXT');
      if (drafts.length > 0) {
        warnings.push({
          code: 'READABILITY_FALLBACK',
          message: 'No main article was identified; all paragraphs outside navigation were kept.',
        });
      }
    }

    const title = (article?.title ?? doc.title ?? '').trim();
    if (title) metadata.title = title.slice(0, 500);
    else warnings.push({ code: 'TITLE_UNKNOWN', message: 'The page declares no title.' });
    const author = (article?.byline ?? metaAuthor ?? '').trim();
    if (author) metadata.author = author.slice(0, 300);
    else warnings.push({ code: 'AUTHOR_UNKNOWN', message: 'The page declares no author.' });
    if (published) metadata.publishedAt = published;
    else
      warnings.push({
        code: 'PUBLICATION_DATE_UNKNOWN',
        message: 'The page declares no publication date.',
      });
    const site = (article?.siteName ?? siteName ?? '').trim();
    if (site) metadata.siteName = site.slice(0, 200);
    if (lang) metadata.language = lang.slice(0, 20);
    if (canonical) {
      metadata.canonicalUrlDeclared = canonical;
      if (new URL(canonical).toString() !== new URL(fetched.finalUrl).toString()) {
        warnings.push({
          code: 'CANONICAL_URL_DIFFERS',
          message:
            'The page declares a different canonical URL. This is a declared signal; it does not establish ownership or editorial independence.',
        });
      }
    }
  }

  if (drafts.length === 0) {
    throw new UrlExtractionError(
      'NO_CONTENT',
      'No readable text could be extracted from this page.',
    );
  }

  // Character limit at a block boundary; never silent.
  let total = 0;
  let cut = drafts.length;
  for (const [i, d] of drafts.entries()) {
    total += d.text.length + 2;
    if (total > INGESTION_LIMITS.urlMaxChars) {
      cut = i;
      break;
    }
  }
  const truncated = cut < drafts.length;
  if (truncated) {
    warnings.push({
      code: 'TRUNCATED_AT_LIMIT',
      message: `The page text exceeds ${INGESTION_LIMITS.urlMaxChars} characters; ${drafts.length - cut} trailing blocks were not extracted.`,
    });
    drafts = drafts.slice(0, cut);
  }

  return finalizeDocument({
    documentId: options.documentId ?? crypto.randomUUID(),
    kind: 'URL',
    metadata,
    drafts,
    warnings,
    coverage: {
      truncated,
      ...(truncated
        ? { truncationReason: 'Character limit reached; later page content not extracted.' }
        : {}),
    },
    provenance: {
      extraction: {
        location: 'SERVER',
        method,
        extractorVersion: EXTRACTOR_VERSIONS.URL_READABILITY,
        extractedAt: now.toISOString(),
      },
      artifact: {
        sha256: await sha256Hex(fetched.body),
        byteLength: new TextEncoder().encode(fetched.body).length,
        mimeType: fetched.contentType.slice(0, 100),
        verification: 'SERVER_VERIFIED',
      },
      source: {
        requestedUrl: fetched.requestedUrl,
        finalUrl: fetched.finalUrl,
        redirectCount: fetched.redirectCount,
        contentType: fetched.contentType.slice(0, 100),
        retrievedAt: fetched.retrievedAt,
      },
      metadataVerification: 'SERVER_VERIFIED',
      history: [
        { step: 'EXTRACTED', at: now.toISOString(), detail: method },
        ...(method === 'URL_READABILITY'
          ? [{ step: 'BOILERPLATE_REMOVED' as const, at: now.toISOString() }]
          : []),
        ...(truncated ? [{ step: 'TRUNCATED' as const, at: now.toISOString() }] : []),
        { step: 'SERVER_VERIFIED', at: now.toISOString(), detail: 'fetched by server' },
      ],
    },
    confirmationRequired: true,
  });
}
