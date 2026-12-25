'use strict';

// devos record <file.tape>: render a scripted terminal session with vhs
// (https://github.com/charmbracelet/vhs). vhs is never bundled or installed from here.

const fs = require('fs');
const path = require('path');
const { findOnPath, runTool } = require('./platform.js');

const GIF_LIMIT = 2 * 1024 * 1024;

function installHint() {
  if (process.platform === 'darwin') return 'brew install vhs';
  if (process.platform === 'win32') return 'winget install charmbracelet.vhs';
  return 'go install github.com/charmbracelet/vhs@latest   (it also needs ttyd and ffmpeg on the PATH)';
}

function runRecord({ root, positional, colors }) {
  const fail = (m) => { console.error(`${colors.red}[ FAIL ] ${m}${colors.reset}`); return 1; };
  const tape = positional[0];
  if (!tape) return fail('Usage: devos record <file.tape>   (examples are in docs/demos/)');
  const file = path.resolve(root, tape);
  if (!fs.existsSync(file)) return fail(`${tape} does not exist.`);
  const missing = ['vhs', 'ttyd', 'ffmpeg'].filter((b) => !findOnPath(b));
  if (missing.length) return fail(`${missing.join(', ')} not found. devos record renders with vhs.\n         Install: ${installHint()}\n         Details: https://github.com/charmbracelet/vhs#installation`);

  const out = path.join(root, 'docs', 'demos', 'out');
  fs.mkdirSync(out, { recursive: true });
  const name = path.basename(file).replace(/\.tape$/, '');
  const targets = ['gif', 'mp4'].map((ext) => path.join(out, `${name}.${ext}`));
  const started = Date.now();
  const r = runTool('vhs', [file, ...targets.flatMap((t) => ['-o', path.relative(root, t).replace(/\\/g, '/')])], { cwd: root, stdio: 'inherit' });
  const written = targets.filter((t) => fs.existsSync(t) && fs.statSync(t).mtimeMs >= started - 2000 && fs.statSync(t).size > 0);
  if (r.status !== 0 || written.length !== targets.length) return fail(`vhs did not finish ${tape}${r.error ? `: ${r.error.message}` : ''}. Its own message is above.`);
  written.forEach((t) => {
    const size = fs.statSync(t).size;
    console.log(`${colors.green}[ OK ] ${path.relative(root, t)}${colors.reset} (${(size / 1024 / 1024).toFixed(2)} MB)`);
    if (t.endsWith('.gif') && size > GIF_LIMIT) console.log(`${colors.yellow}[ WARN ] The GIF is over 2 MB. Shorten the tape, or lower Framerate, Width or Height.${colors.reset}`);
  });
  return 0;
}

module.exports = { runRecord };
