// Phase 8 browser check of the report views (Lens, Trace, Sources, Challenge) on a demo report.
// Requires playwright-core (not a project dependency; install it in a scratch folder) and a local
// Chrome or Edge. Start the production server first, with no database or provider keys:
//   pnpm --filter @ghostwriter/web build
//   (cd apps/web) set DATABASE_URL=postgresql://none:none@127.0.0.1:1/none && npx next start -p 3007
//   CHROME_PATH=<chrome.exe> node scripts/phase8-browser-check.mjs
// It makes no AI, search or database call: the demo report is a bundled fixture.
/* global console, process, document */
import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL ?? 'http://localhost:3007';
const DEMO = 'd0000001-0000-4000-8000-000000000001';
const SHOTS = process.env.SHOTS_DIR;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
};

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
const consoleErrors = [];
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text());
});
const requests = [];
page.on('request', (r) => requests.push(r.url()));

// Landing page: the graph library must not be loaded.
await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
const landingScripts = requests.filter((u) => u.includes('/_next/static/chunks/'));
const landingFlow = await page.evaluate(() => document.querySelectorAll('.react-flow').length);
check(
  'landing page renders without a graph',
  landingFlow === 0,
  `${landingScripts.length} chunks requested`,
);

requests.length = 0;
await page.goto(`${BASE}/?demo=${DEMO}`, { waitUntil: 'networkidle' });
await page.getByRole('tablist', { name: 'Report views' }).waitFor({ timeout: 15000 });
check('report tabs are shown for a demo report', true);

await page.getByRole('tab', { name: 'Lens' }).click();
const lensText = await page.locator('[role="tabpanel"]').innerText();
check(
  'Lens tab shows an honest empty state for a report without Lens',
  /Lens is not available/.test(lensText),
);

await page.getByRole('tab', { name: 'Trace' }).click();
await page.getByRole('button', { name: 'List view' }).waitFor();
const listButtons = await page.locator('[aria-label="Claims"] button').count();
check('Trace list view lists claims', listButtons > 0, `${listButtons} claim(s)`);

// Keyboard navigation in the list view.
await page.locator('[aria-label="Claims"] button').first().focus();
await page.keyboard.press('Enter');
const inspector = await page.locator('[aria-label="Evidence inspector"]').innerText();
check(
  'keyboard selection opens the inspector',
  /claim/i.test(inspector) && /Relationships/.test(inspector),
);

// Graph view is lazy-loaded.
const before = requests.length;
await page.getByRole('button', { name: 'Graph view' }).click();
await page.locator('.react-flow__node').first().waitFor({ timeout: 15000 });
const nodes = await page.locator('.react-flow__node').count();
const edges = await page.locator('.react-flow__edge').count();
check(
  'graph view renders nodes and edges',
  nodes > 0 && edges > 0,
  `${nodes} nodes, ${edges} edges, ${requests.length - before} new requests`,
);

await page.locator('.react-flow__node').first().click();
const afterClick = await page.locator('[aria-label="Evidence inspector"]').innerText();
check('clicking a graph node updates the inspector', afterClick.length > 20);

// Pan, zoom and fit controls exist.
const controls = await page.locator('.react-flow__controls button').count();
check('zoom and fit-to-view controls are present', controls >= 3, `${controls} controls`);
if (SHOTS) await page.screenshot({ path: `${SHOTS}/phase8-trace-graph.png`, fullPage: false });

// Filters: hiding model-inferred relationships removes dashed edges.
await page.getByLabel('Provenance structure').uncheck();
const edgesAfter = await page.locator('.react-flow__edge').count();
check('relationship filter changes the graph', edgesAfter < edges, `${edges} -> ${edgesAfter}`);

// Claims tab links into Trace.
await page.getByRole('tab', { name: 'Claims' }).click();
await page.getByRole('button', { name: 'Show its evidence in Trace' }).first().click();
const sel = await page.locator('[aria-label="Evidence inspector"]').innerText();
check('a claim opens its evidence path in Trace', /claim/i.test(sel));

// Sources tab.
await page.getByRole('tab', { name: 'Sources and evidence' }).click();
const srcText = await page.locator('[role="tabpanel"]').innerText();
check(
  'Sources tab shows sources and the lineage availability note',
  /Source lineage was not recorded/.test(srcText),
);
if (SHOTS) await page.screenshot({ path: `${SHOTS}/phase8-sources.png`, fullPage: false });

// Challenge tab is workspace-only.
await page.getByRole('tab', { name: 'Challenge' }).click();
const chText = await page.locator('[role="tabpanel"]').innerText();
check(
  'Challenge tab explains it is workspace-only on public reports',
  /private workspace/.test(chText),
);

check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`SUMMARY ${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
