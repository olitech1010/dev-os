'use strict';

// devos benchmark --harness claude,codex: the same small tasks through each installed agent CLI,
// checked by a script, with pass rate, tokens and wall time side by side.
//
// Each task runs in its own temporary folder. Harnesses run at the same time as each other; the
// tasks of one harness run one after another, so a harness never slows itself down.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { ADAPTERS, harnessStatus, runHarness } = require('./harness-exec.js');

const TASK_TIMEOUT_MS = 300000;

function loadTasks(root, packageDir) {
  const file = [path.join(root, '.agents', 'evals', 'harness-tasks.json'), path.join(packageDir, '.agents', 'evals', 'harness-tasks.json')].find((f) => fs.existsSync(f));
  if (!file) throw new Error('.agents/evals/harness-tasks.json is missing. Run devos update.');
  return JSON.parse(fs.readFileSync(file, 'utf8')).tasks;
}

function verify(task, dir, answer) {
  if (task.answer && !new RegExp(task.answer).test(answer)) return `answer was: ${answer.replace(/\s+/g, ' ').slice(0, 100) || '(empty)'}`;
  if (task.run) {
    const r = spawnSync(process.execPath, ['-e', task.run], { cwd: dir, encoding: 'utf8', timeout: 20000 });
    if (r.status !== 0) return ((r.stderr || '').split('\n').find((l) => /Error/.test(l)) || 'the check failed').slice(0, 160);
  }
  return null;
}

async function runTask(harness, task, model) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devos-bench-'));
  try {
    Object.entries(task.files || {}).forEach(([name, text]) => {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    });
    const r = await runHarness({ harness, prompt: task.prompt, model, cwd: dir, timeoutMs: TASK_TIMEOUT_MS, scratch: true });
    const problem = r.ok ? verify(task, dir, r.text) : r.error;
    return { task: task.id, pass: !problem, problem, ms: r.ms, tokens: r.usage.total, usage: r.usage, costUsd: r.costUsd };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const sum = (rows, k) => (rows.some((r) => r[k] === null) ? null : rows.reduce((n, r) => n + r[k], 0));
const shown = (v, f = (x) => x.toLocaleString('en-US')) => (v === null ? 'not reported' : f(v));

function table(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  return rows.map((r, n) => {
    const line = `  ${r.map((cell, i) => String(cell).padEnd(widths[i])).join('  ')}`.trimEnd();
    return n === 0 ? `${line}\n  ${widths.map((w) => '-'.repeat(w)).join('  ')}` : line;
  }).join('\n');
}

/** "haiku" goes to every harness; "claude=haiku,opencode=opencode/big-pickle" names one each. */
function modelFor(spec, ids) {
  const parts = String(spec || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!parts.some((p) => p.includes('='))) return () => parts[0];
  const named = new Map(parts.map((p) => { const at = p.indexOf('='); return [p.slice(0, at), p.slice(at + 1)]; }));
  const bad = [...named].find(([id, model]) => !ids.includes(id) || !model);
  if (bad) throw new Error(`--model ${bad[0] || '='}: use <harness>=<model> with a harness from --harness (${ids.join(', ')}).`);
  return (id) => named.get(id);
}

async function runBenchmark({ root, packageDir, version, flags, colors }) {
  const ids = [...new Set(String(flags.harness).split(',').map((s) => s.trim()).filter(Boolean))];
  const unknown = ids.filter((id) => !ADAPTERS[id]);
  if (unknown.length) {
    console.error(`${colors.red}[ FAIL ] Unknown harness: ${unknown.join(', ')}. Known: ${Object.keys(ADAPTERS).join(', ')}.${colors.reset}`);
    return 1;
  }
  let model;
  try { model = modelFor(flags.model, ids); } catch (e) { console.error(`${colors.red}[ FAIL ] ${e.message}${colors.reset}`); return 1; }
  let tasks = loadTasks(root, packageDir);
  if (flags.limit > 0) tasks = tasks.slice(0, flags.limit);
  const states = ids.map((id) => harnessStatus(id));
  const say = (m) => { if (!flags.json) console.log(m); };
  states.filter((s) => !s.available).forEach((s) => say(`${colors.yellow}[ WARN ] ${s.name || s.id} skipped: ${s.reason}.${colors.reset}`));
  const ready = states.filter((s) => s.available);
  if (!ready.length) {
    console.error(`${colors.red}[ FAIL ] None of these agent CLIs can run here, so there is nothing to compare.${colors.reset}`);
    return 1;
  }
  say(`Running ${tasks.length} task(s) on ${ready.map((s) => s.name).join(', ')}. This uses your own accounts and tokens.\n`);

  const results = await Promise.all(ready.map(async (s) => {
    const rows = [];
    for (const task of tasks) {
      const r = await runTask(s.id, task, model(s.id));
      rows.push(r);
      say(`  ${r.pass ? `${colors.green}[ OK ]` : `${colors.red}[ FAIL ]`}${colors.reset} ${s.name}: ${task.id}${r.problem ? ` (${r.problem})` : ''}`);
    }
    return { harness: s.id, name: s.name, model: model(s.id) || null, passed: rows.filter((r) => r.pass).length, total: rows.length, tokens: sum(rows, 'tokens'), costUsd: sum(rows, 'costUsd'), ms: sum(rows, 'ms'), tasks: rows };
  }));

  const now = new Date();
  const report = { date: now.toISOString(), devos: version, model: flags.model || null, skipped: states.filter((s) => !s.available).map((s) => ({ harness: s.id, reason: s.reason })), results };
  const dir = path.join(root, '.agents', 'evals', 'benchmarks');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `harness-${now.toISOString().slice(0, 19).replace(/:/g, '')}.json`);
  fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);

  if (flags.json) { console.log(JSON.stringify(report, null, 2)); return 0; }
  const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;
  console.log(`\n${table([['Harness', 'Passed', 'Tokens', 'Time', 'Cost'], ...results.map((r) => [r.name, `${r.passed}/${r.total}`, shown(r.tokens), seconds(r.ms), shown(r.costUsd, (v) => `$${v.toFixed(4)}`)])])}`);
  console.log(`\n${table([['Task', ...results.map((r) => r.name)], ...tasks.map((t, i) => [t.id, ...results.map((r) => { const x = r.tasks[i]; return `${x.pass ? 'pass' : 'fail'} ${shown(x.tokens)} ${seconds(x.ms)}`; })])])}`);
  console.log(`\nTokens are new input plus output, without cache reads. Saved to ${path.relative(root, file)}`);
  return 0;
}

module.exports = { runBenchmark, loadTasks };
