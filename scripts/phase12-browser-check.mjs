// Phase 12 browser check of the landing page and workspace shell (desktop and mobile, motion,
// reduced motion, navigation, overflow). Requires playwright-core (scratch install) and a local
// Chrome. Start the production server first with no database or provider keys:
//   (cd apps/web) DATABASE_URL=postgresql://none:none@127.0.0.1:1/none npx next start -p 3007
//   CHROME_PATH=<chrome.exe> [SHOTS_DIR=<dir>] node scripts/phase12-browser-check.mjs
// No AI, search or database call is made.
/* global console, process, document, window, getComputedStyle */
import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL ?? 'http://localhost:3007';
const SHOTS = process.env.SHOTS_DIR;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
};
const overflow = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });

// Desktop ------------------------------------------------------------------------
{
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  check(
    'hero headline',
    await page.getByRole('heading', { name: 'Truth is rarely the whole story.' }).isVisible(),
  );
  check(
    'Open Workspace CTA links to /workspace',
    (await page.locator('.hero-actions a').first().getAttribute('href')) === '/workspace',
  );
  check(
    'stage is animated on desktop',
    (await page.locator('.mi-stage.is-animated').count()) === 1,
  );
  const caption = () => page.locator('.mi-stage-caption strong').innerText();
  const first = await caption();
  await page.waitForTimeout(5600);
  const later = await caption();
  check('deconstruction sequence advances', first !== later, `${first} -> ${later}`);
  check('illustrative label is visible', await page.getByText('Illustrative sequence').isVisible());
  const box = await page.locator('.mi-stage').boundingBox();
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.2);
  await page.waitForTimeout(150);
  const px = await page.locator('.mi-stage').evaluate((el) => el.style.getPropertyValue('--px'));
  check('mouse parallax updates the stage', Number(px) > 0.2, `--px=${px}`);
  const transform = await page
    .locator('.mi-scene')
    .evaluate((el) => getComputedStyle(el).transform);
  check('scene renders in 3D', transform.startsWith('matrix3d'), transform.slice(0, 30));
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/p12-desktop-hero.png` });
  check('no horizontal overflow (desktop)', (await overflow(page)) <= 0);

  await page.getByRole('button', { name: 'Methodology' }).first().click();
  await page.waitForTimeout(1200);
  const inView = await page.locator('#differentiation').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.top < window.innerHeight && r.bottom > 0;
  });
  check('header navigation scrolls to its section', inView);
  check('stage pauses offscreen', (await page.locator('.mi-stage.is-paused').count()) === 1);

  await page.locator('#capabilities').scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  // Cards reveal as they enter the viewport; scroll through to the last one.
  await page.locator('.mi-bento-card').last().scrollIntoViewIfNeeded();
  await page.waitForTimeout(900);
  await page.locator('#capabilities').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const revealed = await page.locator('.mi-bento-card.is-revealed').count();
  check('all seven capability cards reveal', revealed === 7, `${revealed}`);
  const links = await page
    .locator('.mi-bento-link')
    .evaluateAll((as) => as.map((a) => a.getAttribute('href')));
  check(
    'capability links go to #workspace or /workspace',
    links.every((h) => h === '#workspace' || h === '/workspace'),
  );
  const card = page.locator('.mi-bento-card').nth(1);
  await card.scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  const cb = await card.boundingBox();
  await page.mouse.move(cb.x + cb.width * 0.8, cb.y + cb.height * 0.3);
  await page.waitForTimeout(150);
  const ry = await card.evaluate((el) => el.style.getPropertyValue('--ry'));
  check('card tilt follows the cursor', parseFloat(ry) > 0, ry);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/p12-desktop-bento.png` });

  // Keyboard: Tab reaches the skip-free header CTA and focus is visible.
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  let focusedCta = false;
  for (let i = 0; i < 12 && !focusedCta; i++) {
    await page.keyboard.press('Tab');
    focusedCta = await page.evaluate(
      () => document.activeElement?.textContent?.includes('Open Workspace') ?? false,
    );
  }
  check('keyboard reaches Open Workspace', focusedCta);

  // Existing investigation form and demo access remain.
  check('investigation form is present', (await page.locator('#claim-text-input').count()) === 1);
  await page.goto(`${BASE}/?demo=d0000001-0000-4000-8000-000000000001`, {
    waitUntil: 'networkidle',
  });
  await page.getByRole('tablist', { name: 'Report views' }).waitFor({ timeout: 15000 });
  check('sample report opens', true);
  check('no console errors (desktop)', errors.length === 0, errors.slice(0, 2).join(' | '));

  await page.goto(`${BASE}/workspace`, { waitUntil: 'networkidle' });
  check(
    'workspace page uses the shared header',
    (await page.locator('.mi-app .site-header').count()) === 1,
  );
  check('no horizontal overflow (workspace)', (await overflow(page)) <= 0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/p12-workspace.png` });
  await page.close();
}

// Reduced motion -----------------------------------------------------------------
{
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  check(
    'reduced motion: stage is static',
    (await page.locator('.mi-stage.is-animated').count()) === 0,
  );
  const a = await page.locator('.mi-stage-caption strong').innerText();
  await page.waitForTimeout(3000);
  const b = await page.locator('.mi-stage-caption strong').innerText();
  check('reduced motion: final composition, no sequence', a === 'Evidence report' && a === b, a);
  const reportOpacity = await page
    .locator('.mi-card-report')
    .evaluate((el) => getComputedStyle(el).opacity);
  check('reduced motion: evidence report is visible', reportOpacity === '1');
  check(
    'reduced motion: cards visible without reveal',
    (await page.locator('.mi-bento-card.is-revealed').count()) === 7,
  );
  await ctx.close();
}

// Mobile -----------------------------------------------------------------------------
{
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  check(
    'no horizontal overflow (mobile)',
    (await overflow(page)) <= 0,
    `${await overflow(page)}px`,
  );
  const flat = await page.locator('.mi-scene').evaluate((el) => getComputedStyle(el).transform);
  check('mobile: flat stage (no 3D)', flat === 'none', flat.slice(0, 20));
  await page.getByRole('button', { name: 'Open Navigation Menu' }).click();
  check(
    'mobile menu opens with Workspace link',
    await page.locator('#mobile-nav a[href="/workspace"]').isVisible(),
  );
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/p12-mobile.png`, fullPage: false });
  await page.goto(`${BASE}/workspace`, { waitUntil: 'networkidle' });
  check('no horizontal overflow (mobile workspace)', (await overflow(page)) <= 0);
  await ctx.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`SUMMARY ${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
