// Phase 9 browser check of the Compare report view, over a harness page built by
// scripts/phase9-browser-harness.ts (real pipeline output, mock sentence-splitter extractor).
// Requires playwright-core (not a project dependency; install it in a scratch folder) and a local
// Chrome or Edge:
//   npx tsx scripts/phase9-browser-harness.ts <dir>
//   HARNESS_DIR=<dir> CHROME_PATH=<chrome.exe> node scripts/phase9-browser-check.mjs
// No AI, search or database call is made. Sign-in and the job lifecycle are not exercised here.
/* global console, process, window */
import { pathToFileURL } from 'node:url';
import * as path from 'node:path';
import { chromium } from 'playwright-core';

const DIR = process.env.HARNESS_DIR;
if (!DIR) throw new Error('HARNESS_DIR is required');
const URL = pathToFileURL(path.join(DIR, 'index.html')).href;
const SHOTS = process.env.SHOTS_DIR;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
};

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
const consoleErrors = [];
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text());
});
page.on('pageerror', (e) => consoleErrors.push(String(e)));
const external = [];
page.on('request', (r) => {
  if (!r.url().startsWith('file:') && !r.url().startsWith('data:')) external.push(r.url());
});

await page.goto(URL, { waitUntil: 'load' });
const tablist = page.getByRole('tablist', { name: 'Comparison views' });
await tablist.waitFor({ timeout: 15000 });
const tabs = await tablist.getByRole('tab').allInnerTexts();
check(
  'all six report sections are tabs',
  tabs.join('|') === 'Overview|Claim matrix|Disagreements|Narrative differences|Trace|Documents',
  tabs.join(', '),
);

const overview = await page.locator('[role="tabpanel"]').innerText();
check(
  'overview shows the three compared documents',
  /City council release/.test(overview) && /Opposition newsletter/.test(overview),
);
check(
  'overview discloses that adjudication is qualification-blocked',
  /not qualified for any model/.test(overview),
);
check(
  'overview says agreement is not verification',
  /agreement is not\s+verification/.test(overview),
);
check(
  'overview says hyperlink lineage is not implemented',
  /Hyperlink lineage: not implemented/.test(overview),
);

// Keyboard: focus a tab and activate it with Enter.
await page.getByRole('tab', { name: 'Claim matrix' }).focus();
await page.keyboard.press('Enter');
const matrix = page.locator('table');
await matrix.waitFor();
const headers = await matrix.locator('thead th').count();
const rows = await matrix.locator('tbody tr').count();
check(
  'keyboard opens the claim matrix with one column per document',
  headers === 4,
  `${headers} headers, ${rows} rows`,
);
const matrixText = await matrix.innerText();
check(
  'matrix caption says empty cells never mean absence from the whole document',
  /never means the whole\s+document lacks the assertion/.test(matrixText),
);
if (SHOTS) await page.screenshot({ path: `${SHOTS}/phase9-matrix.png` });

await page.getByRole('tab', { name: 'Disagreements' }).click();
const inspector = page.getByLabel('Disagreement inspector');
await inspector.waitFor();
await page
  .getByRole('button', { name: /Numerical inconsistency/i })
  .first()
  .click();
const insp = await inspector.innerText();
check(
  'numerical inconsistency shows its computation and assumptions',
  /Formula:/.test(insp) && /Assumptions:/.test(insp),
);
const marks = await inspector.locator('mark').allInnerTexts();
check(
  'both sides show the verified passage highlighted in the submitted text',
  marks.length === 2 &&
    marks.some((m) => /5 per 100,000/.test(m)) &&
    marks.some((m) => /7 per 100,000/.test(m)),
  marks.join(' / '),
);
check('passages are labelled containment, not proof', /containment, not proof/.test(insp));
if (SHOTS) await page.screenshot({ path: `${SHOTS}/phase9-disagreement.png` });

// Verification requires explicit confirmation with the cost disclosed.
await inspector.getByRole('button', { name: 'Verify externally…' }).click();
const alert = await page.getByRole('alert').innerText();
check(
  'verification asks for confirmation and discloses cost and providers',
  /separate investigation/.test(alert) && /daily attempt/.test(alert),
);
let calls = await page.evaluate(() => window.__verifyCalls.length);
check('nothing is queued before confirmation', calls === 0);
await page.getByRole('button', { name: 'Start verification' }).click();
await page.getByText('Verification queued as a separate investigation').waitFor();
calls = await page.evaluate(() => window.__verifyCalls);
check(
  'confirming queues exactly one verification of the pair',
  calls.length === 1 && calls[0].length === 2,
);

await page.getByRole('tab', { name: 'Narrative differences' }).click();
const narrative = await page.locator('[role="tabpanel"]').innerText();
check(
  'narrative states that no intent or bias is inferred',
  /No intent, bias or deception is inferred/.test(narrative),
);
// Outside the fixed disclaimers, no observation may assert bias, intent or a misleading omission.
const DISCLAIMERS = [
  /No intent, bias or deception is inferred\./g,
  /“Present in one selection” is not an omission finding; a misleading omission needs eligible external evidence \(Lens, through an investigation\)\./g,
  /This is not a finding that anything was omitted or that the omission is misleading\./g,
];
const observations = DISCLAIMERS.reduce((t, re) => t.replace(re, ''), narrative);
check(
  'narrative observations make no bias, intent or omission finding',
  !/\bbias(ed)?\b|\bintent(ion)?\b|\bdecept|misleading|omitted|omission/i.test(observations),
);

await page.getByRole('tab', { name: 'Trace' }).click();
await page.getByRole('button', { name: 'Graph view' }).click();
await page.locator('.react-flow__node').first().waitFor({ timeout: 15000 });
const nodes = await page.locator('.react-flow__node').count();
const edges = await page.locator('.react-flow__edge').count();
check(
  'Trace graph renders Compare nodes and edges',
  nodes > 0 && edges > 0,
  `${nodes} nodes, ${edges} edges`,
);
await page.locator('.react-flow__node').first().click();
const traceInspector = await page.getByLabel('Evidence inspector').innerText();
check('clicking a node updates the Trace inspector', traceInspector.length > 20);
if (SHOTS) await page.screenshot({ path: `${SHOTS}/phase9-trace.png` });

await page.getByRole('tab', { name: 'Documents' }).click();
const docs = await page.locator('[role="tabpanel"]').innerText();
check('documents tab shows the submitted text', /after two years of delays/.test(docs));

check('no external network requests', external.length === 0, external.slice(0, 3).join(' | '));
check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`SUMMARY ${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
