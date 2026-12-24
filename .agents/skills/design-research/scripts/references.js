#!/usr/bin/env node
'use strict';

// Collect real designs to look at.
//
//   node references.js find "barber booking app dashboard" [--sources pinterest,dribbble] [--limit 6]
//   node references.js capture https://example.com https://other.example [--tokens-only]
//
// find     opens the public search page of each gallery and saves the pictures it shows
// capture  screenshots live sites on desktop and phone, and measures their colours, type and spacing
//
// Everything goes to design-refs/ (ignored by git), with an index in design-refs/index.json.

const fs = require('fs');
const path = require('path');
const { open, slug, wall, settle, ignoreRefs } = require('./browser.js');

const SOURCES = {
  pinterest: (q) => `https://www.pinterest.com/search/pins/?q=${q}`,
  dribbble: (q) => `https://dribbble.com/search/${q}`,
  google: (q) => `https://www.google.com/search?udm=2&q=${q}`,
  bing: (q) => `https://www.bing.com/images/search?q=${q}`,
  behance: (q) => `https://www.behance.net/search/projects?search=${q}`,
  awwwards: (q) => `https://www.awwwards.com/websites/?text=${q}`,
  landbook: (q) => `https://land-book.com/?search=${q}`,
  lapa: (q) => `https://www.lapa.ninja/search/?q=${q}`
};
const OUT = path.join(process.cwd(), 'design-refs');
const INDEX = path.join(OUT, 'index.json');

const loadIndex = () => { try { return JSON.parse(fs.readFileSync(INDEX, 'utf8')); } catch (e) { return { references: [], failed: [] }; } };
function save(index) {
  const seen = new Map(index.references.map((r) => [r.id, r]));
  index.references = [...seen.values()];
  fs.writeFileSync(INDEX, `${JSON.stringify(index, null, 2)}\n`);
}

async function find(query, { sources, limit }) {
  const { browser } = await open();
  const index = loadIndex();
  await Promise.all(sources.map(async (source) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
    // The pictures the page itself loads, so a cookie notice lying over them does not matter.
    const loaded = new Map();
    page.on('response', async (r) => {
      const type = /^image\/(png|jpeg|webp|gif)/.exec(r.headers()['content-type'] || '');
      if (type) { try { loaded.set(r.url(), { ext: type[1] === 'jpeg' ? 'jpg' : type[1], body: await r.body() }); } catch (e) { /* page closed */ } }
    });
    const fail = (reason) => { index.failed.push({ source, query, reason }); console.log(`[ WARN ] ${source}: ${reason}`); };
    try {
      const response = await page.goto(SOURCES[source](encodeURIComponent(query)), { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(3500);
      const blocked = await wall(page, response);
      if (blocked) { fail(blocked); return; }
      await page.mouse.wheel(0, 900);
      await page.waitForTimeout(1500);
      const pictures = await page.$$('img');
      let n = 0;
      for (const img of pictures) {
        if (n >= limit) break;
        const info = await img.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const a = el.closest('a');
          return { src: el.currentSrc, w: r.width, h: r.height, alt: el.alt || '', link: a ? a.href : '', loaded: el.complete && el.naturalWidth > 0 };
        });
        if (!info.loaded || info.w < 180 || info.h < 120) continue;
        const id = `${source}-${slug(query).slice(0, 30)}-${n + 1}`;
        const picture = loaded.get(info.src);
        if (!picture) continue;
        const file = `gallery/${id}.${picture.ext}`;
        fs.mkdirSync(path.join(OUT, 'gallery'), { recursive: true });
        fs.writeFileSync(path.join(OUT, file), picture.body);
        index.references.push({ id, kind: 'gallery', source, query, title: info.alt.slice(0, 160), url: info.link || page.url(), files: { picture: file } });
        n++;
      }
      if (n) console.log(`[ OK ] ${source}: ${n} picture(s)`);
      else fail('no pictures on the page');
    } catch (e) {
      fail(e.message.split('\n')[0].slice(0, 160));
    } finally { await page.close(); }
  }));
  await browser.close();
  save(index);
}

// Runs in the page: what the design is made of, weighted by how much of the page shows it.
function measure() {
  const add = (map, key, n) => { if (key) map[key] = (map[key] || 0) + n; };
  const hex = (c) => {
    const m = /rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/.exec(c);
    if (!m || (m[4] !== undefined && Number(m[4]) < 0.5)) return null;
    return `#${[1, 2, 3].map((i) => Number(m[i]).toString(16).padStart(2, '0')).join('')}`;
  };
  const seen = { backgrounds: {}, text: {}, actions: {}, fonts: {}, sizes: {}, radii: {}, shadows: {}, gaps: {}, headings: {} };
  const page = document.documentElement.scrollWidth * document.documentElement.scrollHeight;
  [...document.querySelectorAll('body, body *')].slice(0, 6000).forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden' || s.display === 'none') return;
    add(seen.backgrounds, hex(s.backgroundColor), (r.width * r.height) / page);
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join('').length;
    if (own) {
      add(seen.text, hex(s.color), own);
      add(seen.fonts, `${s.fontFamily.split(',')[0].replace(/["']/g, '').trim()} ${s.fontWeight}`, own);
      add(seen.sizes, s.fontSize, own);
      if (/^H[1-3]$/.test(el.tagName)) add(seen.headings, `${el.tagName.toLowerCase()} ${s.fontSize}/${s.lineHeight} ${s.fontWeight} ${s.letterSpacing}`, 1);
    }
    if (el.matches('button, [role=button], a[class*=btn], a[class*=button], input[type=submit]')) {
      const b = hex(s.backgroundColor);
      if (b) add(seen.actions, `${b} on-text ${hex(s.color)} radius ${s.borderRadius} padding ${s.padding}`, 1);
    }
    if (s.borderRadius !== '0px') add(seen.radii, s.borderRadius, 1);
    if (s.boxShadow !== 'none') add(seen.shadows, s.boxShadow, 1);
    if (/flex|grid/.test(s.display) && s.gap !== 'normal') add(seen.gaps, s.gap, 1);
  });
  return Object.fromEntries(Object.entries(seen).map(([k, map]) => [k, Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([value, n]) => ({ value, share: Math.round(n * 1000) / 1000 }))]));
}

async function capture(urls, { tokensOnly }) {
  const local = urls.every((u) => /\/\/(localhost|127\.)/.test(u));
  const { browser, devices } = await open({ local });
  const index = loadIndex();
  fs.mkdirSync(path.join(OUT, 'sites'), { recursive: true });
  const one = async (url) => {
    const id = slug(url);
    const ref = { id, kind: 'site', url, files: {} };
    for (const [name, options] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', devices['iPhone 13']]]) {
      if (tokensOnly && name === 'phone') continue;
      const context = await browser.newContext(options);
      const page = await context.newPage();
      try {
        const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        const blocked = await wall(page, response);
        if (blocked) throw new Error(blocked);
        await settle(page);
        if (name === 'desktop') { ref.title = await page.title(); ref.tokens = await page.evaluate(measure); }
        if (!tokensOnly) {
          ref.files[name] = `sites/${id}-${name}.png`;
          ref.files[`${name}Full`] = `sites/${id}-${name}-full.png`;
          await page.screenshot({ path: path.join(OUT, ref.files[name]) });
          await page.screenshot({ path: path.join(OUT, ref.files[`${name}Full`]), fullPage: true });
        }
      } catch (e) {
        const reason = e.message.split('\n')[0].slice(0, 160);
        index.failed.push({ source: url, view: name, reason });
        console.log(`[ WARN ] ${url} (${name}): ${reason}`);
      }
      await context.close();
    }
    if (ref.tokens) { index.references = index.references.filter((r) => r.id !== id).concat(ref); console.log(`[ OK ] ${url}: ${ref.title}`); }
  };
  const queue = [...urls];
  await Promise.all([1, 2, 3].map(async () => { while (queue.length) await one(queue.shift()); }));
  await browser.close();
  save(index);
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name) => { const i = args.indexOf(name); return i === -1 ? null : args.splice(i, 2)[1]; };
  const sources = (option('--sources') || 'pinterest,dribbble,google,bing,behance,awwwards,landbook,lapa').split(',').map((s) => s.trim());
  const limit = Math.min(20, Number(option('--limit')) || 6);
  const flag = args.indexOf('--tokens-only');
  if (flag !== -1) args.splice(flag, 1);
  const [mode, ...rest] = args;
  const unknown = sources.filter((s) => !SOURCES[s]);
  if (unknown.length) { console.error(`[ FAIL ] Unknown source: ${unknown.join(', ')}. Known: ${Object.keys(SOURCES).join(', ')}`); process.exit(1); }
  if (!['find', 'capture'].includes(mode) || !rest.length || (mode === 'capture' && rest.some((u) => !/^https?:\/\//.test(u)))) {
    console.error('Usage: references.js find "<what it is, plus the screen>" [--sources a,b] [--limit 6]\n       references.js capture https://site [https://site ...]');
    process.exit(1);
  }
  fs.mkdirSync(path.join(OUT, 'input'), { recursive: true });
  ignoreRefs(process.cwd());
  if (mode === 'find') await find(rest.join(' '), { sources, limit });
  else await capture(rest, { tokensOnly: flag !== -1 });
  const index = loadIndex();
  console.log(`\n${index.references.length} reference(s) in design-refs/index.json. Now look at every picture.`);
}

if (require.main === module) main().catch((e) => { console.error(`[ FAIL ] ${e.message}`); process.exit(1); });
module.exports = { measure, SOURCES };
