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

/** Why a page shows a wall instead of its content, or null. Walls are reported, never worked around. */
async function wall(page, response) {
  const status = response ? response.status() : 0;
  if (status === 401 || status === 403 || status === 429) return `refused (${status})`;
  if (status >= 400) return `error ${status}`;
  const text = `${page.url()} ${await page.title()} ${(await page.evaluate(() => (document.body ? document.body.innerText : ''))).slice(0, 3000)}`;
  if (/unusual traffic|are you a robot|verify (?:that )?you(?:'| a)re (?:a )?human|captcha|just a moment\.\.\.|\/sorry\/index|checking your browser/i.test(text)) return 'robot check';
  if (/before you continue to google|consent\.google/i.test(text)) return 'consent page';
  return null;
}

async function settle(page) {
  await page.waitForTimeout(1500);
  const height = Math.min(await page.evaluate(() => document.documentElement.scrollHeight), 12000);
  for (let y = 0; y < height; y += 700) { await page.evaluate((v) => scrollTo({ top: v, behavior: 'instant' }), y); await page.waitForTimeout(100); }
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForTimeout(600);
}

function ignoreRefs(root) {
  // Other people's screenshots must never reach a repository.
  const file = path.join(root, '.gitignore');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (!/^\/?design-refs\/?\s*$/m.test(text)) fs.writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}\n# Design references: other people's work, for looking at only\ndesign-refs/\n`);
}

module.exports = { open, slug, wall, settle, ignoreRefs };
