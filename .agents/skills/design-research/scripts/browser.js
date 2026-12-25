'use strict';

// Shared by references.js and check.js. Playwright is about 10 MB plus a browser, so it is looked
// for and never installed from here: that is a dependency a person has to approve.

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function findPlaywright() {
  const roots = [process.cwd(), __dirname];
  try { roots.push(path.dirname(execFileSync('npm', ['root', '-g'], { encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'ignore'] }).trim())); } catch (e) { /* no npm */ }
  for (const name of ['playwright', 'playwright-core', '@playwright/test']) {
    try { return require(require.resolve(name, { paths: roots })); } catch (e) { /* next */ }
  }
  return null;
}

async function open({ local = false } = {}) {
  const playwright = findPlaywright();
  if (!playwright) {
    console.error(['[ FAIL ] Playwright was not found, so pages cannot be opened from here.',
      '         Ask the human which they prefer:',
      '         1. npm install --save-dev playwright && npx playwright install chromium   (about 300 MB with the browser)',
      '         2. the agent-browser skill, or the browser built into this agent, saving screenshots to design-refs/',
      '         3. they drop screenshots or links into design-refs/input/ themselves'].join('\n'));
    process.exit(2);
  }
  const options = process.env.HTTPS_PROXY && !local ? { proxy: { server: process.env.HTTPS_PROXY } } : {};
  let failure;
  // The bundled browser first, then one the person already has.
  for (const extra of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) {
    try { return { browser: await playwright.chromium.launch({ ...options, ...extra }), devices: playwright.devices }; } catch (e) { failure = failure || e; }
  }
  console.error(`[ FAIL ] No browser could be started: ${failure.message.split('\n')[0]}\n         Run: npx playwright install chromium`);
  process.exit(2);
}

const slug = (s) => String(s).toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'page';

const CHALLENGE_TITLE = /^(just a moment|attention required|access denied|are you a robot|robot check|security check|vercel security checkpoint)/i;
const CHALLENGE_TEXT = /unusual traffic|are you a robot|verify (?:that )?you(?:'| a)re (?:a )?human|captcha|checking your browser/i;

/** Why a page shows a wall instead of its content, or null. Walls are reported, never worked around. */
async function wall(page, response) {
  const status = response ? response.status() : 0;
  if (status === 401 || status === 403 || status === 429) return `refused (${status})`;
  if (status >= 400) return `error ${status}`;
  const title = await page.title();
  const body = await page.evaluate(() => (document.body ? document.body.innerText : ''));
  // A long page that merely mentions a captcha is content. A challenge page says little else.
  if (/\/sorry\/index/.test(page.url()) || CHALLENGE_TITLE.test(title.trim()) || (body.trim().length < 800 && CHALLENGE_TEXT.test(`${title} ${body}`))) return 'robot check';
  if (/before you continue to google|consent\.google/i.test(`${page.url()} ${title} ${body.slice(0, 1000)}`)) return 'consent page';
  return null;
}

async function settle(page) {
  await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const height = Math.min(await page.evaluate(() => document.documentElement.scrollHeight), 12000);
  for (let y = 0; y < height; y += 700) { await page.evaluate((v) => scrollTo({ top: v, behavior: 'instant' }), y); await page.waitForTimeout(100); }
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  // Fonts, and the pictures on the first screen. A slow site gets 8 seconds, not for ever.
  await page.evaluate(() => Promise.race([
    Promise.all([document.fonts.ready, ...[...document.images].filter((i) => !i.complete && i.getBoundingClientRect().top < innerHeight)
      .map((i) => new Promise((done) => { i.addEventListener('load', done); i.addEventListener('error', done); }))]),
    new Promise((done) => { setTimeout(done, 8000); })
  ]));
  await page.waitForTimeout(600);
}

/**
 * Close newsletter and cookie layers so the design can be seen. Never accepts anything, and leaves
 * alone whatever holds a password field or a robot check: a login or a challenge stays a wall.
 * Returns true when something was closed or hidden.
 */
async function dismissOverlays(page) {
  await page.keyboard.press('Escape').catch(() => {});
  const act = () => page.evaluate(() => {
    const seen = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; };
    const guarded = (e) => e.querySelector('input[type=password], iframe[src*="captcha"], iframe[src*="challenge"], [class*="captcha"]');
    const about = /cookie|consent|newsletter|subscribe|sign ?up (?:for|to)|join (?:our|the)|\d+ ?% off|discount|your (?:first )?(?:order|visit)|privacy|gdpr|don.t miss|stay in the (?:loop|know)|in the right place|(?:select|choose) (?:a|your) (?:store|country|region)/i;
    const layers = [...document.querySelectorAll('body *')].filter((e) => {
      const s = getComputedStyle(e);
      const dialog = e.matches('dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]');
      if (!(dialog || s.position === 'fixed' || s.position === 'sticky') || !seen(e) || guarded(e)) return false;
      const r = e.getBoundingClientRect();
      const share = (Math.min(r.width, innerWidth) * Math.min(r.height, innerHeight)) / (innerWidth * innerHeight);
      const named = `${e.id} ${e.getAttribute('class') || ''} ${e.getAttribute('aria-label') || ''}`;
      // A navigation bar is fixed too, so a layer must say what it is, or cover most of the screen with nothing in it.
      return about.test(`${named} ${(e.innerText || '').slice(0, 600)}`) ? share > 0.04 || dialog : share > 0.9 && !(e.innerText || '').trim() && s.position === 'fixed' && s.backgroundColor !== 'rgba(0, 0, 0, 0)' && !e.querySelector('img, video, canvas');
    }).filter((e) => !e.querySelector('h1, main, nav'));
    let changed = 0;
    for (const layer of layers) {
      const control = [...layer.querySelectorAll('button, [role=button], a[href="#"], [aria-label]')].find((b) => seen(b) && /^(reject( all)?|decline( all)?|no,? thanks?.*|not now|maybe later|close|dismiss|only (necessary|essential).*|[x×\u2715\u2716])$/i.test(`${(b.innerText || '').trim() || b.getAttribute('aria-label') || ''}`.trim()));
      if (control) { control.click(); changed++; }
    }
    return { changed, layers: layers.length };
  });
  const first = await act().catch(() => ({ changed: 0, layers: 0 }));
  if (!first.layers) return false;
  await page.waitForTimeout(500);
  // Whatever is still in the way is hidden, not agreed to.
  const hidden = await page.evaluate(() => {
    const about = /cookie|consent|newsletter|subscribe|sign ?up (?:for|to)|join (?:our|the)|\d+ ?% off|discount|gdpr|in the right place|(?:select|choose) (?:a|your) (?:store|country|region)/i;
    let n = 0;
    for (const e of document.querySelectorAll('body *')) {
      const s = getComputedStyle(e);
      if (s.position !== 'fixed' && !e.matches('dialog[open], [role=dialog], [aria-modal=true]')) continue;
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height || s.display === 'none' || s.visibility === 'hidden') continue;
      if (e.querySelector('h1, main, nav, input[type=password], iframe[src*="captcha"], iframe[src*="challenge"]')) continue;
      const text = `${e.id} ${e.getAttribute('class') || ''} ${(e.innerText || '').slice(0, 600)}`;
      const backdrop = !(e.innerText || '').trim() && r.width >= innerWidth * 0.95 && r.height >= innerHeight * 0.95 && s.backgroundColor !== 'rgba(0, 0, 0, 0)' && !e.querySelector('img, video, canvas');
      if (about.test(text) || backdrop) { e.style.setProperty('display', 'none', 'important'); n++; }
    }
    if (n) for (const e of [document.documentElement, document.body]) e.style.setProperty('overflow', 'visible', 'important');
    return n;
  }).catch(() => 0);
  return first.changed + hidden > 0;
}

/** A JPEG at CSS size, so a phone shot is 390 wide and a long page stays readable and small. */
async function shoot(page, { maxHeight } = {}) {
  const options = { type: 'jpeg', quality: 80, scale: 'css' };
  if (maxHeight) {
    const size = await page.evaluate(() => ({ w: innerWidth, h: document.documentElement.scrollHeight }));
    if (size.h > maxHeight) return page.screenshot({ ...options, fullPage: true, clip: { x: 0, y: 0, width: size.w, height: maxHeight } });
    return page.screenshot({ ...options, fullPage: true });
  }
  return page.screenshot(options);
}

/** True when nearly every pixel of a screenshot is one colour: the page had not painted. */
async function isBlank(context, jpeg) {
  const page = await context.newPage();
  try {
    return await page.evaluate(async (data) => {
      const img = new Image();
      img.src = data;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = 120; canvas.height = 90;
      const g = canvas.getContext('2d');
      g.drawImage(img, 0, 0, 120, 90);
      const px = g.getImageData(0, 0, 120, 90).data;
      const counts = new Map();
      for (let i = 0; i < px.length; i += 4) { const k = `${px[i] >> 4},${px[i + 1] >> 4},${px[i + 2] >> 4}`; counts.set(k, (counts.get(k) || 0) + 1); }
      return Math.max(...counts.values()) / (px.length / 4) > 0.985;
    }, `data:image/jpeg;base64,${jpeg.toString('base64')}`);
  } catch (e) { return false; } finally { await page.close(); }
}

function ignoreRefs(root) {
  // Other people's screenshots must never reach a repository.
  const file = path.join(root, '.gitignore');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (!/^\/?design-refs\/?\s*$/m.test(text)) fs.writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}\n# Design references: other people's work, for looking at only\ndesign-refs/\n`);
}

module.exports = { open, findPlaywright, slug, wall, settle, dismissOverlays, isBlank, shoot, ignoreRefs };
