'use strict';
// devos secure --full, devos benchmark --harness and devos record, with stub CLIs.
const fs = require('fs');
const path = require('path');
const t = require('./lib.js');
const { check, devos, write, read } = t;
const { splitUnits, dedupe, checkPath } = require('../../bin/lib/secure.js');

const bin = t.fakeBin();
bin.stub('claude', `
const fs = require('fs');
const a = process.argv.slice(2);
let p = '';
process.stdin.on('data', (d) => { p += d; }).on('end', () => {
  fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ a, p }) + '\\n');
  let out = '';
  if (/security reviewer/.test(p)) {
    const f = (o) => ({ severity: 'HIGH', impact: 'bad', fix: 'fix it', ...o });
    out = JSON.stringify({ findings: /src\\/users.js/.test(p) ? [
      f({ class: 'injection', file: 'src/users.js', line: 3, title: 'SQL injection' }),
      f({ class: 'injection', file: 'src/users.js', line: 4, title: 'SQL injection again', severity: 'LOW' }),
      f({ class: 'command-injection', file: 'src/ping.js', line: 2, title: 'Command injection' }),
      f({ class: 'auth', file: 'src/users.js', line: 6, title: 'Imagined problem' }),
      f({ class: 'xss', file: 'src/users.js', line: 6, title: 'Made-up evidence' })] : [] });
  } else if (/security verifier/.test(p)) {
    const step = (file, line) => ({ file, line, code: fs.readFileSync(file, 'utf8').split('\\n')[line - 1], why: 'here' });
    const v = (path) => ({ verdict: 'verified', reason: 'real', severity: 'HIGH', reproduction: 'GET /x', path });
    out = JSON.stringify(/SQL/.test(p) ? v([step('src/users.js', 3)]) : /Command/.test(p) ? v([step('src/ping.js', 2)])
      : /Imagined/.test(p) ? { verdict: 'rejected', reason: 'the router checks the session' } : v([{ file: 'src/users.js', line: 6, code: 'res.send(req.query.name)', why: 'x' }]));
  } else {
    if (/total.js/.test(p)) fs.writeFileSync('src/total.js', 'module.exports = { total: (l) => l.reduce((n, i) => n + i.price * (i.quantity === undefined ? 1 : i.quantity), 0) };');
    out = 'The port is 4443';
  }
  const usage = { input_tokens: 90, output_tokens: 10 };
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: out, usage, total_cost_usd: 0.01, permission_denials: [] }) + '\\n');
});`);
bin.stub('codex', `
process.stdin.resume().on('end', () => {
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'It is 3000' } }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 50, cached_input_tokens: 20, output_tokens: 5 } }));
});`);
const log = path.join(bin.dir, 'log');
const env = { ...bin.env, STUB_LOG: log };
const calls = () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// --- secure --full ---
const dir = t.tempDir('scan');
t.git(dir, 'init', '-q');
const key = ['sk', 'live', '1234567890abcdefghijklmn'].join('_');
write(dir, 'src/users.js', `const db = require('./db');\nmodule.exports = (router) => router.get('/u', (req, res) => {\n  db.query("SELECT * FROM users WHERE name = '" + req.query.name + "'"); // ${key}\n  res.json({});\n});\nconst x = 1;\n`);
write(dir, 'src/ping.js', "const { exec } = require('child_process');\nmodule.exports = (req) => exec('ping ' + req.query.host);\n");
write(dir, 'README.md', 'x\n');
let r = devos(['secure', '--full'], dir, { env });
const date = new Date().toISOString().slice(0, 10);
const report = read(dir, `docs/reports/${date}-security.md`);
const [verified, rejected] = [report.split('## Rejected')[0], report.split('## Rejected')[1]];
check('both planted bugs are verified', r.status === 0 && /Verified \(2\)/.test(report) && /SQL injection/.test(verified) && /Command injection/.test(verified), r.out + report);
check('duplicates are merged', !/SQL injection again/.test(report));
check('a rejected finding is listed with its reason', /Imagined problem.*the router checks the session/.test(rejected), rejected);
check('evidence that is not in the file is rejected by the program', /Made-up evidence.*evidence does not hold/.test(rejected), rejected);
check('secrets are not copied into the report', !report.includes(key), report);
check('reviewers get read tools only', calls().every((c) => c.a.includes('Read,Grep,Glob') && !c.a.includes('acceptEdits') && !c.a.includes('--allowedTools')));
check('only classes that fit the code are asked for', /- injection:/.test(calls()[0].p) && !/- crypto:/.test(calls()[0].p));
check('the report is the only new file', t.git(dir, 'status', '--porcelain', '-uall').stdout.trim().split('\n').sort().join('|') === `?? README.md|?? docs/reports/${date}-security.md|?? src/ping.js|?? src/users.js`);
check('--strict fails on a verified HIGH, and the old report is kept', devos(['secure', '--full', '--strict'], dir, { env }).status === 1 && t.exists(dir, `docs/reports/${date}-security-2.md`));
r = devos(['secure', '--full', '--budget', 'tokens=100'], dir, { env });
check('a used-up budget is reported as incomplete', r.status === 1 && /incomplete/.test(r.out) && /Not checked \(4\)/.test(read(dir, `docs/reports/${date}-security-3.md`)), r.out);
const many = Array.from({ length: 60 }, (_, i) => ({ file: `${i < 30 ? 'a' : 'b'}/f${i}.js`, size: 100 })).concat([{ file: 'top.js', size: 10 }]);
const units = splitUnits(many);
check('units are small and cover every file once', units.every((u) => u.files.length <= 25) && units.flatMap((u) => u.files).sort().join() === many.map((f) => f.file).sort().join(), JSON.stringify(units.map((u) => [u.name, u.files.length])));
check('a path that leaves the repository is refused', /outside|does not exist/.test(checkPath(dir, [{ file: '../../etc/passwd', line: 1, code: 'root:x:0' }])));
check('the most severe duplicate is kept', dedupe([{ class: 'a', file: 'f', line: 1, severity: 'LOW' }, { class: 'a', file: 'f', line: 2, severity: 'HIGH' }])[0].severity === 'HIGH');

// --- benchmark --harness ---
r = devos(['benchmark', '--harness', 'claude,codex,cursor', '--limit', '2'], dir, { env });
check('two harnesses side by side', r.status === 0 && /Claude Code\s+2\/2\s+200/.test(r.out) && /Codex\s+0\/2\s+70/.test(r.out), r.out);
check('a harness that cannot run is skipped with the reason', /Cursor skipped:/.test(r.out));
const saved = fs.readdirSync(path.join(dir, '.agents/evals/benchmarks'));
const data = t.json(dir, `.agents/evals/benchmarks/${saved[0]}`);
check('the JSON report carries the date', saved[0].startsWith(`harness-${date}`) && data.results.length === 2 && data.results[1].tasks[0].problem === 'answer was: It is 3000', JSON.stringify(data));
check('an unknown harness is an error', devos(['benchmark', '--harness', 'nope'], dir, { env }).status === 1);
r = devos(['benchmark', '--harness', 'claude,codex', '--limit', '1', '--model', 'claude=haiku,codex=mini', '--json'], dir, { env });
check('each harness can be given its own model', r.status === 0 && JSON.parse(r.stdout).results.map((x) => x.model).join() === 'haiku,mini', r.out);
check('a model for a harness that is not running is an error', devos(['benchmark', '--harness', 'claude', '--model', 'codex=mini'], dir, { env }).status === 1);

// --- record ---
write(dir, 'demo.tape', 'Type `ls`\n');
const empty = t.tempDir('empty');
r = devos(['record', 'demo.tape'], dir, { env: { PATH: empty, Path: empty } });
check('without vhs: non-zero exit and an install hint', r.status === 1 && /vhs.*not found/.test(r.out) && /Install: /.test(r.out), r.out);
['ttyd', 'ffmpeg'].forEach((n) => bin.stub(n, ''));
bin.stub('vhs', "const fs = require('fs'); process.argv.forEach((a, i, l) => { if (a === '-o') fs.writeFileSync(l[i + 1], 'x'); });");
r = devos(['record', 'demo.tape'], dir, { env });
check('a tape becomes a GIF and an MP4', r.status === 0 && t.exists(dir, 'docs/demos/out/demo.gif') && t.exists(dir, 'docs/demos/out/demo.mp4'), r.out);
t.done('scan-bench-record');
