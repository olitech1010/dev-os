'use strict';
// Design research and product images. Offline: no page or API outside this machine is opened.
const path = require('path');
const fs = require('fs');
const http = require('http');
const t = require('./lib.js');
const { check, write, read, exists, tempDir, run } = t;

const SKILL = path.join(t.ROOT, '.agents', 'skills', 'design-research');
const script = (n) => path.join(SKILL, 'scripts', n);
const node = (cwd, name, args) => run(process.execPath, [script(name), ...args], { cwd });
const repo = (rel) => fs.readFileSync(path.join(t.ROOT, rel), 'utf8');

const refs = require(script('references.js'));
const stock = require(script('stock.js'));

check('the default galleries are the ones that answer, without bing', refs.DEFAULT_SOURCES === 'pinterest,dribbble,onepagelove' && !refs.SOURCES.bing);
check('a title search gets one niche word', refs.shortTerm('barbershop booking website') === 'barbershop' && refs.shortTerm('website for a clinic') === 'clinic');
const long = `https://example.com/${'a'.repeat(80)}`;
check('long addresses that share a start do not collide', refs.siteId(`${long}/one`) !== refs.siteId(`${long}/two`) && refs.siteId('https://fresha.com') === 'fresha-com');
check('gallery pictures are asked for at a readable size', /\/736x\//.test(refs.SOURCES.pinterest.large('https://i.pinimg.com/236x/a.jpg')) && /resize=1600x1200/.test(refs.SOURCES.dribbble.large('https://cdn.dribbble.com/x.png?resize=400x300')));

check('only licences that allow commercial use and editing pass', ['cc0', 'Public domain', 'CC BY 4.0', 'cc by-sa 2.0'].every(stock.okLicence) && ['CC BY-NC 2.0', 'cc by-nd 4.0', 'CC BY-NC-SA 3.0', '', 'All rights reserved'].every((l) => !stock.okLicence(l)));
check('the audience country goes into the search once', stock.fullQuery('barber', 'Ghana') === 'barber Ghana' && stock.fullQuery('barber in ghana', 'Ghana') === 'barber in ghana');

(async () => {
  const dir = tempDir('design');
  const linked = (i) => ({ file: 'sites/a.png', url: `https://a.example/${i}`, take: `take ${i} | more`, leave: 'the logo' });
  write(dir, 'design-refs/sites/a.png', 'x');
  write(dir, 'design-refs/board.json', JSON.stringify({ directions: [{ name: 'One', summary: 's', references: [linked(1), linked(2)] }, { name: 'Two', summary: 's', references: [linked(3)] }] }));
  let r = node(dir, 'board.js', ['--references', 'B']);
  check('the pick prints a References section with 3 links', r.status === 0 && /^## References$/m.test(r.stdout) && (r.stdout.match(/^\| https:\/\//gm) || []).length === 3 && r.stdout.indexOf('a.example/3') < r.stdout.indexOf('a.example/1') && !r.stdout.includes('| more'), r.out);
  check('a pick that names no direction is refused', node(dir, 'board.js', ['--references', 'Z']).status === 1);

  // Two runs side by side: both survive, and an old failure is cleared by a later success.
  const writer = (n) => `process.chdir(${JSON.stringify(dir)});const r=require(${JSON.stringify(script('references.js'))});r.save({added:[{id:'r${n}',files:{}}],failed:[{source:'s${n}',query:'q',reason:'x'}]})`;
  const spawn = require('child_process').spawn;
  await Promise.all([1, 2, 3, 4].map((n) => new Promise((done) => { spawn(process.execPath, ['-e', writer(n)]).on('close', done); })));
  let index = t.json(dir, 'design-refs/index.json');
  check('runs side by side do not overwrite each other', index.references.length === 4 && index.failed.length === 4, JSON.stringify(index));
  run(process.execPath, ['-e', `process.chdir(${JSON.stringify(dir)});require(${JSON.stringify(script('references.js'))}).save({succeeded:['s1 q']})`]);
  index = t.json(dir, 'design-refs/index.json');
  check('a success clears the earlier failure', index.failed.length === 3 && !index.failed.some((f) => f.source === 's1'));

  // Picking a photo, from candidates already on disk.
  write(dir, 'design-refs/stock/c1.jpg', 'picture');
  write(dir, 'design-refs/stock/candidates.json', JSON.stringify([{ id: 'c1', file: 'c1.jpg', query: 'barber Ghana', title: 'A <b>barber</b>', author: 'K. Mensah', page: 'https://commons.wikimedia.org/wiki/File:x', licence: 'CC BY-SA 4.0', licenceUrl: 'https://creativecommons.org/licenses/by-sa/4.0' }]));
  check('a photo cannot be picked without saying what is in it', node(dir, 'stock.js', ['pick', '--dest', 'public/images', 'c1']).status === 1);
  check('photos stay inside the project', node(dir, 'stock.js', ['pick', '--dest', '..', 'c1=a barber at work']).status === 1);
  r = node(dir, 'stock.js', ['pick', '--dest', 'public/images', 'c1=A barber at work']);
  const credits = r.status === 0 ? read(dir, 'public/images/CREDITS.md') : '';
  check('the picked photo is copied and credited', exists(dir, 'public/images/barber-ghana-1.jpg') && /K\. Mensah/.test(credits) && /CC BY-SA 4\.0/.test(credits) && /commons\.wikimedia/.test(credits) && /Share-alike/.test(credits) && t.json(dir, 'public/images/credits.json')[0].alt === 'A barber at work', r.out);
  node(dir, 'stock.js', ['pick', '--dest', 'public/images', 'c1=A barber at work']);
  check('picking twice does not copy twice', t.json(dir, 'public/images/credits.json').length === 1);

  // Overlays and blank pages, on a local page, where Playwright is installed.
  const browser = require(script('browser.js'));
  const playwright = browser.findPlaywright();
  let launched = null;
  if (playwright) { try { launched = await playwright.chromium.launch(); } catch (e) { /* no browser downloaded */ } }
  if (launched) {
    const server = http.createServer((req, res) => {
      res.setHeader('content-type', 'text/html');
      const layer = (inner) => `<div role="dialog" style="position:fixed;inset:0;background:rgba(0,0,0,.6)">${inner}</div>`;
      const body = {
        '/news': `<h1>Shop</h1><p>Words</p>${layer('<p>Subscribe to our newsletter for 10% off</p><button onclick="document.title=\'accepted\'">Accept all</button><button onclick="this.parentNode.remove()">No thanks</button>')}`,
        '/login': `<h1>Shop</h1>${layer('<p>Sign up to our newsletter</p><input type="password">')}`,
        '/blank': '<div></div>'
      }[req.url] || '<h1 style="font-size:90px">Book a chair today</h1><div style="height:300px;background:#234"></div>';
      res.end(`<!doctype html><title>Shop</title><body style="margin:0">${body}`);
    });
    await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const context = await launched.newContext();
    const page = await context.newPage();
    await page.goto(`${base}/news`);
    const closed = await browser.dismissOverlays(page);
    check('a newsletter layer is closed without accepting anything', closed && await page.$('[role=dialog]') === null && await page.title() === 'Shop');
    await page.goto(`${base}/login`);
    await browser.dismissOverlays(page);
    check('a login layer is left alone', await page.isVisible('input[type=password]'));
    await page.goto(`${base}/blank`);
    const blank = await browser.isBlank(context, await browser.shoot(page));
    await page.goto(base);
    check('a blank shot is told from a page', blank && !await browser.isBlank(context, await browser.shoot(page)));
    await launched.close();
    server.close();
  }

  // The words every agent reads.
  const skill = repo('.agents/skills/design-research/SKILL.md');
  check('the skill asks for a References section with 3 links', /## References/.test(skill) && /at least 3 links/i.test(skill));
  check('the skill covers agents with no shell or vision', /3 to 5 screenshots/.test(skill));
  check('redesign researches first', /design-research\/SKILL\.md/.test(repo('.agents/commands/redesign.md')));
  check('the designer hands the board back to the main session', /main session/.test(repo('.agents/agents/ui-designer.md')));
  const images = repo('.agents/skills/design-research/references/images.md');
  check('stock is the default and generation is asked for', /Source: stock \(default\)/.test(images) && /Generation is opt-in/.test(repo('.agents/skills/imagegen/SKILL.md')) && /only when the user asks/.test(repo('.agents/skills/image/SKILL.md')));
  check('pictures match the audience', /white people/.test(images) && /white people/.test(repo('.agents/skills/anti-ai-ui/SKILL.md')));
  t.done('design');
})();
