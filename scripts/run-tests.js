#!/usr/bin/env node
'use strict';

// npm test: the smoke test and every scripts/tests/*.test.js, side by side.
//   node scripts/run-tests.js             everything (needs bash)
//   node scripts/run-tests.js --portable  only scripts/tests/, which also run on Windows
//   node scripts/run-tests.js trust hooks only the files whose name contains one of the words
// Output is printed per file when it finishes, so parallel runs stay readable.

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const args = process.argv.slice(2);
const words = args.filter((a) => !a.startsWith('-'));
const dir = path.join(__dirname, 'tests');
let files = fs.readdirSync(dir).filter((f) => f.endsWith('.test.js')).sort().map((f) => path.join(dir, f));
if (!args.includes('--portable')) files.unshift(path.join(__dirname, 'smoke-test.js'));
if (words.length) files = files.filter((f) => words.some((w) => path.basename(f).includes(w)));
if (!files.length) { console.error('[ FAIL ] No test file matches.'); process.exit(1); }

const started = Date.now();
const failed = [];
const queue = [...files];

function next() {
  const file = queue.shift();
  if (!file) return Promise.resolve();
  return new Promise((resolve) => {
    const from = Date.now();
    const child = spawn(process.execPath, [file], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => {
      console.log(`\n=== ${path.basename(file)} (${((Date.now() - from) / 1000).toFixed(1)}s) ===\n${out.trim()}`);
      if (code !== 0) failed.push([path.basename(file), out.split('\n').filter((l) => l.startsWith('[ FAIL ]'))]);
      resolve();
    });
  }).then(next);
}

const lanes = Math.max(2, Math.min(files.length, os.cpus().length));
Promise.all(Array.from({ length: lanes }, next)).then(() => {
  console.log(`\n${files.length} test file(s) in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  if (!failed.length) { console.log('[ OK ] All tests passed.'); return; }
  failed.forEach(([name, lines]) => { console.error(`[ FAIL ] ${name}`); lines.forEach((l) => console.error(`  ${l}`)); });
  process.exitCode = 1;
});
