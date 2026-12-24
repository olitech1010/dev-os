#!/usr/bin/env node
'use strict';

// commit.sh for shells that cannot start a .sh file (Windows PowerShell and cmd.exe). Same
// arguments, same checks: this only finds bash and starts the script.
//
//   node .agents/scripts/commit.js                       human: type 'approve'
//   node .agents/scripts/commit.js --agent "<message>"   agent: the human approves the prompt

const fs = require('fs');
const path = require('path');
const { runScript } = require('./run.js');

const root = path.resolve(__dirname, '..', '..');
const real = (p) => { try { return fs.realpathSync.native(p); } catch (e) { return path.resolve(p); } };
if (real(process.cwd()) !== real(root)) {
  console.error('[ FAIL ] Run exactly: node .agents/scripts/commit.js from the repository root.');
  process.exit(1);
}
process.exit(runScript('commit.sh', process.argv.slice(2), {
  cwd: root,
  scriptArg: '.agents/scripts/commit.sh',
  env: { DEVOS_COMMIT_LAUNCHER: 'js' }
}));
