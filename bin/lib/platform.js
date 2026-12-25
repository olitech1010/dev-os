'use strict';

// Finding and starting programs the same way on Linux, macOS and Windows. Zero dependencies.
//
// Three Windows facts shape this file. `which` does not exist there. A program installed by npm
// is a .cmd shim, which Node cannot spawn without a shell. And `bash` on PATH is often the WSL
// stub, which .agents/hooks/run.js knows how to avoid.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { resolveHookShell } = require('../../.agents/hooks/run.js');

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } };
const isRunnable = (p) => {
  if (!isFile(p)) return false;
  if (process.platform === 'win32') return true;
  try { fs.accessSync(p, fs.constants.X_OK); return true; } catch (e) { return false; }
};

/** Absolute path of a program on PATH, or null. Pure over (platform, env, exists) for tests. */
function findOnPath(name, { platform = process.platform, env = process.env, exists = isRunnable } = {}) {
  const win = platform === 'win32';
  const p = win ? path.win32 : path.posix;
  const dirs = String(env.PATH || env.Path || '').split(win ? ';' : ':').filter(Boolean);
  const exts = win ? String(env.PATHEXT || '.EXE;.CMD;.BAT').toLowerCase().split(';').filter((e) => /^\.(exe|cmd|bat|com)$/.test(e)) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = p.join(dir, name + ext);
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * What to spawn for a resolved program: { file, prefix }. An npm .cmd shim is unwrapped to the
 * script it starts, so arguments are passed as an array and cmd.exe never parses them. That
 * matters: a prompt or an issue title may contain & or %, and must not become a command.
 *
 * Shims first test for a node.exe beside them, so that name is never the answer. npm's own
 * npm.cmd and npx.cmd are written by hand and keep their script in a variable.
 */
function unwrapShim(file, read = (f) => fs.readFileSync(f, 'utf8')) {
  if (!/\.(cmd|bat)$/i.test(file)) return { file, prefix: [] };
  let text = '';
  try { text = read(file); } catch (e) { return null; }
  const name = path.win32.basename(file).slice(0, 3).toUpperCase();
  const own = new RegExp(`SET "${name === 'NPX' ? 'NPX' : 'NPM'}_CLI_JS=%~dp0\\\\?([^"%]+\\.js)"`, 'i');
  const quoted = [...text.matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+\.(?:c?js|mjs|exe))"/gi)].map((x) => x[1]);
  const script = (own.exec(text) || [])[1] || quoted.find((x) => !/(^|\\)node\.exe$/i.test(x));
  if (!script) return null;
  const target = path.win32.join(path.win32.dirname(file), script);
  return /\.exe$/i.test(target) ? { file: target, prefix: [] } : { file: process.execPath, prefix: [target] };
}

/** spawnSync for a program found on PATH. status is null and error is set when it cannot start. */
function runTool(name, args, options = {}) {
  const found = findOnPath(name, { env: options.env || process.env });
  const target = found && unwrapShim(found);
  if (!target) {
    return { status: null, stdout: '', stderr: '', error: new Error(found ? `cannot start ${found} safely` : `${name} is not installed`) };
  }
  return spawnSync(target.file, [...target.prefix, ...args], options);
}

/** Run a shell script with the same bash the hooks use. */
function runBash(script, args, options = {}) {
  const shell = resolveHookShell(process.platform, options.env || process.env);
  if (!shell) {
    return { status: null, stdout: '', stderr: '', error: new Error('no bash found; install Git for Windows or set DEVOS_SHELL') };
  }
  return spawnSync(shell, [String(script).replace(/\\/g, '/'), ...args], options);
}

module.exports = { findOnPath, unwrapShim, runTool, runBash };
