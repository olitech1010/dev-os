#!/usr/bin/env node
'use strict';

// Compare the build with what was picked.
//
//   node check.js http://localhost:3000 / /bookings [--against design-refs/sites/x-desktop.jpg]
//
// Opens every page on desktop and phone, reports what is broken, and saves screenshots to
// design-refs/build/. With --against it also writes design-refs/build/compare.html.

const fs = require('fs');
const path = require('path');
const { open, slug, settle, shoot, ignoreRefs } = require('./browser.js');

async function main() {
  const args = process.argv.slice(2);
  const i = args.indexOf('--against');
  const against = i === -1 ? null : args.splice(i, 2)[1];
  const [base, ...paths] = args;
  if (!/^https?:\/\//.test(base || '') || !paths.length) { console.error('Usage: check.js http://localhost:3000 / /about [--against design-refs/sites/x-desktop.jpg]'); process.exit(1); }
  if (against && !fs.existsSync(against)) { console.error(`[ FAIL ] ${against} does not exist.`); process.exit(1); }
  const out = path.join(process.cwd(), 'design-refs', 'build');
  fs.mkdirSync(out, { recursive: true });
  ignoreRefs(process.cwd());
  const { browser, devices } = await open({ local: /\/\/(localhost|127\.)/.test(base) });
  const shots = [];
  let problems = 0;
  for (const [size, options] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', devices['iPhone 13']]]) {
    for (const p of paths) {
      const context = await browser.newContext(options);
      const page = await context.newPage();
      const found = [];
      page.on('pageerror', (e) => found.push(`script error: ${e.message.split('\n')[0]}`));
      page.on('response', (r) => { if (r.status() >= 400) found.push(`${r.status()} ${r.url().split('?')[0]}`); });
      try {
        await page.goto(new URL(p, base).href, { waitUntil: 'load', timeout: 45000 });
        await settle(page);
        found.push(...await page.evaluate((phone) => {
          const list = [];
          const wide = document.documentElement.scrollWidth - innerWidth;
          if (wide > 0) list.push(`scrolls sideways by ${wide}px`);
          const broken = [...document.images].filter((x) => x.complete && !x.naturalWidth).length;
          if (broken) list.push(`${broken} broken image(s)`);
          const alt = document.querySelectorAll('img:not([alt])').length;
          if (alt) list.push(`${alt} image(s) without alt`);
          const h1 = document.querySelectorAll('h1').length;
          if (h1 !== 1) list.push(`${h1} h1 headings`);
          const unnamed = [...document.querySelectorAll('button, a[href]')].filter((e) => !(e.innerText || '').trim() && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && !e.title && !e.querySelector('img[alt]:not([alt=""]), svg title')).length;
          if (unnamed) list.push(`${unnamed} control(s) without a name`);
          if (phone) {
            const small = [...document.querySelectorAll('button, [role=button], input, select')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.height < 24 || r.width < 24) && !['hidden', 'checkbox', 'radio'].includes(e.type); }).length;
            if (small) list.push(`${small} control(s) under 24px`);
          }
          return list;
        }, size === 'phone'));
        const file = `${size}-${slug(p) === 'page' ? 'home' : slug(p)}.jpg`;
        fs.writeFileSync(path.join(out, file), await shoot(page, { maxHeight: 8000 }));
        shots.push({ size, p, file });
      } catch (e) { found.push(e.message.split('\n')[0]); }
      if (found.length) problems++;
      console.log(`${found.length ? '[ WARN ]' : '[ OK ]'} ${size} ${p}${found.length ? `: ${[...new Set(found)].slice(0, 8).join('; ')}` : ''}`);
      await context.close();
    }
  }
  await browser.close();
  if (against) {
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    const ref = path.relative(out, path.resolve(against)).replace(/\\/g, '/');
    fs.writeFileSync(path.join(out, 'compare.html'), `<!doctype html><meta charset="utf-8"><title>Build beside reference</title><style>body{font:16px/1.5 system-ui;margin:24px}div{display:grid;grid-template-columns:1fr 1fr;gap:24px;align-items:start}img{width:100%;border:1px solid #ccc}</style>${shots.map((s) => `<h2>${esc(s.size)} ${esc(s.p)}</h2><div><img src="${esc(ref)}" alt="Reference"><img src="${esc(s.file)}" alt="Build"></div>`).join('')}`);
    console.log('Side by side: design-refs/build/compare.html');
  }
  console.log(`${problems} page view(s) with problems. Now look at the screenshots in design-refs/build/.`);
  process.exitCode = problems ? 1 : 0;
}

main().catch((e) => { console.error(`[ FAIL ] ${e.message}`); process.exit(1); });
