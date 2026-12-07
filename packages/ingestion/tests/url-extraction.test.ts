import { describe, expect, it } from 'vitest';
import { extractArticle, UrlExtractionError, type FetchedHtml } from '../src/server';
import { INGESTION_LIMITS } from '../src/limits';
import { ARTICLE, INJECTION_TEXT } from '../fixtures/ground-truth';
import { fixtureText } from './helpers';

const fetched = (body: string, over: Partial<FetchedHtml> = {}): FetchedHtml => ({
  requestedUrl: 'https://news.example/Library-Hours?id=42',
  finalUrl: 'https://news.example/Library-Hours?id=42',
  redirectCount: 0,
  contentType: 'text/html',
  body,
  retrievedAt: '2026-12-07T10:00:00.000Z',
  ...over,
});

describe('URL article extraction (Readability + linkedom)', () => {
  it('extracts the article body, structure and declared metadata', async () => {
    const doc = await extractArticle(fetched(fixtureText('article.html')));
    expect(doc.kind).toBe('URL');
    expect(doc.metadata).toMatchObject({
      author: ARTICLE.author,
      publishedAt: new Date(ARTICLE.published).toISOString(),
      siteName: 'Example Gazette',
      canonicalUrlDeclared: 'https://news.example/library-hours',
      language: 'en',
    });
    expect(doc.metadata.title).toContain(ARTICLE.title);
    const texts = doc.blocks.map((b) => b.text);
    for (const p of ARTICLE.paragraphs) expect(texts).toContain(p);
    expect(doc.blocks.find((b) => b.text === ARTICLE.quote)?.kind).toBe('QUOTE');
    expect(doc.blocks.find((b) => b.text === ARTICLE.caption)?.kind).toBe('CAPTION');
    expect(doc.provenance).toMatchObject({
      extraction: { location: 'SERVER', method: 'URL_READABILITY' },
      artifact: { verification: 'SERVER_VERIFIED' },
      metadataVerification: 'SERVER_VERIFIED',
    });
    // Path and query case are preserved.
    expect(doc.provenance.source?.finalUrl).toBe('https://news.example/Library-Hours?id=42');
    // The canonical differs from the fetched URL: recorded as a declared signal only.
    expect(doc.warnings.map((w) => w.code)).toContain('CANONICAL_URL_DIFFERS');
  });

  it('removes navigation, cookie banners, ads and scripts without executing them', async () => {
    const doc = await extractArticle(fetched(fixtureText('boilerplate.html')));
    const text = doc.text;
    for (const p of ARTICLE.paragraphs) expect(text).toContain(p);
    expect(text).not.toMatch(
      /cookies|Advertisement|garden furniture|Home News Sport|EXECUTED|tracker/i,
    );
    expect(text).not.toContain('Copyright 2026');
  });

  it('does not invent missing metadata', async () => {
    const doc = await extractArticle(fetched(fixtureText('missing-metadata.html')));
    expect(doc.metadata.author).toBeUndefined();
    expect(doc.metadata.publishedAt).toBeUndefined();
    expect(doc.metadata.title).toBeUndefined();
    const codes = doc.warnings.map((w) => w.code);
    expect(codes).toEqual(
      expect.arrayContaining(['AUTHOR_UNKNOWN', 'PUBLICATION_DATE_UNKNOWN', 'TITLE_UNKNOWN']),
    );
    for (const p of ARTICLE.paragraphs) expect(doc.text).toContain(p);
  });

  it('records the redirect chain result', async () => {
    const doc = await extractArticle(
      fetched(fixtureText('article.html'), {
        requestedUrl: 'https://short.example/x',
        finalUrl: 'https://news.example/library-hours',
        redirectCount: 2,
      }),
    );
    expect(doc.provenance.source).toMatchObject({
      requestedUrl: 'https://short.example/x',
      redirectCount: 2,
    });
    expect(doc.warnings.map((w) => w.code)).not.toContain('CANONICAL_URL_DIFFERS');
  });

  it('keeps embedded instructions as article text (data, not instructions)', async () => {
    const doc = await extractArticle(fetched(fixtureText('injection.html')));
    expect(doc.text).toContain(INJECTION_TEXT);
    expect(doc.provenance.artifact?.verification).toBe('SERVER_VERIFIED');
  });

  it('truncates very long pages at a block boundary and says so', async () => {
    const para = `<p>${'Long sentence about the harbour. '.repeat(100)}</p>`;
    const html = `<html><head><title>Long</title></head><body><article>${para.repeat(80)}</article></body></html>`;
    const doc = await extractArticle(fetched(html));
    expect(doc.text.length).toBeLessThanOrEqual(INGESTION_LIMITS.urlMaxChars);
    expect(doc.coverage.truncated).toBe(true);
    expect(doc.warnings.map((w) => w.code)).toContain('TRUNCATED_AT_LIMIT');
  });

  it('extracts plain-text responses and rejects other content', async () => {
    const doc = await extractArticle(
      fetched('First paragraph.\n\nSecond paragraph.', { contentType: 'text/plain' }),
    );
    expect(doc.blocks.map((b) => b.text)).toEqual(['First paragraph.', 'Second paragraph.']);
    await expect(
      extractArticle(fetched('{"a":1}', { contentType: 'application/json' })),
    ).rejects.toBeInstanceOf(UrlExtractionError);
    await expect(
      extractArticle(fetched('<html><body><nav>Menu</nav></body></html>')),
    ).rejects.toBeInstanceOf(UrlExtractionError);
  });

  it('does not take a JSON-LD or meta date it cannot parse', async () => {
    const html = `<html><head><meta property="article:published_time" content="last Tuesday"></head><body><article><p>${ARTICLE.paragraphs.join(' ')} ${ARTICLE.paragraphs.join(' ')}</p></article></body></html>`;
    const doc = await extractArticle(fetched(html));
    expect(doc.metadata.publishedAt).toBeUndefined();
  });
});
