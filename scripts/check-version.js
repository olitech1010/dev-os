#!/usr/bin/env node
'use strict';
// Every place that names the current version must agree. `npm test` runs it, and the release
// workflow passes the tag: node scripts/check-version.js v5.4.0

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = (f) => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), 'utf8') : null);
const version = JSON.parse(read('package.json')).version;
const tag = process.argv[2];
const wrong = [];
const expect = (where, found) => { if (found !== version) wrong.push(`${where} says ${found || 'nothing'}`); };
const match = (file, re) => { const text = read(file); if (text !== null) expect(file, (re.exec(text) || [])[1]); };

expect('VERSION', (read('VERSION') || '').trim());
match('CLAUDE.md', /Engineering OS \(v([\d.]+)\)/);
match('README.md', /badge\/version-v([\d.]+)-/);
match('CHANGELOG.md', /^## \[(\d[\d.]*)\]/m);
match('.claude-plugin/marketplace.json', /@olives\/devos@([\d.]+) build-plugin/);
match('.claude-plugin/marketplace.json', /claude-plugin\/([\d.]+)/);
if (tag) expect('the tag', tag.replace(/^v/, ''));

if (wrong.length) {
  console.error(`[ FAIL ] package.json is ${version}, but ${wrong.join(', ')}.`);
  process.exit(1);
}
console.log(`[ OK ] Version ${version} everywhere${tag ? ', and the tag matches' : ''}.`);
