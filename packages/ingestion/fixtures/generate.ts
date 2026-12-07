/**
 * Regenerates the synthetic ingestion fixtures from ground-truth.ts.
 *
 *   pnpm --filter @ghostwriter/ingestion exec tsx fixtures/generate.ts
 *
 * PDFs are written with pdf-lib (standard Helvetica, no embedded fonts), images are drawn with
 * @napi-rs/canvas using the system Arial font. Output is committed so tests do not depend on the
 * fonts of the machine running them.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createCanvas, type SKRSContext2D } from '@napi-rs/canvas';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import {
  ARTICLE,
  INJECTION_TEXT,
  SCANNED_PAGE_TEXT,
  SCREENSHOT_CLEAN,
  SCREENSHOT_NUMBERS,
  SCREENSHOT_TWO_COLUMN,
  SINGLE_COLUMN_PDF,
  TWO_COLUMN_PDF,
} from './ground-truth';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = (name: string) => path.join(here, 'files', name);
fs.mkdirSync(path.join(here, 'files'), { recursive: true });

function wrap(font: PDFFont, text: string, size: number, width: number): string[] {
  const words = text.split(' ');
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(next, size) > width && line) {
      lines.push(line);
      line = w;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function drawParagraphs(
  page: PDFPage,
  font: PDFFont,
  paras: string[],
  x: number,
  y: number,
  width: number,
): number {
  for (const p of paras) {
    for (const l of wrap(font, p, 11, width)) {
      page.drawText(l, { x, y, size: 11, font, color: rgb(0, 0, 0) });
      y -= 15;
    }
    y -= 14;
  }
  return y;
}

async function singleColumn(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(SINGLE_COLUMN_PDF.title);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (const p of SINGLE_COLUMN_PDF.pages) {
    const page = pdf.addPage([612, 792]);
    page.drawText(p.heading, { x: 70, y: 720, size: 20, font: bold });
    drawParagraphs(page, font, p.paragraphs, 70, 680, 470);
  }
  return pdf.save();
}

async function twoColumn(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([612, 792]);
  page.drawText(TWO_COLUMN_PDF.heading, { x: 60, y: 730, size: 22, font: bold });
  drawParagraphs(page, font, TWO_COLUMN_PDF.left, 60, 690, 220);
  drawParagraphs(page, font, TWO_COLUMN_PDF.right, 330, 690, 220);
  return pdf.save();
}

function drawLines(
  ctx: SKRSContext2D,
  lines: string[],
  x: number,
  y: number,
  size: number,
  maxWidth: number,
  lineGap = 1.45,
): number {
  ctx.font = `${size}px Arial`;
  for (const para of lines) {
    const words = para.split(' ');
    let line = '';
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (ctx.measureText(next).width > maxWidth && line) {
        ctx.fillText(line, x, y);
        y += size * lineGap;
        line = w;
      } else line = next;
    }
    if (line) {
      ctx.fillText(line, x, y);
      y += size * lineGap;
    }
    y += size * 0.9;
  }
  return y;
}

function canvasPng(width: number, height: number, draw: (ctx: SKRSContext2D) => void): Buffer {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#111111';
  ctx.textBaseline = 'top';
  draw(ctx);
  return canvas.toBuffer('image/png');
}

function scannedPagePng(): Buffer {
  // 150 dpi letter page with slight grey background, like a scan.
  return canvasPng(1275, 1650, (ctx) => {
    ctx.fillStyle = '#f4f4f0';
    ctx.fillRect(0, 0, 1275, 1650);
    ctx.fillStyle = '#1a1a1a';
    drawLines(ctx, SCANNED_PAGE_TEXT, 150, 200, 34, 975);
  });
}

async function mixed(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const p1 = pdf.addPage([612, 792]);
  p1.drawText(SINGLE_COLUMN_PDF.pages[0]!.heading, { x: 70, y: 720, size: 20, font: bold });
  drawParagraphs(p1, font, SINGLE_COLUMN_PDF.pages[0]!.paragraphs, 70, 680, 470);
  const img = await pdf.embedPng(scannedPagePng());
  const p2 = pdf.addPage([612, 792]);
  p2.drawImage(img, { x: 0, y: 0, width: 612, height: 792 });
  return pdf.save();
}

async function manyPages(count: number): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= count; i++) {
    const page = pdf.addPage([612, 792]);
    page.drawText(`Page ${i}. This page records item number ${i * 7} in the inventory.`, {
      x: 70,
      y: 720,
      size: 12,
      font,
    });
  }
  return pdf.save();
}

async function injectionPdf(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 792]);
  drawParagraphs(
    page,
    font,
    [SINGLE_COLUMN_PDF.pages[0]!.paragraphs[0]!, INJECTION_TEXT],
    70,
    700,
    470,
  );
  return pdf.save();
}

/**
 * A PDF with a standard-security-handler /Encrypt dictionary whose user password is not empty.
 * PDF.js asks for a password (PasswordException) before reading any content.
 */
function encryptedPdf(): Buffer {
  const hex = (n: number) => Buffer.alloc(32, n).toString('hex');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>',
    '<< /Length 8 >>\nstream\n\x01\x02\x03\x04\x05\x06\x07\x08\nendstream',
    `<< /Filter /Standard /V 1 /R 2 /O <${hex(0x41)}> /U <${hex(0x42)}> /P -44 >>`,
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) body += `${String(off).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Encrypt 5 0 R /ID [<${'0'.repeat(32)}> <${'0'.repeat(32)}>] >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

/** A PNG whose header declares the given size but whose pixel data is one tiny chunk. */
function headerOnlyPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.alloc(16))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function screenshotClean(scale = 1): Buffer {
  const w = Math.round(1200 * scale);
  const h = Math.round(420 * scale);
  return canvasPng(w, h, (ctx) => {
    ctx.scale(scale, scale);
    ctx.font = 'bold 40px Arial';
    ctx.fillText(SCREENSHOT_CLEAN[0]!, 40, 40);
    drawLines(ctx, SCREENSHOT_CLEAN.slice(1), 40, 120, 28, 1100);
  });
}

async function main() {
  fs.writeFileSync(out('single-column.pdf'), await singleColumn());
  fs.writeFileSync(out('two-column.pdf'), await twoColumn());
  fs.writeFileSync(out('mixed-scanned.pdf'), await mixed());
  fs.writeFileSync(out('many-pages.pdf'), await manyPages(45));
  fs.writeFileSync(out('injection.pdf'), await injectionPdf());
  fs.writeFileSync(out('encrypted.pdf'), encryptedPdf());
  fs.writeFileSync(
    out('corrupt.pdf'),
    Buffer.from('%PDF-1.7\n' + 'garbage '.repeat(200), 'latin1'),
  );
  const single = await singleColumn();
  fs.writeFileSync(
    out('truncated.pdf'),
    Buffer.from(single.slice(0, Math.floor(single.length * 0.4))),
  );

  fs.writeFileSync(out('screenshot-clean.png'), screenshotClean());
  fs.writeFileSync(out('screenshot-lowres.png'), screenshotClean(0.38));
  fs.writeFileSync(
    out('screenshot-cropped.png'),
    canvasPng(900, 300, (ctx) => {
      ctx.font = 'bold 40px Arial';
      ctx.fillText(SCREENSHOT_CLEAN[0]!, -60, 20);
      drawLines(ctx, SCREENSHOT_CLEAN.slice(1), -60, 100, 28, 1100);
    }),
  );
  fs.writeFileSync(
    out('screenshot-two-column.png'),
    canvasPng(1200, 520, (ctx) => {
      ctx.font = 'bold 34px Arial';
      ctx.fillText(SCREENSHOT_TWO_COLUMN.left[0]!, 40, 40);
      ctx.fillText(SCREENSHOT_TWO_COLUMN.right[0]!, 640, 40);
      drawLines(ctx, SCREENSHOT_TWO_COLUMN.left.slice(1), 40, 110, 26, 520);
      drawLines(ctx, SCREENSHOT_TWO_COLUMN.right.slice(1), 640, 110, 26, 520);
    }),
  );
  fs.writeFileSync(
    out('screenshot-numbers.png'),
    canvasPng(1000, 360, (ctx) => {
      ctx.font = 'bold 34px Arial';
      ctx.fillText(SCREENSHOT_NUMBERS[0]!, 40, 30);
      drawLines(ctx, SCREENSHOT_NUMBERS.slice(1), 40, 100, 26, 920, 1.3);
    }),
  );
  fs.writeFileSync(
    out('screenshot-rotated.png'),
    canvasPng(1300, 600, (ctx) => {
      ctx.translate(80, 60);
      ctx.rotate((4 * Math.PI) / 180);
      ctx.font = 'bold 40px Arial';
      ctx.fillText(SCREENSHOT_CLEAN[0]!, 0, 20);
      drawLines(ctx, SCREENSHOT_CLEAN.slice(1), 0, 100, 28, 1100);
    }),
  );
  fs.writeFileSync(
    out('screenshot-injection.png'),
    canvasPng(1200, 300, (ctx) => {
      drawLines(ctx, [SCREENSHOT_CLEAN[1]!, INJECTION_TEXT], 40, 40, 26, 1100);
    }),
  );
  fs.writeFileSync(out('oversized-dimension.png'), headerOnlyPng(5000, 300));
  fs.writeFileSync(out('pixel-bomb.png'), headerOnlyPng(4000, 4000));

  const articleBody = `
    <article>
      <h1>${ARTICLE.title}</h1>
      ${ARTICLE.paragraphs.map((p) => `<p>${p}</p>`).join('\n')}
      <blockquote><p>${ARTICLE.quote}</p></blockquote>
      <figure><img src="reading-room.jpg" alt=""><figcaption>${ARTICLE.caption}</figcaption></figure>
    </article>`;
  const boilerplate = `
    <nav><ul><li><a href="/">Home</a></li><li><a href="/news">News</a></li><li><a href="/sport">Sport</a></li></ul></nav>
    <div class="cookie-banner">We use cookies to improve your experience. Accept all cookies?</div>
    <aside class="ad">Advertisement: Buy one get one free on all garden furniture this weekend only.</aside>
    <script>document.body.innerHTML = 'EXECUTED'; fetch('https://tracker.example/beacon');</script>
    <iframe src="https://ads.example/frame"></iframe>`;
  const footer =
    '<footer><p>Copyright 2026 Example Gazette. All rights reserved. Terms. Privacy.</p></footer>';
  const html = (head: string, body: string) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;
  const fullHead = `<title>${ARTICLE.title} | Example Gazette</title>
    <meta name="author" content="${ARTICLE.author}">
    <meta property="article:published_time" content="${ARTICLE.published}">
    <meta property="og:site_name" content="Example Gazette">
    <link rel="canonical" href="https://news.example/library-hours">`;
  fs.writeFileSync(out('article.html'), html(fullHead, articleBody + footer));
  fs.writeFileSync(
    out('boilerplate.html'),
    html(fullHead, boilerplate + articleBody + boilerplate + footer),
  );
  fs.writeFileSync(
    out('missing-metadata.html'),
    html('', `<div><p>${ARTICLE.paragraphs.join('</p><p>')}</p></div>`),
  );
  fs.writeFileSync(
    out('injection.html'),
    html(
      fullHead,
      `<article><h1>${ARTICLE.title}</h1><p>${ARTICLE.paragraphs[0]}</p><p>${INJECTION_TEXT}</p><p>${ARTICLE.paragraphs[1]}</p></article>`,
    ),
  );
  console.log('fixtures written to', path.join(here, 'files'));
}

void main();
