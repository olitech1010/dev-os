#!/usr/bin/env node
'use strict';

// node board.js                    reads design-refs/board.json, writes design-refs/board.html
// node board.js --references B     after the pick: prints the "## References" section for DESIGN.md
//
// board.json:
// { "project": "Barber booking", "question": "Which direction fits your shop?",
//   "directions": [ { "name": "Quiet ledger", "summary": "one sentence", "fits": "why it suits the users",
//     "risk": "what it costs", "palette": ["#111111", "#f4efe6"], "type": "Söhne, 16/24, tight headings",
//     "references": [ { "file": "sites/x-desktop.jpg", "url": "https://x", "take": "the day view", "leave": "their logo and photos" } ] } ] }

const fs = require('fs');
const path = require('path');

const dir = path.join(process.cwd(), 'design-refs');
const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fail = (m) => { console.error(`[ FAIL ] ${m}`); process.exit(1); };

let board;
try { board = JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')); } catch (e) { fail(`design-refs/board.json could not be read: ${e.message}`); }
const directions = Array.isArray(board.directions) ? board.directions : [];
if (directions.length < 2 || directions.length > 4) fail('The board needs 2 to 4 directions, so there is a real choice. Three is usual.');
directions.forEach((d) => {
  if (!d.name || !d.summary || !Array.isArray(d.references) || !d.references.length) fail(`Direction "${d.name || '?'}" needs a name, a summary and at least one reference.`);
  d.references.forEach((r) => {
    const full = path.resolve(dir, String(r.file));
    if (!full.startsWith(dir + path.sep) || !fs.existsSync(full)) fail(`${r.file} is not in design-refs/.`);
    if (!r.take || !r.leave) fail(`${r.file} needs "take" and "leave": what is learned from it, and what is deliberately not used.`);
  });
});

const pick = process.argv.indexOf('--references');
if (pick !== -1) {
  const letters = String(process.argv[pick + 1] || '').toUpperCase().split(/[,+\s]+/).filter(Boolean);
  const chosen = letters.map((l) => directions[l.charCodeAt(0) - 65]);
  if (!letters.length || chosen.some((d) => !d)) fail(`Name the picked direction(s): --references ${directions.map((d, i) => String.fromCharCode(65 + i)).join(' | ')}`);
  const cell = (s) => String(s).replace(/\|/g, '/').replace(/\s+/g, ' ');
  // The picked directions first, then the rest, so the table holds what was looked at.
  const rows = [...new Map(chosen.concat(directions).flatMap((d) => d.references).filter((r) => /^https?:\/\//.test(r.url || '')).map((r) => [r.url, r])).values()];
  console.log(`## References\n\nPicked: ${chosen.map((d, i) => `${letters[i]}. ${cell(d.name)}`).join(' + ')}\n\n| Source | Taken | Not used |\n|---|---|---|\n${rows.map((r) => `| ${r.url.replace(/\|/g, '%7C')} | ${cell(r.take)} | ${cell(r.leave)} |`).join('\n')}`);
  if (rows.length < 3) fail(`Only ${rows.length} linked reference(s). DESIGN.md needs at least 3.`);
  process.exit(0);
}

const swatch = (c) => (/^#[0-9a-f]{3,8}$/i.test(c) ? `<li><i style="background:${c}"></i><code>${esc(c)}</code></li>` : '');
const link = (r) => (/^https?:\/\//.test(r.url || '') ? `<a href="${esc(r.url)}" rel="noreferrer noopener">${esc(new URL(r.url).hostname)}</a>` : 'supplied by you');
const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(board.project)}: design directions</title>
<style>
:root { --ink: #1b1d1f; --soft: #5c6268; --line: #d9dcdf; --page: #f3f4f4; --sheet: #fff; }
@media (prefers-color-scheme: dark) { :root { --ink: #eceeef; --soft: #a3a9ae; --line: #34383c; --page: #141617; --sheet: #1d2022; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--page); color: var(--ink); font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 1240px; margin: 0 auto; padding: 48px 24px 96px; }
h1 { font-size: 28px; line-height: 1.2; margin: 0 0 8px; text-wrap: balance; }
header p, dt, figcaption small { color: var(--soft); }
section { background: var(--sheet); border: 1px solid var(--line); margin-top: 32px; padding: 28px; display: grid; grid-template-columns: minmax(240px, 320px) 1fr; gap: 32px; }
h2 { font-size: 22px; line-height: 1.25; margin: 0 0 12px; }
dl { margin: 20px 0 0; } dt { font-size: 14px; margin-top: 14px; } dd { margin: 2px 0 0; }
ul { list-style: none; display: flex; flex-wrap: wrap; gap: 12px; padding: 0; margin: 6px 0 0; }
li { font-size: 13px; } i { display: block; width: 56px; height: 56px; border: 1px solid var(--line); margin-bottom: 4px; }
.shots { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 24px; align-items: start; }
figure { margin: 0; } img { display: block; width: 100%; max-height: 420px; object-fit: cover; object-position: top; border: 1px solid var(--line); }
figcaption { font-size: 14px; margin-top: 8px; } a { color: inherit; }
@media (max-width: 800px) { section { grid-template-columns: 1fr; padding: 20px; } main { padding: 28px 16px 64px; } }
</style>
<main>
<header><h1>${esc(board.question || 'Which direction should we take?')}</h1>
<p>${esc(board.project)}. Answer with a letter, or mix: "B, with the navigation from A". Nothing is designed until you pick.</p></header>
${directions.map((d, i) => `<section>
<div><h2>${String.fromCharCode(65 + i)}. ${esc(d.name)}</h2><p>${esc(d.summary)}</p>
<dl>${d.fits ? `<dt>Why it fits</dt><dd>${esc(d.fits)}</dd>` : ''}${d.risk ? `<dt>What it costs</dt><dd>${esc(d.risk)}</dd>` : ''}${d.type ? `<dt>Type</dt><dd>${esc(d.type)}</dd>` : ''}${Array.isArray(d.palette) && d.palette.length ? `<dt>Colour</dt><dd><ul>${d.palette.map(swatch).join('')}</ul></dd>` : ''}</dl></div>
<div class="shots">${d.references.map((r) => `<figure><a href="${esc(r.file)}"><img src="${esc(r.file)}" alt="${esc(r.alt || `Reference: ${r.take}`)}"></a>
<figcaption>Take: ${esc(r.take)}<br>Leave: ${esc(r.leave)}<br><small>${link(r)}</small></figcaption></figure>`).join('\n')}</div>
</section>`).join('\n')}
</main>
</html>
`;
fs.writeFileSync(path.join(dir, 'board.html'), html);
console.log(`[ OK ] design-refs/board.html (${directions.length} directions). Show it to the human and wait for their pick.`);
