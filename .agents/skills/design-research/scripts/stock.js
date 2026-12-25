#!/usr/bin/env node
'use strict';

// Free licensed photos for a product that has none of its own. No packages, no account needed.
//
//   node stock.js search --place Ghana "barber" "barbershop interior"
//   node stock.js pick --dest public/images c2="A barber shaping a client's hairline" c7="..."
//
// search  downloads candidates to design-refs/stock/ with one contact sheet. LOOK at it.
// pick    copies the chosen files into the project and writes CREDITS.md. The words after "="
//         say what you saw in the picture; they become its alt text.
//
// Sources, chosen because their terms allow an automated download into a project:
//   commons    Wikimedia Commons API, no key
//   openverse  Openverse API, works without a key at a small daily quota
//              (OPENVERSE_CLIENT_ID and OPENVERSE_CLIENT_SECRET raise it)
//   pexels     only with PEXELS_API_KEY
//   pixabay    only with PIXABAY_API_KEY
// STOCK_UA sets the User-Agent. Wikimedia allows far more requests to a client that names a public
// project address or contact; which one to publish is the owner's choice, so none is built in.
// Unsplash is left out: its API requires hotlinking. Sites that forbid automated access are never scraped.

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const env = process.env;
const UA = env.STOCK_UA || 'devos-stock/1.0';
const MAX_BYTES = 4 * 1024 * 1024;
const OUT = path.join(process.cwd(), 'design-refs', 'stock');
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });
const strip = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const esc = (s) => strip(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const fail = (m) => { console.error(`[ FAIL ] ${m}`); process.exit(1); };

/** Commercial use and editing both allowed: CC0, public domain, CC BY, CC BY-SA. No NC, ND or unknown. */
const okLicence = (l) => /^(cc0|pdm|public domain|cc[ -]by([ -]sa)?($|[ -]\d))/i.test(String(l || '').trim());
/** Fewest obligations first. */
const licenceRank = (l) => (/^(cc0|pdm|public domain)/i.test(l) ? 0 : /by[ -]sa/i.test(l) ? 2 : 1);
const fullQuery = (query, place) => (place && !query.toLowerCase().includes(place.toLowerCase()) ? `${query} ${place}` : query);

const u = (url) => new URL(url).hostname;

async function get(url, headers = {}, attempt = 0) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(20000) });
  if (r.ok) return r;
  const wait = Number(r.headers.get('retry-after'));
  if (r.status === 429 && wait > 0 && wait <= 50 && attempt < 1) { console.log(`[ WARN ] ${u(url)} asked to wait ${wait}s`); await sleep((wait + 2) * 1000); return get(url, headers, attempt + 1); }
  throw new Error(`HTTP ${r.status}${r.status === 429 ? ' (quota used up, try later)' : ''}`);
}
const json = async (url, headers) => (await get(url, headers)).json();

const PROVIDERS = {
  async commons(q, n) {
    const p = new URLSearchParams({ action: 'query', format: 'json', generator: 'search', gsrsearch: `${q} filetype:bitmap`, gsrnamespace: '6', gsrlimit: String(n * 3), prop: 'imageinfo', iiprop: 'url|extmetadata|size|mime', iiurlwidth: '1280', maxlag: '5' });
    let d;
    // The search servers turn requests away when busy; a short wait usually gets through.
    for (let i = 0; i < 4; i++) {
      d = await json(`https://commons.wikimedia.org/w/api.php?${p}`);
      if (!d.error || !/busy|maxlag|ratelimit/i.test(d.error.code)) break;
      await sleep(4000 + i * 2000);
    }
    if (d.error) throw new Error(d.error.code);
    return Object.values((d.query && d.query.pages) || {}).sort((a, b) => a.index - b.index).map((x) => {
      const i = x.imageinfo[0];
      const m = i.extmetadata || {};
      const value = (k) => (m[k] ? m[k].value : '');
      return { title: x.title.replace(/^File:/, ''), img: i.thumburl || i.url, page: i.descriptionurl, w: i.width, h: i.height, author: strip(value('Artist')) || 'unknown', licence: value('LicenseShortName'), licenceUrl: value('LicenseUrl') };
    });
  },
  async openverse(q, n) {
    const headers = {};
    if (env.OPENVERSE_CLIENT_ID && env.OPENVERSE_CLIENT_SECRET) {
      const r = await fetch('https://api.openverse.org/v1/auth_tokens/token/', { method: 'POST', headers: { 'User-Agent': UA }, body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env.OPENVERSE_CLIENT_ID, client_secret: env.OPENVERSE_CLIENT_SECRET }) });
      headers.Authorization = `Bearer ${(await r.json()).access_token}`;
    }
    const p = new URLSearchParams({ q, page_size: String(Math.min(n * 2, 20)), license_type: 'commercial,modification' });
    if (env.OPENVERSE_SOURCE) p.set('source', env.OPENVERSE_SOURCE); // e.g. nappy,stocksnap
    const d = await json(`https://api.openverse.org/v1/images/?${p}`, headers);
    return d.results.map((x) => ({ title: x.title || '', img: x.url, page: x.foreign_landing_url, w: x.width, h: x.height, author: x.creator || 'unknown', licence: /^(cc0|pdm)$/.test(x.license) ? x.license : `cc ${x.license} ${x.license_version || ''}`.trim(), licenceUrl: x.license_url || '' }));
  },
  async pexels(q, n) {
    const d = await json(`https://api.pexels.com/v1/search?${new URLSearchParams({ query: q, per_page: String(n) })}`, { Authorization: env.PEXELS_API_KEY });
    return d.photos.map((x) => ({ title: x.alt, img: x.src.large2x, page: x.url, w: x.width, h: x.height, author: x.photographer, licence: 'Pexels License', licenceUrl: 'https://www.pexels.com/license/', ok: true }));
  },
  async pixabay(q, n) {
    const p = new URLSearchParams({ key: env.PIXABAY_API_KEY, q: q.slice(0, 100), image_type: 'photo', safesearch: 'true', per_page: String(Math.max(3, n)) });
    const d = await json(`https://pixabay.com/api/?${p}`);
    return d.hits.map((x) => ({ title: x.tags, img: x.largeImageURL, page: x.pageURL, w: x.imageWidth, h: x.imageHeight, author: x.user, licence: 'Pixabay Content License', licenceUrl: 'https://pixabay.com/service/license-summary/', ok: true }));
  }
};
const KEYS = { pexels: 'PEXELS_API_KEY', pixabay: 'PIXABAY_API_KEY' };

async function download(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || /^[\d.]+$|^\[|^localhost$/.test(u.hostname)) throw new Error('refused address');
  const r = await get(url);
  const chunks = [];
  let size = 0;
  for await (const chunk of r.body) { size += chunk.length; if (size > MAX_BYTES) throw new Error('too large'); chunks.push(chunk); }
  const b = Buffer.concat(chunks);
  const ext = b[0] === 0xff && b[1] === 0xd8 ? 'jpg' : b.subarray(1, 4).toString() === 'PNG' ? 'png' : b.subarray(8, 12).toString() === 'WEBP' ? 'webp' : null;
  if (!ext) throw new Error('not an image');
  return { b, ext };
}

async function contactSheet(out, items) {
  const card = (c) => `<figure><img src="data:image/${c.file.endsWith('.jpg') ? 'jpeg' : path.extname(c.file).slice(1)};base64,${fs.readFileSync(path.join(out, c.file)).toString('base64')}"><figcaption><b>${esc(c.id)}</b> [${esc(c.query)}] ${esc(c.title).slice(0, 70)}<br>${esc(c.provider)} | ${esc(c.licence)} | ${c.w}x${c.h}</figcaption></figure>`;
  const html = `<!doctype html><meta charset="utf-8"><style>body{margin:8px;font:13px sans-serif;display:grid;grid-template-columns:repeat(4,1fr);gap:8px}figure{margin:0}img{width:100%;height:240px;object-fit:contain;background:#222}</style>${items.map(card).join('')}`;
  fs.writeFileSync(path.join(out, 'sheet.html'), html);
  try {
    const { findPlaywright } = require('./browser.js');
    const playwright = findPlaywright();
    if (playwright) {
      const browser = await playwright.chromium.launch();
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await page.setContent(html, { waitUntil: 'load' });
      await page.screenshot({ path: path.join(out, 'sheet.jpg'), type: 'jpeg', quality: 80, fullPage: true });
      await browser.close();
      return 'sheet.jpg';
    }
  } catch (e) { /* no browser: the files themselves can still be opened */ }
  return 'sheet.html';
}

async function search({ place, providers, n }, queries) {
  if (!queries.length) fail('Give at least one search, two or three words each.');
  const names = providers ? providers.split(',') : [...Object.keys(KEYS).filter((k) => env[KEYS[k]]), 'commons', 'openverse'];
  const each = Math.min(Number(n) || 6, 12);
  if (!place) console.log('[ WARN ] No --place. Name the audience\'s country when people or places are in the picture, e.g. --place Ghana.');
  fs.mkdirSync(OUT, { recursive: true });
  require('./browser.js').ignoreRefs(process.cwd());
  // Earlier candidates stay, so ids never repeat and an earlier pick can still be made.
  let items = [];
  try { items = JSON.parse(fs.readFileSync(path.join(OUT, 'candidates.json'), 'utf8')); } catch (e) { /* first search */ }
  const seen = new Set(items.map((c) => c.page));
  let added = 0;
  // A source that has refused for quota is not asked again in this run.
  const spent = new Set();
  for (const asked of queries) {
    const q = fullQuery(asked, place);
    for (const name of names) {
      if (!PROVIDERS[name]) { console.log(`[ WARN ] unknown source ${name}. Known: ${Object.keys(PROVIDERS).join(', ')}`); continue; }
      if (KEYS[name] && !env[KEYS[name]]) { console.log(`[ WARN ] ${name}: needs ${KEYS[name]} in the environment`); continue; }
      if (spent.has(name)) continue;
      try {
        const found = (await PROVIDERS[name](q, each))
          .filter((c) => (c.ok || okLicence(c.licence)) && !seen.has(c.page) && !(c.w && c.w < 800))
          .sort((a, b) => licenceRank(a.licence) - licenceRank(b.licence));
        let got = 0;
        for (const c of found) {
          if (got >= each) break;
          try {
            await sleep(500);
            const { b, ext } = await download(c.img);
            const id = `c${items.length + 1}`;
            fs.writeFileSync(path.join(OUT, `${id}.${ext}`), b);
            seen.add(c.page); got++; added++;
            items.push({ ...c, ok: undefined, id, file: `${id}.${ext}`, query: q, provider: name });
          } catch (e) { console.log(`[ WARN ] ${name} download: ${e.message}`); }
        }
        console.log(`[ ${got ? 'OK' : 'WARN'} ] ${name} "${q}": ${got}`);
      } catch (e) {
        if (/HTTP 429/.test(e.message)) spent.add(name);
        console.log(`[ WARN ] ${name} "${q}": ${e.message}`);
      }
    }
  }
  fs.writeFileSync(path.join(OUT, 'candidates.json'), `${JSON.stringify(items, null, 2)}\n`);
  if (!added && spent.size) fail(`${[...spent].join(' and ')} refused for now (too many requests from this address). Wait a few minutes, add PEXELS_API_KEY or PIXABAY_API_KEY, or ask the human for photos.`);
  if (!added) fail('Nothing new. Use fewer or other words, or a wider place (the region, then "Africa"). Do not drop the place to get people who do not fit. Or ask the human for photos.');
  const sheet = await contactSheet(OUT, items.slice(-added));
  console.log(`\n${added} candidate(s). Now LOOK at design-refs/stock/${sheet}, open the likely ones full size, then run: stock.js pick --dest public/images c1="what is in it"`);
}

function creditsText(credits) {
  return `# Image credits\n\nStock photos. The people shown do not endorse this product.\n\n${credits.map((c) => `- ${c.file}: "${strip(c.title)}" by ${strip(c.author)}. ${c.licence}${c.licenceUrl ? ` ${c.licenceUrl}` : ''}\n  Source: ${c.source}${/by[ -]sa/i.test(c.licence) ? '\n  Share-alike: an edited version of this picture carries the same licence.' : ''}`).join('\n')}\n`;
}

function pick({ dest }, picks) {
  if (!dest || !picks.length) fail('Usage: stock.js pick --dest public/images c2="what is in the picture"');
  const target = path.resolve(dest);
  if (!target.startsWith(process.cwd() + path.sep)) fail('--dest must be a folder inside the project.');
  let all;
  try { all = JSON.parse(fs.readFileSync(path.join(OUT, 'candidates.json'), 'utf8')); } catch (e) { fail('No candidates yet. Run stock.js search first.'); }
  const chosen = picks.map((p) => {
    const [id, ...words] = p.split('=');
    const alt = words.join('=').trim();
    const c = all.find((x) => x.id === id);
    if (!c) fail(`No candidate "${id}".`);
    if (alt.split(/\s+/).length < 3) fail(`Look at ${c.file}, then say what is in it: ${id}="a few words describing the picture"`);
    return { c, alt };
  });
  fs.mkdirSync(target, { recursive: true });
  const ledger = path.join(target, 'credits.json');
  let credits = [];
  try { credits = JSON.parse(fs.readFileSync(ledger, 'utf8')); } catch (e) { /* first pick */ }
  for (const { c, alt } of chosen) {
    const existing = credits.find((x) => x.source === c.page);
    if (existing) { existing.alt = alt; console.log(`[ OK ] ${existing.file} was already picked`); continue; }
    const slug = c.query.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'photo';
    let k = 1;
    while (fs.existsSync(path.join(target, `${slug}-${k}${path.extname(c.file)}`))) k++;
    const file = `${slug}-${k}${path.extname(c.file)}`;
    fs.copyFileSync(path.join(OUT, c.file), path.join(target, file));
    credits.push({ file, alt, title: c.title, author: c.author, source: c.page, licence: c.licence, licenceUrl: c.licenceUrl, fetched: new Date().toISOString().slice(0, 10) });
    console.log(`[ OK ] ${path.join(dest, file)} (alt: ${alt})`);
  }
  fs.writeFileSync(ledger, `${JSON.stringify(credits, null, 2)}\n`);
  fs.writeFileSync(path.join(target, 'CREDITS.md'), creditsText(credits));
  console.log(`[ OK ] ${path.join(dest, 'CREDITS.md')}. CC BY pictures need this credit shown to visitors too (a credits page or footer link).`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const options = {};
  const words = [];
  for (let i = 0; i < rest.length; i++) { if (rest[i].startsWith('--')) options[rest[i].slice(2)] = rest[++i]; else words.push(rest[i]); }
  if (cmd === 'pick') { pick(options, words); return; }
  if (cmd !== 'search') fail('Usage: stock.js search --place <country> "<two or three words>" [...]\n       stock.js pick --dest public/images c2="what is in the picture"');
  // Node's fetch ignores HTTPS_PROXY unless it is told before it starts.
  if ((env.HTTPS_PROXY || env.https_proxy) && !env.NODE_USE_ENV_PROXY) {
    const r = spawnSync(process.execPath, [__filename, ...process.argv.slice(2)], { stdio: 'inherit', env: { ...env, NODE_USE_ENV_PROXY: '1', NODE_NO_WARNINGS: '1' } });
    process.exit(r.status === null ? 1 : r.status);
  }
  if (typeof fetch !== 'function') fail('Node 18 or newer is needed.');
  await search(options, words);
}

if (require.main === module) main().catch((e) => fail(e.message));
module.exports = { okLicence, licenceRank, fullQuery, creditsText };
