'use strict';

// Shared helpers for scripts/tests/*.test.js. Every file here runs on Linux, macOS and Windows,
// so nothing in it may need bash unless it asks needsBash() first.

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const CLI = path.join(ROOT, 'bin', 'devos.js');
const AGENT_VARS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'GEMINI_CLI', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED',
  'CODEX_THREAD_ID', 'CURSOR_AGENT', 'ANTIGRAVITY_AGENT', 'OPENCODE_CLIENT', 'AI_AGENT', 'DEVOS_AGENT_SHELL'];

/** The environment of a person's own terminal, offline. */
const humanEnv = { ...process.env, DEVOS_OFFLINE: '1', NO_COLOR: '1' };
AGENT_VARS.concat(['DEVOS_COMMIT_APPROVED', 'DEVOS_DESTRUCTIVE_APPROVED', 'CLAUDE_PROJECT_DIR', 'GITHUB_TOKEN', 'GH_TOKEN']).forEach((k) => { delete humanEnv[k]; });
const agentEnv = { ...humanEnv, AI_AGENT: 'test' };

let failures = 0;
let count = 0;
function check(label, ok, detail) {
  count++;
  if (ok) { console.log(`[ PASS ] ${label}`); return; }
  failures++;
  console.error(`[ FAIL ] ${label}${detail ? ` | ${String(detail).slice(0, 600)}` : ''}`);
}

const temps = [];
function tempDir(name = 'x') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `devos-test-${name}-`)));
  temps.push(dir);
  return dir;
}

const run = (file, args, opts = {}) => {
  const r = spawnSync(file, args, { encoding: 'utf8', timeout: 60000, input: '', env: humanEnv, ...opts });
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}`, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error };
};
const devos = (args, cwd, opts = {}) => run(process.execPath, [CLI, ...args], { cwd, ...opts, env: { ...humanEnv, ...(opts.env || {}) } });
const git = (cwd, ...args) => run('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd });

/** A fresh git project with Dev-OS in it. */
function project(args = [], name = 'p') {
  const dir = tempDir(name);
  git(dir, 'init', '-q', '-b', 'main');
  const r = devos(['init', '--existing', '--yes', '--quiet', ...args], dir);
  if (r.status !== 0) check('devos init in a scratch project', false, r.out);
  return dir;
}

function write(dir, rel, text) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const json = (dir, rel) => JSON.parse(read(dir, rel));
const exists = (dir, rel) => fs.existsSync(path.join(dir, rel));

/**
 * A folder to put first on PATH, with fake programs written in JavaScript.
 * stub('claude', 'process.stdout.write(...)')
 */
function fakeBin() {
  const dir = tempDir('bin');
  return {
    dir,
    env: { PATH: `${dir}${path.delimiter}${process.env.PATH}` },
    stub(name, source) {
      const script = path.join(dir, `${name}.stub.js`);
      fs.writeFileSync(script, source);
      if (process.platform === 'win32') fs.writeFileSync(path.join(dir, `${name}.cmd`), `@echo off\r\n"%~dp0\\node.exe" "%~dp0\\${name}.stub.js" %*\r\n`);
      else fs.writeFileSync(path.join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
    }
  };
}

/** Run one hook the way a harness does: through the launcher, with JSON on stdin. */
function hook(cwd, script, payload, harness = 'claude', opts = {}) {
  return run(process.execPath, [path.join(cwd, '.agents', 'hooks', 'run.js'), script, harness], { cwd, input: JSON.stringify(payload), ...opts, env: { ...humanEnv, ...(opts.env || {}) } });
}

function cleanup() {
  temps.splice(0).forEach((d) => { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* Windows may still hold a file */ } });
}

function done(name) {
  cleanup();
  console.log(failures ? `[ FAIL ] ${name}: ${failures} of ${count} failed` : `[ OK ] ${name}: ${count} passed`);
  process.exitCode = failures ? 1 : 0;
}

module.exports = { ROOT, CLI, check, tempDir, run, devos, git, project, write, read, json, exists, fakeBin, hook, cleanup, done, humanEnv, agentEnv };
