#!/usr/bin/env node
'use strict';

// Collect real designs to look at.
//
//   node references.js find "barber booking app dashboard" [--sources pinterest,dribbble] [--limit 6]
//   node references.js capture https://example.com https://other.example [--tokens-only]
//   node references.js sheet
//
// find     opens the public search page of each gallery, saves the pictures and the link of each item
// capture  screenshots live sites on desktop and phone, and measures their colours, type and spacing
// sheet    puts every saved picture on a few labelled contact sheets, to read before opening any one
//
// Everything goes to design-refs/ (ignored by git), with an index in design-refs/index.json.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { open, slug, wall, settle, dismissOverlays, isBlank, shoot, ignoreRefs } = require('./browser.js');

// item: what the address of one design looks like. Without it a reference cannot be linked to.
const SOURCES = {
  pinterest: { url: (q) => `https://www.pinterest.com/search/pins/?q=${q}`, item: '/pin/[0-9A-Za-z_-]+', large: (u) => u.replace(/(i\.pinimg\.com)\/(?:236x|474x|564x)\//, '$1/736x/'), pictureLink: true },
  dribbble: { url: (q) => `https://dribbble.com/search/${q}`, item: '/shots/[0-9]+', large: (u) => (/cdn\.dribbble\.com/.test(u) ? u.replace(/([?&]resize=)\d+x\d*/, '$11600x1200') : u) },
  onepagelove: { url: (q) => `https://onepagelove.com/?s=${q}`, item: '^https://onepagelove\\.com/(?!inspiration|templates|resources|blog|tag|category|submit|advertise|about|wp-)[a-z0-9-]+/?$', term: true },
  // The rest refused automated visits when last tried (2026-12). Kept for networks where they answer.
  google: { url: (q) => `https://www.google.com/search?udm=2&q=${q}` },
  behance: { url: (q) => `https://www.behance.net/search/projects?search=${q}` },
  awwwards: { url: (q) => `https://www.awwwards.com/websites/?text=${q}` },
  landbook: { url: (q) => `https://land-book.com/?search=${q}` },
  lapa: { url: (q) => `https://www.lapa.ninja/search/?q=${q}` }
};
const DEFAULT_SOURCES = 'pinterest,dribbble,onepagelove';
const MAX_HEIGHT = 6000;
const OUT = path.join(process.cwd(), 'design-refs');
const INDEX = path.join(OUT, 'index.json');

const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 6);
const siteId = (url) => { const s = slug(url); return s.length < 60 && !/[?#]/.test(url) ? s : `${s.slice(0, 50)}-${hash(url)}`; };
/** Site search engines that match titles want one niche word, not a sentence. */
function shortTerm(query) {
  const generic = /^(a|an|the|and|or|for|of|in|to|with|website|web|site|landing|home|page|app|mobile|phone|desktop|screen|ui|ux|design|booking|dashboard|online|modern|best)$/i;
  const words = query.split(/\s+/).filter(Boolean);
  return words.find((w) => !generic.test(w)) || words[0] || query;
}

const loadIndex = () => { try { return JSON.parse(fs.readFileSync(INDEX, 'utf8')); } catch (e) { return { references: [], failed: [] }; } };

/** Merge one run into the index. Read again under a lock, so two runs side by side both survive. */
async function save({ added = [], failed = [], succeeded = [] }) {
  const lock = path.join(OUT, '.lock');
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (i > 100) { fs.rmSync(lock, { recursive: true, force: true }); i = 0; }
      await new Promise((done) => { setTimeout(done, 100); });
    }
  }
  try {
    const index = loadIndex();
    const key = (f) => `${f.source} ${f.query || f.view || ''}`;
    const settled = new Set(succeeded.concat(failed.map(key)));
    index.failed = (index.failed || []).filter((f) => !settled.has(key(f))).concat(failed);
    index.references = [...new Map((index.references || []).concat(added).map((r) => [r.id, r])).values()];
    fs.writeFileSync(INDEX, `${JSON.stringify(index, null, 2)}\n`);
  } finally { fs.rmdirSync(lock); }
}

/** For each picture on the page: where it is, how large, and the link of the design it belongs to. */
function pictureInfo(el, item) {
  const match = new RegExp(item || '$^');
  const hit = (a) => a && match.test(a.href);
  let link = hit(el.closest('a')) ? el.closest('a').href : '';
  // Some galleries lay the link beside the picture, so climb to the card that holds both.
  for (let node = el.parentElement, up = 0; !link && node && up < 6; node = node.parentElement, up++) {
    const links = [...new Set([...node.querySelectorAll('a[href]')].filter(hit).map((a) => a.href.split('#')[0]))];
    if (links.length > 1) break;
    link = links[0] || '';
  }
  const r = el.getBoundingClientRect();
  return { src: el.currentSrc || el.src, w: r.width, h: r.height, alt: el.alt || '', link, loaded: el.complete && el.naturalWidth > 0 };
}

async function find(query, { sources, limit }) {
  const { browser } = await open();
  const known = new Set(loadIndex().references.map((r) => r.url));
  const added = []; const failed = []; const succeeded = [];
  await Promise.all(sources.map(async (source) => {
    const spec = SOURCES[source];
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
    // The pictures the page itself loads, so a cookie notice lying over them does not matter.
    const loaded = new Map();
    page.on('response', async (r) => {
      const type = /^image\/(png|jpeg|webp|gif)/.exec(r.headers()['content-type'] || '');
      if (type) { try { loaded.set(r.url(), { ext: type[1] === 'jpeg' ? 'jpg' : type[1], body: await r.body() }); } catch (e) { /* page closed */ } }
    });
    const fail = (reason) => { failed.push({ source, query, reason }); console.log(`[ WARN ] ${source}: ${reason}`); };
    try {
      const term = spec.term ? shortTerm(query) : query;
      const response = await page.goto(spec.url(encodeURIComponent(term)), { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(3500);
      const blocked = await wall(page, response);
      if (blocked) { fail(blocked); return; }
      await page.mouse.wheel(0, 900);
      await page.waitForTimeout(2000);
      const candidates = [];
      for (const img of await page.$$('img')) {
        const info = await img.evaluate(pictureInfo, spec.item);
        if (info.loaded && info.w >= 180 && info.h >= 120) candidates.push(info);
      }
      // Pictures with no item link are ads and decoration, unless the site changed its markup.
      const linked = candidates.filter((c) => c.link);
      const pool = linked.length ? linked : candidates;
      let n = 0;
      let again = 0;
      for (const info of pool) {
        if (n >= limit) break;
        if (info.link && known.has(info.link)) { again++; continue; }
        let picture = loaded.get(info.src);
        const large = spec.large ? spec.large(info.src) : info.src;
        if (large !== info.src) {
          try {
            const r = await page.context().request.get(large, { timeout: 10000 });
            const type = /^image\/(png|jpeg|webp|gif)/.exec(r.headers()['content-type'] || '');
            if (r.ok() && type) picture = { ext: type[1] === 'jpeg' ? 'jpg' : type[1], body: await r.body() };
          } catch (e) { /* keep the small one */ }
        }
        if (!picture) continue;
        const id = `${source}-${slug(query).slice(0, 30)}-${hash(query)}-${n + 1}`;
        const file = `gallery/${id}.${picture.ext}`;
        fs.mkdirSync(path.join(OUT, 'gallery'), { recursive: true });
        fs.writeFileSync(path.join(OUT, file), picture.body);
        if (info.link) known.add(info.link);
        added.push({ id, kind: 'gallery', source, query, title: info.alt.slice(0, 160), url: info.link || (spec.pictureLink ? large : page.url()), ...(info.link ? {} : { noItemLink: true }), files: { picture: file } });
        n++;
      }
      if (n || again) {
        succeeded.push(`${source} ${query}`);
        console.log(`[ OK ] ${source}: ${n} picture(s)${again ? `, ${again} already saved` : ''}${spec.term ? ` for the word "${term}"` : ''}${linked.length ? '' : ` (no item page links: ${spec.pictureLink ? 'the picture address is cited' : 'the search page is cited'})`}`);
      } else fail(spec.term ? `nothing for the word "${term}"; try another single word` : 'no pictures on the page');
    } catch (e) {
      fail(e.message.split('\n')[0].slice(0, 160));
    } finally { await page.close(); }
  }));
  await browser.close();
  await save({ added, failed, succeeded });
  return added.length;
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
  fs.mkdirSync(path.join(OUT, 'sites'), { recursive: true });
  const added = []; const failed = []; const succeeded = [];
  const one = async (url) => {
    const id = siteId(url);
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
        if (await dismissOverlays(page)) ref.overlayRemoved = true;
        if (name === 'desktop') { ref.title = await page.title(); ref.tokens = await page.evaluate(measure); }
        if (!tokensOnly) {
          let first = await shoot(page);
          if (await isBlank(context, first)) {
            await page.waitForTimeout(4000);
            await dismissOverlays(page);
            first = await shoot(page);
            if (await isBlank(context, first)) { ref.blank = (ref.blank || []).concat(name); console.log(`[ WARN ] ${url} (${name}): the first screen is nearly blank. Do not use it as a reference.`); }
          }
          ref.files[name] = `sites/${id}-${name}.jpg`;
          ref.files[`${name}Full`] = `sites/${id}-${name}-full.jpg`;
          fs.writeFileSync(path.join(OUT, ref.files[name]), first);
          const full = await shoot(page, { maxHeight: MAX_HEIGHT });
          fs.writeFileSync(path.join(OUT, ref.files[`${name}Full`]), full);
        }
        succeeded.push(`${url} ${name}`);
      } catch (e) {
        const reason = e.message.split('\n')[0].slice(0, 160);
        failed.push({ source: url, view: name, reason });
        console.log(`[ WARN ] ${url} (${name}): ${reason}`);
      }
      await context.close();
    }
    if (ref.tokens) { added.push(ref); console.log(`[ OK ] ${url}: "${ref.title}" -> design-refs/sites/${id}-*.jpg. Check the title: is this the product you meant?`); }
  };
  const queue = [...urls];
  await Promise.all([1, 2, 3].map(async () => { while (queue.length) await one(queue.shift()); }));
  await browser.close();
  await save({ added, failed, succeeded });
  return added.length;
}

const PER_SHEET = 20;

/** Contact sheets of everything saved, so one look covers twenty pictures. */
async function sheet() {
  const items = [];
  for (const r of loadIndex().references) {
    for (const [view, file] of Object.entries(r.files || {})) {
      if (/Full$/.test(view) || !fs.existsSync(path.join(OUT, file))) continue;
      items.push({ label: `${r.id}${view === 'picture' ? '' : ` ${view}`}${(r.blank || []).includes(view) ? ' (BLANK)' : ''}`, file });
    }
  }
  const input = path.join(OUT, 'input');
  if (fs.existsSync(input)) fs.readdirSync(input).filter((f) => /\.(png|jpe?g|webp|gif)$/i.test(f)).forEach((f) => items.unshift({ label: `from the human: ${f}`, file: `input/${f}` }));
  if (!items.length) { console.error('[ FAIL ] No pictures in design-refs/ yet.'); return 0; }
  const { browser } = await open();
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  fs.readdirSync(OUT).filter((f) => /^sheet-\d+\.jpg$/.test(f)).forEach((f) => fs.unlinkSync(path.join(OUT, f)));
  for (let i = 0; i * PER_SHEET < items.length; i++) {
    const cells = items.slice(i * PER_SHEET, (i + 1) * PER_SHEET).map((x) => {
      const type = /\.png$/i.test(x.file) ? 'png' : /\.webp$/i.test(x.file) ? 'webp' : /\.gif$/i.test(x.file) ? 'gif' : 'jpeg';
      return `<figure><img src="data:image/${type};base64,${fs.readFileSync(path.join(OUT, x.file)).toString('base64')}"><figcaption>${esc(x.label)}</figcaption></figure>`;
    });
    await page.setContent(`<!doctype html><style>body{margin:0;padding:12px;background:#777;display:grid;grid-template-columns:repeat(5,1fr);gap:12px;align-items:start}figure{margin:0;background:#fff}img{display:block;width:100%;height:240px;object-fit:contain;background:#ddd}figcaption{font:13px/1.3 system-ui,sans-serif;padding:4px 6px;overflow-wrap:anywhere;color:#000}</style>${cells.join('')}`, { waitUntil: 'load' });
    await page.screenshot({ path: path.join(OUT, `sheet-${i + 1}.jpg`), type: 'jpeg', quality: 80, fullPage: true });
    console.log(`[ OK ] design-refs/sheet-${i + 1}.jpg (${cells.length} pictures)`);
  }
  await browser.close();
  return items.length;
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name) => { const i = args.indexOf(name); return i === -1 ? null : args.splice(i, 2)[1]; };
  const sources = (option('--sources') || DEFAULT_SOURCES).split(',').map((s) => s.trim());
  const limit = Math.min(20, Number(option('--limit')) || 6);
  const flag = args.indexOf('--tokens-only');
  if (flag !== -1) args.splice(flag, 1);
  const [mode, ...rest] = args;
  const unknown = sources.filter((s) => !SOURCES[s]);
  if (unknown.length) { console.error(`[ FAIL ] Unknown source: ${unknown.join(', ')}. Known: ${Object.keys(SOURCES).join(', ')}`); process.exit(1); }
  const usable = mode === 'sheet' ? !rest.length : ['find', 'capture'].includes(mode) && rest.length && !(mode === 'capture' && rest.some((u) => !/^https?:\/\//.test(u)));
  if (!usable) {
    console.error('Usage: references.js find "<what it is, plus the screen>" [--sources a,b] [--limit 6]\n       references.js capture https://site [https://site ...]\n       references.js sheet');
    process.exit(1);
  }
  if (mode === 'sheet') { if (!await sheet()) process.exitCode = 1; return; }
  fs.mkdirSync(path.join(OUT, 'input'), { recursive: true });
  ignoreRefs(process.cwd());
  const added = mode === 'find' ? await find(rest.join(' '), { sources, limit }) : await capture(rest, { tokensOnly: flag !== -1 });
  console.log(`\n${loadIndex().references.length} reference(s) in design-refs/index.json, ${added} new. Run "references.js sheet", then look at every picture.`);
  if (!added) process.exitCode = 1;
}

if (require.main === module) main().catch((e) => { console.error(`[ FAIL ] ${e.message}`); process.exit(1); });
module.exports = { measure, SOURCES, DEFAULT_SOURCES, shortTerm, siteId, pictureInfo, save };
