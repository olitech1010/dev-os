#!/usr/bin/env node
'use strict';

// Uses a running app like a person would: opens each route at desktop and phone width, takes
// pictures, reports what is broken and runs declared flows. Nothing is installed from here.
//   node verify.js http://localhost:3000 / /signup --flows flows.json
// Exit 0: nothing found. 1: problems found. 2: no browser, so the app is NOT verified.

const fs = require('fs');
const path = require('path');
const { findPlaywright, slug, shoot } = require('../../design-research/scripts/browser.js');

const WIDTHS = {
  desktop: { viewport: { width: 1280, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
};
const TEST_EMAIL = /@([a-z0-9-]+\.)*(example\.(com|org|net)|test|example|invalid|localhost)$/i;
const TEST_PASSWORD = /^$|^devos123$|^(test|wrong)[\w!.-]*$/i;
const UNSAFE_LINK = /log-?out|sign-?out|delete|remove|destroy|unsubscribe|cancel/i;
const STEPS = ['fill', 'select', 'check', 'click', 'expect', 'url'];

const isLocal = (url) => {
  let u;
  try { u = new URL(url); } catch (e) { return false; }
  if (!/^(https?|wss?):$/.test(u.protocol)) return /^(data|blob|about):$/.test(u.protocol);
  const h = u.hostname.toLowerCase();
  return h === 'localhost' || h === '[::1]' || h === '0.0.0.0' || /^127(\.\d{1,3}){3}$/.test(h) || /\.(localhost|test)$/.test(h);
};

const die = (message) => { console.error(`[ FAIL ] ${message}`); process.exit(1); };

function args(argv) {
  const o = { routes: [], out: 'verify-shots', widths: ['desktop', 'phone'], allowWrite: [], flows: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => argv[++i] || die(`${a} needs a value`);
    if (a === '--flows') o.flowsFile = value();
    else if (a === '--out') o.out = value();
    else if (a === '--widths') o.widths = value().split(',');
    else if (a === '--allow-write') o.allowWrite.push(value());
    else if (a === '--allow-remote') o.allowRemote = true;
    else if (a === '--no-browser') o.noBrowser = true;
    else if (a.startsWith('--')) die(`Unknown option ${a}`);
    else if (!o.base) o.base = a;
    else o.routes.push(a);
  }
  if (!o.base || !/^https?:\/\//.test(o.base)) die('Usage: verify.js <http://localhost:port> [/route ...] [--flows file.json] [--out dir] [--widths desktop,phone]');
  if (o.widths.some((w) => !WIDTHS[w])) die('--widths takes desktop, phone or both');
  if (o.flowsFile) {
    try { o.flows = JSON.parse(fs.readFileSync(o.flowsFile, 'utf8')).flows; } catch (e) { die(`Cannot read ${o.flowsFile}: ${e.message}`); }
    if (!Array.isArray(o.flows) || !o.flows.length) die(`${o.flowsFile} needs a "flows" list`);
    for (const f of o.flows) {
      if (!f.name || !Array.isArray(f.steps)) die('Every flow needs a "name" and "steps"');
      for (const s of f.steps) if (!STEPS.some((k) => k in s)) die(`Flow "${f.name}": unknown step ${JSON.stringify(s)} (use ${STEPS.join(', ')})`);
      for (const s of f.steps) {
        const v = String(s.value === undefined ? '' : s.value);
        if ('fill' in s && /\S@\S+\.\S/.test(v) && !TEST_EMAIL.test(v)) die(`Flow "${f.name}": use a test address such as ama@example.com, never a real one`);
      }
    }
  }
  const at = (route) => { try { return new URL(route, o.base).href; } catch (e) { return die(`Not a route: ${route}`); } };
  o.urls = (o.routes.length ? o.routes : ['/']).map(at);
  const all = [o.base, ...o.urls, ...o.flows.map((f) => at(f.route || '/'))];
  if (all.some((u) => !isLocal(u))) {
    if (!o.allowRemote) die('Only local addresses are checked (localhost, 127.x, *.test). Look-only checks of another host need --allow-remote.');
    if (o.flows.length) die('Flows are never run against a host that is not local: they submit forms.');
  }
  return o;
}

function reporter() {
  const problems = [];
  const warnings = [];
  const add = (list) => (where, text) => { if (!list.some((p) => p.where === where && p.text === text)) list.push({ where, text }); };
  return { problems, warnings, fail: add(problems), warn: add(warnings) };
}

/** Without a browser: status codes, links and images over plain HTTP. Never a pass. */
async function httpOnly(o, r) {
  const get = (url) => fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20000) });
  const seen = new Set();
  for (const url of o.urls) {
    let res;
    try { res = await get(url); } catch (e) { r.fail(url, 'did not answer'); continue; }
    if (res.status >= 400) { r.fail(url, `answers ${res.status}`); continue; }
    const html = await res.text();
    for (const m of html.matchAll(/<(?:a|img|script|link)\b[^>]*?\s(?:href|src)\s*=\s*["']([^"'#]+)["']/gi)) {
      let target;
      try { target = new URL(m[1], res.url); } catch (e) { continue; }
      if (target.origin !== new URL(o.base).origin || UNSAFE_LINK.test(target.pathname) || /favicon/.test(target.pathname) || seen.has(target.href) || seen.size >= 60) continue;
      seen.add(target.href);
      try { const t = await get(target.href); if (t.status >= 400) r.fail(url, `broken link or file: ${target.pathname} answers ${t.status}`); await t.arrayBuffer(); } catch (e) { r.fail(url, `broken link or file: ${target.pathname} did not answer`); }
    }
  }
}

function watch(page, where, o, r, allowed = []) {
  page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) r.fail(where, `console error: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => r.fail(where, `uncaught error: ${e.message.slice(0, 200)}`));
  page.on('requestfailed', (q) => {
    const why = (q.failure() || {}).errorText || '';
    if (!/ERR_ABORTED|BLOCKED_BY_CLIENT/.test(why)) r.fail(where, `request failed: ${q.method()} ${q.url().slice(0, 150)} (${why})`);
  });
  page.on('response', (res) => {
    const status = res.status();
    if (status >= 400 && !allowed.includes(status) && !/\/favicon\.ico$/.test(res.url())) r.fail(where, `request failed: ${res.request().method()} ${res.url().slice(0, 150)} answers ${status}`);
  });
}

async function context(browser, width, o, r, where) {
  const ctx = await browser.newContext({ ...WIDTHS[width], serviceWorkers: 'block' });
  ctx.setDefaultTimeout(8000);
  // Nothing is written to a host outside this machine unless the human named it as a test backend.
  await ctx.route('**/*', (route) => {
    const q = route.request();
    if (/^(GET|HEAD|OPTIONS)$/.test(q.method()) || isLocal(q.url()) || o.allowWrite.includes(new URL(q.url()).hostname)) return route.continue();
    r.warn(where, `blocked ${q.method()} to ${new URL(q.url()).hostname}: not local (--allow-write <host> only for a test backend)`);
    return route.abort('blockedbyclient');
  });
  return ctx;
}

async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
  const height = Math.min(await page.evaluate(() => document.documentElement.scrollHeight), 8000);
  for (let y = 0; y < height; y += 600) { await page.evaluate((v) => scrollTo({ top: v, behavior: 'instant' }), y); await page.waitForTimeout(60); }
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForTimeout(300);
}

async function visit(browser, url, width, o, r, links, shots) {
  const route = new URL(url).pathname + new URL(url).search;
  const where = `${route} [${width}]`;
  const ctx = await context(browser, width, o, r, where);
  const page = await ctx.newPage();
  watch(page, where, o, r);
  try {
    const res = await page.goto(url, { waitUntil: 'load', timeout: 30000 });
    if (res && res.status() >= 400) r.fail(where, `page answers ${res.status()}`);
    await settle(page);
    const seen = await page.evaluate(() => {
      const wide = document.documentElement.scrollWidth;
      const name = (e) => `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}${typeof e.className === 'string' && e.className.trim() ? `.${e.className.trim().split(/\s+/)[0]}` : ''}`;
      return {
        wide,
        culprits: [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 2).slice(0, 3).map(name),
        viewport: !!document.querySelector('meta[name=viewport]'),
        blank: !document.body.innerText.trim() && !document.querySelector('img, svg, canvas, video, iframe, input, button'),
        images: [...document.images].filter((i) => i.getAttribute('src') !== null && i.complete && !i.naturalWidth).map((i) => i.getAttribute('src') || '(empty src)'),
        noAlt: [...document.images].filter((i) => !i.hasAttribute('alt')).length,
        dead: [...document.querySelectorAll('a')].filter((a) => ['', '#', 'javascript:void(0)'].includes(a.getAttribute('href'))).map((a) => a.innerText.trim() || '(no text)'),
        links: [...document.querySelectorAll('a[href]')].map((a) => a.href)
      };
    });
    const limit = WIDTHS[width].viewport.width;
    if (seen.wide > limit + 2) r.fail(where, `scrolls sideways: ${seen.wide}px wide on a ${limit}px screen (${seen.culprits.join(', ') || 'no single element found'})`);
    if (width === 'phone' && !seen.viewport) r.fail(where, 'no viewport meta tag, so phones show a shrunken desktop page');
    if (seen.blank) r.fail(where, 'the page is blank');
    for (const src of seen.images) r.fail(where, `broken image: ${src.slice(0, 150)}`);
    if (seen.noAlt) r.warn(where, `${seen.noAlt} image(s) without alt text`);
    for (const text of seen.dead) r.warn(where, `link that goes nowhere: ${text.slice(0, 60)}`);
    for (const link of seen.links) {
      const target = new URL(link);
      target.hash = '';
      if (target.origin === new URL(o.base).origin && !UNSAFE_LINK.test(target.pathname) && !links.has(target.href)) links.set(target.href, route);
    }
    const file = path.join(o.out, `${slug(route === '/' ? 'home' : route)}-${width}.jpg`);
    fs.writeFileSync(file, await shoot(page, { maxHeight: 4000 }));
    shots.push(file);
  } catch (e) {
    r.fail(where, `could not be opened: ${e.message.split('\n')[0]}`);
  }
  await ctx.close();
}

async function find(page, target, click) {
  if (/^[#.[]|^(input|button|select|textarea|a|form)[#.[]/.test(target)) return page.locator(target).first();
  const tries = click
    ? [page.getByRole('button', { name: target }), page.getByRole('link', { name: target }), page.getByText(target)]
    : [page.getByLabel(target), page.getByPlaceholder(target), page.locator(`[name=${JSON.stringify(target)}]`)];
  for (let i = 0; i < 20; i++) {
    for (const t of tries) if (await t.first().isVisible().catch(() => false)) return t.first();
    await page.waitForTimeout(200);
  }
  throw new Error(`nothing on the page is called "${target}"`);
}

async function runFlow(browser, flow, o, r, shots) {
  const width = flow.width === 'phone' ? 'phone' : 'desktop';
  const where = `flow "${flow.name}"`;
  const ctx = await context(browser, width, o, r, where);
  const page = await ctx.newPage();
  watch(page, where, o, r, flow.allowStatus || []);
  let n = 0;
  try {
    await page.goto(new URL(flow.route || '/', o.base).href, { waitUntil: 'load', timeout: 30000 });
    for (const step of flow.steps) {
      n++;
      await page.waitForLoadState('load').catch(() => {});
      if (!isLocal(page.url())) throw new Error(`the app left this machine (${new URL(page.url()).hostname}), so the flow stopped there`);
      if ('fill' in step) {
        const field = await find(page, step.fill);
        const secret = await field.evaluate((e) => e.type === 'password' || /passw/i.test(`${e.name} ${e.id} ${e.autocomplete}`));
        if (secret && !TEST_PASSWORD.test(String(step.value))) throw new Error('passwords in a flow are devos123, or start with "test" or "wrong": never a real one');
        await field.fill(String(step.value));
      } else if ('select' in step) await (await find(page, step.select)).selectOption(String(step.value));
      else if ('check' in step) await (await find(page, step.check)).check();
      else if ('click' in step) {
        await (await find(page, step.click, true)).click();
        await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
      } else if ('expect' in step) {
        await page.getByText(step.expect).filter({ visible: true }).first().waitFor();
      } else await page.waitForURL((u) => u.href.includes(step.url));
    }
    if (!flow.steps.some((s) => 'expect' in s || 'url' in s)) r.warn(where, 'has no "expect" or "url" step, so it proves nothing');
  } catch (e) {
    r.fail(where, `stopped at step ${n} ${JSON.stringify(flow.steps[n - 1] || {})}: ${e.message.split('\n')[0]}`);
  }
  try {
    const file = path.join(o.out, `flow-${slug(flow.name)}-${width}.jpg`);
    fs.writeFileSync(file, await shoot(page, { maxHeight: 4000 }));
    shots.push(file);
  } catch (e) { r.warn(where, 'no screenshot could be taken'); }
  await ctx.close();
}

async function launch(o) {
  const playwright = o.noBrowser ? null : findPlaywright();
  if (!playwright) return null;
  const remote = !isLocal(o.base) && process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {};
  for (const extra of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) {
    try { return await playwright.chromium.launch({ ...remote, ...extra }); } catch (e) { /* next */ }
  }
  return null;
}

function ignore(out) {
  // Screenshots of a running app can show data, so they stay out of git.
  const rel = path.relative(process.cwd(), path.resolve(out)).split(path.sep).join('/');
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return;
  const file = path.join(process.cwd(), '.gitignore');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (!text.split(/\r?\n/).some((l) => l.replace(/^\/|\/$/g, '') === rel)) fs.writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${rel}/\n`);
}

function print(r) {
  for (const p of r.problems) console.log(`[ FAIL ] ${p.where}: ${p.text}`);
  for (const w of r.warnings) console.log(`[ WARN ] ${w.where}: ${w.text}`);
}

async function main() {
  const o = args(process.argv.slice(2));
  try { await fetch(o.base, { redirect: 'manual', signal: AbortSignal.timeout(30000) }); } catch (e) { die(`Nothing answers at ${o.base}. Start the app first, then run this again.`); }
  const r = reporter();
  const browser = await launch(o);
  if (!browser) {
    await httpOnly(o, r);
    print(r);
    console.log([`[ WARN ] NOT VERIFIED: no browser here. Only status codes, links and files were checked (${r.problems.length} problem(s)).`,
      '         Do not say the work is done. Ask the human to do this and tell you what they see:',
      ...o.urls.map((u) => `         - open ${u} on a computer and on a phone width: layout, pictures, no sideways scroll, no console errors`),
      ...o.flows.map((f) => `         - ${f.name}: at ${f.route || '/'} ${f.steps.map((s) => JSON.stringify(s)).join(', ')}`),
      '         To check it from here instead, the human may approve: npm install --save-dev playwright && npx playwright install chromium'].join('\n'));
    process.exit(r.problems.length ? 1 : 2);
  }
  fs.mkdirSync(o.out, { recursive: true });
  ignore(o.out);
  const links = new Map();
  const shots = [];
  for (const url of o.urls) for (const width of o.widths) await visit(browser, url, width, o, r, links, shots);
  const request = await browser.newContext();
  const visited = new Set(o.urls);
  for (const [link, from] of [...links].slice(0, 60)) {
    if (visited.has(link)) continue;
    try {
      const res = await request.request.get(link, { timeout: 20000 });
      if (res.status() >= 400) r.fail(from, `broken link: ${new URL(link).pathname} answers ${res.status()}`);
    } catch (e) { r.fail(from, `broken link: ${new URL(link).pathname} did not answer`); }
  }
  await request.close();
  for (const flow of o.flows) await runFlow(browser, flow, o, r, shots);
  await browser.close();
  fs.writeFileSync(path.join(o.out, 'report.json'), JSON.stringify({ base: o.base, problems: r.problems, warnings: r.warnings, screenshots: shots }, null, 2));
  print(r);
  console.log(`\nScreenshots. OPEN AND LOOK AT EVERY ONE before saying the work is done:\n${shots.map((s) => `  ${path.resolve(s)}`).join('\n')}`);
  console.log(r.problems.length ? `\n[ FAIL ] ${r.problems.length} problem(s). Fix them and run this again.` : `\n[ OK ] No mechanical problems in ${o.urls.length} route(s) and ${o.flows.length} flow(s). The pictures still need your eyes.`);
  process.exitCode = r.problems.length ? 1 : 0;
}

if (require.main === module) main().catch((e) => die(e.message));
module.exports = { isLocal };
