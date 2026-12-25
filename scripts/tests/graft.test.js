'use strict';
// The opt-in codebase map, with a stub `npx` that behaves like graft's init, build, check and uninstall.
const fs = require('fs');
const path = require('path');
const t = require('./lib.js');
const { check, devos, read, json, exists } = t;
const { nodeFits, GRAFT_PACKAGE } = require('../../bin/lib/graft.js');

check('Node versions graft accepts', ['20.16.0', '22.3.0', '24.0.0'].every(nodeFits) && !['18.20.0', '20.15.1', '21.7.0', '22.2.0'].some(nodeFits));

const bin = t.fakeBin();
bin.stub('npx', `
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ a, dnt: process.env.DO_NOT_TRACK, key: process.env.OPENAI_API_KEY || null }) + '\\n');
const cmd = a[2];
const edit = (f, fn) => { const j = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {}; fn(j); fs.writeFileSync(f, JSON.stringify(j, null, 2)); };
const block = '\\n<!-- graft:start -->\\ngraft\\n<!-- graft:end -->\\n';
if (cmd === 'init') {
  fs.appendFileSync('AGENTS.md', block);
  edit('.claude/settings.json', (j) => { j.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [{ type: 'command', command: 'node graft-hooks.cjs' }] }); });
  edit('.mcp.json', (j) => { j.mcpServers = { graft: { command: 'graft', args: ['mcp'] } }; });
} else if (cmd === 'build') { fs.mkdirSync('graft', { recursive: true }); fs.writeFileSync('graft/INDEX.md', 'x'); }
else if (cmd === 'check') process.exit(process.env.STALE ? 1 : 0);
else if (cmd === 'uninstall') {
  console.log('would remove .mcp.json');
  if (a.slice(2).includes('--yes')) { fs.rmSync('graft', { recursive: true }); fs.rmSync('.mcp.json'); fs.writeFileSync('AGENTS.md', fs.readFileSync('AGENTS.md', 'utf8').replace(block, '')); }
}`);
const log = path.join(bin.dir, 'log');
const env = { ...bin.env, STUB_LOG: log, OPENAI_API_KEY: 'k', DEVOS_OFFLINE: '' };
const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const snapshot = (dir) => {
  const out = {};
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const p = path.join(d, e.name);
    if (e.name === '.git') return;
    if (e.isDirectory()) walk(p);
    else out[path.relative(dir, p).split(path.sep).join('/')] = e.isSymbolicLink() ? fs.readlinkSync(p) : fs.readFileSync(p, 'utf8').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'T').split(dir).join('DIR');
  });
  walk(dir);
  return out;
};

const plain = t.project([], 'plain');
check('a normal init never calls graft', calls().length === 0 && !exists(plain, '.mcp.json') && !exists(plain, '.agents/skills/codebase-map') && !json(plain, '.agents/manifest.json').installedPacks.includes('graft'));
check('doctor does not mention the map when the pack is off', !/Codebase map/.test(devos(['doctor'], plain).out));

if (!nodeFits()) {
  const r = devos(['pack', 'add', 'graft'], plain, { env });
  check('on an old Node the pack warns and carries on', r.status === 0 && /needs Node/.test(r.out) && calls().length === 0, r.out);
  t.done('graft');
  return;
}

const off = devos(['pack', 'add', 'graft'], plain, { env: { ...env, DEVOS_OFFLINE: '1' } });
check('offline: a warning, no network step', off.status === 0 && /\[ WARN \].*DEVOS_OFFLINE/.test(off.out) && calls().length === 0, off.out);

const dir = t.tempDir('graft');
t.git(dir, 'init', '-q');
let r = devos(['init', '--existing', '--yes', '--quiet', '--with-graft'], dir, { env });
check('init --with-graft wires and builds', r.status === 0 && /Codebase map wired/.test(r.out) && /Codebase map built/.test(r.out) && exists(dir, '.agents/skills/codebase-map/SKILL.md'), r.out);
check('every call is pinned, tracked off, and gets no API key', calls().length === 2 && calls().every((c) => c.a[1] === GRAFT_PACKAGE && c.dnt === '1' && c.key === null), JSON.stringify(calls()));
check('nothing outside the project is touched', calls()[0].a.includes('--no-global'));
check('the MCP server is pinned too', json(dir, '.mcp.json').mcpServers.graft.args.includes(GRAFT_PACKAGE) && json(dir, '.mcp.json').mcpServers.graft.env.DO_NOT_TRACK === '1');
const intact = () => {
  const pre = json(dir, '.claude/settings.json').hooks.PreToolUse;
  return /graft:start/.test(read(dir, 'AGENTS.md')) && /BEGIN DEV-OS/.test(read(dir, 'AGENTS.md')) && /pre-tool-use\.sh/.test(JSON.stringify(pre[0])) && /graft-hooks/.test(JSON.stringify(pre));
};
check('both blocks and both sets of hooks are there, Dev-OS first', intact(), read(dir, 'AGENTS.md').slice(-400));
r = devos(['update', '--quiet'], dir, { env });
check('and still are after devos update', r.status === 0 && intact(), r.out);
r = t.hook(dir, 'pre-tool-use.sh', { session_id: 's', tool_name: 'Bash', tool_input: { command: 'git commit -m x' } });
check('a raw git commit is still blocked', r.status === 2, r.out);
r = devos(['doctor'], dir, { env });
check('doctor shows a fresh map and passes', r.status === 0 && /Codebase map \(graft 0\.\d+\.\d+, map up to date\)/.test(r.out), r.out);
r = devos(['doctor'], dir, { env: { ...env, STALE: '1' } });
check('a stale map is a warning, not a failure', r.status === 0 && /out of date/.test(r.out), r.out);
r = devos(['pack', 'remove', 'graft'], dir, { env });
check('remove lists first and changes nothing', /would remove/.test(r.out) && /Nothing was removed/.test(r.out) && exists(dir, '.mcp.json'), r.out);
r = devos(['pack', 'remove', 'graft', '--yes'], dir, { env });
check('remove --yes takes it out', r.status === 0 && !exists(dir, '.mcp.json') && !exists(dir, '.agents/skills/codebase-map') && !json(dir, '.agents/manifest.json').installedPacks.includes('graft') && !/graft:start/.test(read(dir, 'AGENTS.md')), r.out);

const again = t.project([], 'plain2');
const [a, b] = [snapshot(plain), snapshot(again)];
delete a['.agents/manifest.json']; delete b['.agents/manifest.json'];
Object.keys(a).filter((k) => k.includes('codebase-map') || k.includes('telemetry')).forEach((k) => delete a[k]);
Object.keys(b).filter((k) => k.includes('telemetry')).forEach((k) => delete b[k]);
check('without the flag two projects come out the same', JSON.stringify(a) === JSON.stringify(b), Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]).join(', '));
t.done('graft');
