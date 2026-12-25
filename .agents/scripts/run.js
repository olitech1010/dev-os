#!/usr/bin/env node
'use strict';

/**
 * Runs a Dev-OS shell script from any shell on any platform.
 *
 *   node .agents/scripts/run.js ui-taste-check src/
 *   node .agents/scripts/run.js humanize-check docs/PLAN.md
 *
 * PowerShell and cmd.exe cannot start a .sh file, so on Windows the plain
 * `.agents/scripts/<name>.sh` spelling opens a file picker or fails. Node finds the bash that
 * ships with Git for Windows (the same lookup the hooks use) and passes everything through.
 * Commits have their own launcher, commit.js, because the approval prompt matches on it.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { resolveHookShell } = require('../hooks/run.js');

function runScript(name, args, options = {}) {
  const file = path.join(__dirname, name);
  if (!fs.existsSync(file)) {
    console.error(`[ FAIL ] No such Dev-OS script: ${name}`);
    return 1;
  }
  const shell = resolveHookShell(process.platform, process.env);
  if (!shell) {
    console.error('[ FAIL ] No bash found. Install Git for Windows (it ships bash) or set DEVOS_SHELL to a bash executable.');
    return 1;
  }
  const res = spawnSync(shell, [options.scriptArg || file.replace(/\\/g, '/'), ...args], {
    stdio: 'inherit',
    cwd: options.cwd || process.cwd(),
    env: Object.assign({}, process.env, options.env || {})
  });
  if (res.error) {
    console.error(`[ FAIL ] Could not start ${shell}: ${res.error.message}`);
    return 1;
  }
  return typeof res.status === 'number' ? res.status : 1;
}

if (require.main === module) {
  const scripts = fs.readdirSync(__dirname).filter((f) => f.endsWith('.sh') && f !== 'commit.sh').map((f) => f.slice(0, -3));
  const [raw, ...rest] = process.argv.slice(2);
  const name = String(raw || '').replace(/\.sh$/, '');
  if (name === 'commit') {
    console.error('[ FAIL ] Commits go through: node .agents/scripts/commit.js');
    process.exit(1);
  }
  if (!scripts.includes(name)) {
    console.error(`Usage: node .agents/scripts/run.js <${scripts.join('|')}> [args]`);
    process.exit(1);
  }
  process.exit(runScript(`${name}.sh`, rest));
}

module.exports = { runScript };
