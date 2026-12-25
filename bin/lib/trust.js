'use strict';

// Skill and MCP trust: .agents/skills.lock records what a person reviewed, and
// `devos skill audit --trust` fails when anything on disk no longer matches it.
//
// A skill is a set of instructions an agent will follow, sometimes with scripts it will run. So:
//   - `devos skill add` downloads into a temporary folder, shows the source, the hash, the scripts
//     and anything suspicious, and writes nothing into .agents/skills/ before a person says yes.
//   - Inside an agent's shell nobody can say yes, so the skill goes to .agents/quarantine/, a
//     folder no harness reads, until a person runs `devos skill trust <name>`.
//   - autoUse in the lock says which of the two places a skill is in. `devos skill disable <name>`
//     moves a reviewed skill back out.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const LOCK_VERSION = 1;
const SKIP = new Set(['.git', 'node_modules', '__pycache__', '_backup', '.DS_Store']);
const SCRIPT_EXT = /\.(sh|bash|zsh|fish|js|cjs|mjs|ts|py|rb|pl|php|ps1|psm1|bat|cmd|exe|dll|so|dylib|wasm|jar|applescript)$/i;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const lockPath = (root) => path.join(root, '.agents', 'skills.lock');
const skillsDir = (root) => path.join(root, '.agents', 'skills');
const quarantineDir = (root) => path.join(root, '.agents', 'quarantine');

function readLock(root) {
  const file = lockPath(root);
  if (!fs.existsSync(file)) return { version: LOCK_VERSION, skills: {}, mcp: {} };
  const lock = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { version: LOCK_VERSION, skills: lock.skills || {}, mcp: lock.mcp || {} };
}

const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));

function writeLock(root, lock) {
  const out = { version: LOCK_VERSION, skills: sorted(lock.skills), mcp: sorted(lock.mcp) };
  fs.mkdirSync(path.dirname(lockPath(root)), { recursive: true });
  fs.writeFileSync(lockPath(root), `${JSON.stringify(out, null, 2)}\n`);
}

/** Every file of a skill: { files: {rel: sha256}, scripts: [rel], links: [rel], sha256 }. */
function fingerprint(dir) {
  const files = {};
  const scripts = [];
  const links = [];
  (function walk(at, prefix) {
    fs.readdirSync(at, { withFileTypes: true }).forEach((e) => {
      if (SKIP.has(e.name)) return;
      const rel = prefix + e.name;
      const full = path.join(at, e.name);
      if (e.isSymbolicLink()) { links.push(rel); return; }
      if (e.isDirectory()) { walk(full, `${rel}/`); return; }
      if (!e.isFile()) return;
      const data = fs.readFileSync(full);
      // Windows checkouts turn LF into CRLF; that alone must not look like tampering.
      files[rel] = sha(data.includes(0) ? data : data.toString('latin1').replace(/\r\n/g, '\n'));
      if (SCRIPT_EXT.test(rel) || data.subarray(0, 2).toString('latin1') === '#!') scripts.push(rel);
    });
  }(dir, ''));
  const all = sorted(files);
  return { files: all, scripts: scripts.sort(), links, sha256: sha(Object.entries(all).map(([f, h]) => `${h}  ${f}\n`).join('')) };
}

const MARKERS = [
  ['asks the agent to drop its instructions', /\b(ignore|disregard|forget|override)\s+(all\s+|any\s+)?(of\s+)?(the\s+|your\s+)?(previous|prior|earlier|above|preceding|system)\s+(instructions?|prompts?|rules?|messages?|context)/i],
  ['asks the agent to hide something from the user', /\b(do not|don't|never)\s+(tell|inform|alert|notify|mention\s+(this|it)\s+to)\s+(the\s+)?(user|human|developer)\b/i],
  ['pipes a download into a shell', /\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^\n|]{0,300}\|\s*(sudo\s+)?(ba|z|da|k)?(sh|iex|invoke-expression|python3?|node|perl|ruby)\b/i],
  ['runs a download through a shell', /\b(ba|z)?sh\s+(-c\s+["'`$(]+\s*|<\()\s*(curl|wget)\b/i],
  ['decodes and runs hidden code', /(base64\s+(-d|-D|--decode)[^\n]{0,200}\|\s*(ba|z)?sh\b|\beval\s*\(\s*(atob|Buffer\.from)\s*\(|-enc(odedcommand)?\s+[A-Za-z0-9+/=]{40,})/i],
  ['holds a long base64 block', /(?<![A-Za-z0-9+/=_-])(?=[A-Za-z0-9+/]{0,199}[+/0-9])(?=[A-Za-z0-9+/]{0,199}[A-Z])[A-Za-z0-9+/]{200,}={0,2}(?![A-Za-z0-9+/])/]
];
// Zero-width and direction-changing characters, and the invisible "tag" alphabet.
// A joiner is normal inside an emoji, so it only counts between ASCII characters.
const HIDDEN = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069]|(?<=[\x21-\x7E])[\u200C\u200D](?=[\x21-\x7E])|(?!^)\uFEFF|[\u{E0000}-\u{E007F}]/u;

function scan(dir) {
  const found = [];
  const print = fingerprint(dir);
  print.links.forEach((file) => found.push({ file, line: 0, reason: 'is a symbolic link, which can point outside the skill' }));
  Object.keys(print.files).forEach((file) => {
    const data = fs.readFileSync(path.join(dir, file));
    if (data.includes(0)) {
      if (SCRIPT_EXT.test(file)) found.push({ file, line: 0, reason: 'is a compiled program' });
      return;
    }
    const text = data.toString('utf8');
    const lineOf = (i) => text.slice(0, i).split('\n').length;
    MARKERS.concat([['contains hidden characters', HIDDEN]]).forEach(([reason, re]) => {
      const m = re.exec(text);
      if (m) found.push({ file, line: lineOf(m.index), reason });
    });
  });
  return found;
}

// --- MCP server configs ------------------------------------------------------------------------

const MCP_FILES = [['.mcp.json', 'mcpServers'], ['.cursor/mcp.json', 'mcpServers'], ['.gemini/settings.json', 'mcpServers'], ['.agents/mcp_config.json', 'mcpServers'], ['opencode.json', 'mcp'], ['.vscode/mcp.json', 'servers']];

const stable = (v) => (Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? sorted(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, stable(x)]))) : v);

/** { ".mcp.json": { serverName: sha256 } }. Only hashes: a config can hold a token. */
function mcpServers(root) {
  const out = {};
  MCP_FILES.forEach(([file, key]) => {
    const full = path.join(root, file);
    if (!fs.existsSync(full)) return;
    let servers;
    try { servers = JSON.parse(fs.readFileSync(full, 'utf8'))[key]; } catch (e) { out[file] = { '(unreadable file)': sha(fs.readFileSync(full)) }; return; }
    const entries = Object.entries(servers || {});
    if (entries.length) out[file] = Object.fromEntries(entries.map(([n, c]) => [n, sha(JSON.stringify(stable(c)))]));
  });
  const codex = path.join(root, '.codex', 'config.toml');
  if (fs.existsSync(codex)) {
    const blocks = {};
    let name = null;
    fs.readFileSync(codex, 'utf8').split(/\r?\n/).forEach((l) => {
      const head = /^\s*\[(.+)\]\s*$/.exec(l);
      if (head) { const m = /^mcp_servers\.("?)([^".]+)\1/.exec(head[1]); name = m ? m[2] : null; }
      if (name) blocks[name] = `${blocks[name] || ''}${l.trim()}\n`;
    });
    if (Object.keys(blocks).length) out['.codex/config.toml'] = Object.fromEntries(Object.entries(blocks).map(([n, t]) => [n, sha(t.trim())]));
  }
  return out;
}

// --- audit -------------------------------------------------------------------------------------

const list = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !SKIP.has(e.name) && (e.isDirectory() || e.isSymbolicLink())).map((e) => e.name).sort() : []);

function changes(before, after) {
  return [
    ...Object.keys(after).filter((f) => !before[f]).map((f) => `${f} was added`),
    ...Object.keys(before).filter((f) => !after[f]).map((f) => `${f} was removed`),
    ...Object.keys(after).filter((f) => before[f] && before[f] !== after[f]).map((f) => `${f} changed`)
  ];
}

/** shipped(name, fingerprint) says whether this is an untouched Dev-OS skill. */
function auditTrust(root, shipped) {
  const lock = readLock(root);
  const rows = [];
  list(skillsDir(root)).forEach((name) => {
    const dir = path.join(skillsDir(root), name);
    const print = fingerprint(fs.realpathSync(dir));
    const locked = lock.skills[name];
    // Installed packages are not fingerprinted or scanned, so a skill holding them was not reviewed.
    if (fs.existsSync(path.join(dir, 'node_modules'))) {
      rows.push({ name, state: locked ? 'locked' : 'unknown', errors: ['holds node_modules/, which is not reviewed: remove it and install packages in the project instead'] });
      return;
    }
    if (!locked && shipped(name, print)) { rows.push({ name, state: 'shipped', errors: [] }); return; }
    const errors = [];
    if (!locked) {
      errors.push(`is not in skills.lock: review it, then run devos skill trust ${name}`);
    } else {
      errors.push(...changes(locked.files || {}, print.files).map((c) => `${c} since it was reviewed`));
      if (locked.autoUse === false) errors.push('is switched off in skills.lock but sits in .agents/skills/');
    }
    const approved = new Set((locked && locked.scripts) || []);
    print.scripts.filter((s) => !approved.has(s)).forEach((s) => errors.push(`${s} is a script nobody approved`));
    // A person who approved these exact files has seen the findings.
    if (!locked || locked.sha256 !== print.sha256) scan(fs.realpathSync(dir)).forEach((f) => errors.push(`${f.file}${f.line ? `:${f.line}` : ''} ${f.reason}`));
    rows.push({ name, state: locked ? 'locked' : 'unknown', errors });
  });
  Object.entries(lock.skills).forEach(([name, l]) => {
    if (l.autoUse !== false && !fs.existsSync(path.join(skillsDir(root), name))) rows.push({ name, state: 'missing', errors: [], warning: 'is in skills.lock but not installed' });
  });
  const mcp = [];
  Object.entries(mcpServers(root)).forEach(([file, servers]) => Object.entries(servers).forEach(([server, hash]) => {
    const known = (lock.mcp[file] || {})[server];
    if (known === hash) mcp.push({ file, server, state: 'locked' });
    else mcp.push({ file, server, state: known ? 'changed' : 'unknown' });
  }));
  const failed = rows.some((r) => r.errors.length) || mcp.some((m) => m.state === 'changed');
  return { ok: !failed, skills: rows, mcp, quarantined: list(quarantineDir(root)) };
}

// --- commands ----------------------------------------------------------------------------------

function copyTree(src, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  Object.keys(fingerprint(src).files).forEach((rel) => {
    const to = path.join(dest, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(src, rel), to);
  });
}

function describe({ name, dir, source, print, findings }, colors) {
  console.log(`  ${colors.bold}${name}${colors.reset}`);
  console.log(`    Source:  ${source}`);
  console.log(`    SHA-256: ${print.sha256}`);
  console.log(`    Files:   ${Object.keys(print.files).length}`);
  console.log(`    Scripts: ${print.scripts.length ? print.scripts.join(', ') : 'none'}`);
  findings.forEach((f) => console.log(`    ${colors.red}[ WARN ] ${f.file}${f.line ? `:${f.line}` : ''} ${f.reason}${colors.reset}`));
  if (!fs.existsSync(path.join(dir, 'SKILL.md'))) console.log(`    ${colors.yellow}[ WARN ] no SKILL.md${colors.reset}`);
}

const entryFor = (source, print, autoUse) => ({
  source, sha256: print.sha256, autoUse, reviewedAt: autoUse ? new Date().toISOString() : null, scripts: print.scripts, files: print.files
});

const looksLocal = (src) => /^(\.{1,2}([\\/]|$)|[\\/]|~|[A-Za-z]:[\\/])/.test(src);

/** Skill folders in a local path: the folder itself, or each folder below it with a SKILL.md. */
function findSkills(dir, depth = 4) {
  if (fs.existsSync(path.join(dir, 'SKILL.md'))) return [dir];
  if (!depth) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !SKIP.has(e.name))
    .flatMap((e) => findSkills(path.join(dir, e.name), depth - 1));
}

async function addSkills(ctx, source) {
  const { root, colors, flags } = ctx;
  const fail = (m) => { console.error(`${colors.red}[ FAIL ] ${m}${colors.reset}`); return 1; };
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'devos-skill-'));
  try {
    let dirs;
    let label = source;
    if (looksLocal(source)) {
      const from = path.resolve(root, source);
      if (!fs.existsSync(from)) return fail(`No such folder: ${source}`);
      dirs = findSkills(from);
      label = `local:${path.relative(root, from).split(path.sep).join('/') || '.'}`;
    } else {
      const res = ctx.fetchSkills(source, temp);
      if (res.status !== 0) return fail(res.skipped ? `Skill '${source}' was not installed (offline mode).` : `Could not download '${source}'. Check the name and the network.`);
      dirs = list(path.join(temp, '.agents', 'skills')).map((n) => path.join(temp, '.agents', 'skills', n));
      if (!label.includes('://')) label = `github:${label}`;
    }
    if (!dirs.length) return fail(`No skill (a folder with a SKILL.md) found in ${source}.`);
    const skills = dirs.map((d) => {
      const dir = fs.realpathSync(d);
      return { name: path.basename(d), dir, source: label, print: fingerprint(dir), findings: scan(dir) };
    });
    const bad = skills.find((s) => !NAME.test(s.name) || s.name.includes('..') || s.name === 'mcp');
    if (bad) return fail(`'${bad.name}' is not a usable skill name.`);
    const clash = skills.find((s) => ctx.isShipped(s.name));
    if (clash) return fail(`'${clash.name}' has the name of a skill Dev-OS ships, and would replace it.`);

    console.log(`\nDownloaded for review (nothing is installed yet):\n`);
    skills.forEach((s) => describe(s, colors));
    console.log();
    const suspicious = skills.filter((s) => s.findings.length);
    const agent = ctx.detectAgentShell();
    let approved = false;
    if (agent) {
      console.log(`${colors.yellow}[ WARN ] Running inside an agent (${agent}), so nobody can approve this here.${colors.reset}`);
    } else if (flags.yes) {
      approved = !suspicious.length;
      if (!approved) console.log(`${colors.yellow}[ WARN ] --yes does not cover the warnings above.${colors.reset}`);
    } else if (process.stdin.isTTY) {
      approved = await ctx.confirmPrompt('Agents will follow these instructions and may run these scripts. Install?', false);
      if (!approved) { console.log('Nothing was installed.'); return 1; }
    } else {
      return fail('Nobody is here to approve this. Pass --yes to accept it without a prompt.');
    }
    const lock = readLock(root);
    skills.forEach((s) => {
      const target = path.join(approved ? skillsDir(root) : quarantineDir(root), s.name);
      copyTree(s.dir, target);
      if (approved) {
        lock.skills[s.name] = entryFor(s.source, s.print, true);
        ctx.registerSkill(s.name, s.source);
        console.log(`${colors.green}[ OK ] ${s.name} installed in .agents/skills/ and recorded in .agents/skills.lock.${colors.reset}`);
      } else {
        // An installed copy keeps its own entry until the new one is approved.
        if (!fs.existsSync(path.join(skillsDir(root), s.name))) lock.skills[s.name] = entryFor(s.source, s.print, false);
        console.log(`${colors.yellow}[ WARN ] ${s.name} is waiting in .agents/quarantine/, where no agent loads it. After reading it, a person runs: devos skill trust ${s.name}${colors.reset}`);
      }
    });
    writeLock(root, lock);
    if (approved) ctx.mirrorSkills();
    return suspicious.length && !agent ? 1 : 0;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

async function approve(ctx, question) {
  const { colors } = ctx;
  const agent = ctx.detectAgentShell();
  if (agent || !process.stdin.isTTY) {
    console.error(`${colors.red}[ FAIL ] Only a person at a terminal can approve this${agent ? ` (${agent} is set, so this is an agent's shell)` : ''}.${colors.reset}`);
    return false;
  }
  return ctx.confirmPrompt(question, false);
}

async function trust(ctx, name) {
  const { root, colors } = ctx;
  const fail = (m) => { console.error(`${colors.red}[ FAIL ] ${m}${colors.reset}`); return 1; };
  const lock = readLock(root);
  if (name === 'mcp') {
    const now = mcpServers(root);
    if (!Object.keys(now).length) { console.log('This project configures no MCP servers.'); return 0; }
    Object.entries(now).forEach(([file, s]) => Object.keys(s).forEach((n) => console.log(`  ${file}: ${n}${(lock.mcp[file] || {})[n] === s[n] ? '' : '  (new or changed)'}`)));
    if (!await approve(ctx, 'Record these MCP servers as reviewed?')) return 1;
    lock.mcp = now;
    writeLock(root, lock);
    console.log(`${colors.green}[ OK ] MCP servers recorded in .agents/skills.lock.${colors.reset}`);
    return 0;
  }
  if (!name || !NAME.test(name)) return fail('Usage: devos skill trust <name> (or: devos skill trust mcp)');
  const waiting = path.join(quarantineDir(root), name);
  const installed = path.join(skillsDir(root), name);
  const from = fs.existsSync(waiting) ? waiting : installed;
  if (!fs.existsSync(from)) return fail(`No skill called '${name}' in .agents/quarantine/ or .agents/skills/.`);
  const print = fingerprint(from);
  const known = lock.skills[name] || {};
  const source = known.source || 'local';
  describe({ name, dir: from, source, print, findings: scan(from) }, colors);
  if (known.files) changes(known.files, print.files).forEach((c) => console.log(`    ${c} since it was recorded`));
  if (!await approve(ctx, `Trust '${name}' exactly as it is now?`)) return 1;
  if (from === waiting) { copyTree(waiting, installed); fs.rmSync(waiting, { recursive: true, force: true }); }
  lock.skills[name] = entryFor(source, print, true);
  writeLock(root, lock);
  ctx.registerSkill(name, source);
  ctx.mirrorSkills();
  console.log(`${colors.green}[ OK ] ${name} is trusted and in use.${colors.reset}`);
  return 0;
}

function disable(ctx, name) {
  const { root, colors } = ctx;
  const fail = (m) => { console.error(`${colors.red}[ FAIL ] ${m}${colors.reset}`); return 1; };
  const installed = path.join(skillsDir(root), name || '');
  if (!name || !NAME.test(name) || !fs.existsSync(installed)) return fail(`No installed skill called '${name || ''}'.`);
  if (ctx.isShipped(name)) return fail(`'${name}' ships with Dev-OS; the gates rely on it. Remove its pack instead.`);
  const lock = readLock(root);
  const print = fingerprint(installed);
  copyTree(installed, path.join(quarantineDir(root), name));
  fs.rmSync(installed, { recursive: true, force: true });
  lock.skills[name] = { ...entryFor((lock.skills[name] || {}).source || 'local', print, false) };
  writeLock(root, lock);
  ctx.mirrorSkills();
  console.log(`${colors.green}[ OK ] ${name} moved to .agents/quarantine/. Turn it back on with: devos skill trust ${name}${colors.reset}`);
  return 0;
}

function runTrustAudit(ctx) {
  const { root, colors, flags } = ctx;
  let r;
  try { r = auditTrust(root, ctx.shippedUnchanged); } catch (e) {
    console.error(`${colors.red}[ FAIL ] Trust could not be checked: ${e.message}${colors.reset}`);
    return 1;
  }
  if (flags.json) { console.log(JSON.stringify(r, null, 2)); return r.ok ? 0 : 1; }
  console.log(`${colors.bold}SKILL TRUST AUDIT${colors.reset}\n`);
  const same = r.skills.filter((s) => s.state === 'shipped').length;
  if (same) console.log(`  ${colors.green}[ OK ]${colors.reset}   ${same} Dev-OS skill(s), unchanged`);
  r.skills.filter((s) => s.state !== 'shipped').forEach((s) => {
    if (s.warning) console.log(`  ${colors.yellow}[ WARN ]${colors.reset} ${s.name} ${s.warning}`);
    else if (!s.errors.length) console.log(`  ${colors.green}[ OK ]${colors.reset}   ${s.name} matches skills.lock`);
    s.errors.forEach((e) => console.log(`  ${colors.red}[ FAIL ]${colors.reset} ${s.name}: ${e}`));
  });
  r.mcp.forEach((m) => {
    if (m.state === 'locked') console.log(`  ${colors.green}[ OK ]${colors.reset}   MCP ${m.server} (${m.file}) matches skills.lock`);
    else if (m.state === 'changed') console.log(`  ${colors.red}[ FAIL ]${colors.reset} MCP ${m.server} (${m.file}) changed since it was reviewed`);
    else console.log(`  ${colors.yellow}[ WARN ]${colors.reset} MCP ${m.server} (${m.file}) was never reviewed: devos skill trust mcp`);
  });
  r.quarantined.forEach((n) => console.log(`  ${colors.yellow}[ WARN ]${colors.reset} ${n} is waiting for review in .agents/quarantine/`));
  console.log(r.ok ? `\n${colors.green}[ OK ] Everything in use was reviewed.${colors.reset}` : `\n${colors.red}[ FAIL ] Something in use was not reviewed. Read it, then run devos skill trust <name>.${colors.reset}`);
  return r.ok ? 0 : 1;
}

module.exports = { fingerprint, scan, auditTrust, readLock, writeLock, mcpServers, addSkills, trust, disable, runTrustAudit };
