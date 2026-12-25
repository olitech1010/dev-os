'use strict';

// devos check --advisories: compare the installed versions in the project's lockfiles with the
// GitHub Advisory Database (api.github.com/advisories, no account needed).
//
// It sends package names and versions to GitHub and nothing else. Answers are cached for a few
// hours under .agents/telemetry/ (gitignored). DEVOS_ADVISORIES_URL points it at another copy of
// the API, or at a file:// fixture.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const API = 'https://api.github.com/advisories';
const CACHE_HOURS = 6;
const MAX_QUERY = 5000;
const REPORTED = ['critical', 'high'];

const read = (file) => fs.readFileSync(file, 'utf8');

// --- lockfiles: each parser returns [{ name, version }] --------------------------------------

function parsePackageLock(text) {
  const lock = JSON.parse(text);
  const out = [];
  if (lock.packages) {
    Object.entries(lock.packages).forEach(([key, p]) => {
      const at = key.lastIndexOf('node_modules/');
      if (at === -1 || !p.version || p.link) return;
      out.push({ name: p.name || key.slice(at + 13), version: p.version });
    });
    return out;
  }
  const walk = (deps) => Object.entries(deps || {}).forEach(([name, d]) => {
    if (d.version && /^\d/.test(d.version)) out.push({ name, version: d.version });
    walk(d.dependencies);
  });
  walk(lock.dependencies);
  return out;
}

function parsePnpmLock(text) {
  const out = [];
  let inside = false;
  text.split(/\r?\n/).forEach((line) => {
    if (/^\S/.test(line)) inside = /^(packages|snapshots):/.test(line);
    if (!inside) return;
    const key = /^ {2}(['"]?)\/?(@?[^@'"\s(]+(?:\/[^@'"\s(]+)?)[@/](\d[^'"\s(:_]*)[^:]*\1:/.exec(line);
    if (key) out.push({ name: key[2], version: key[3] });
  });
  return out;
}

function parseYarnLock(text) {
  const out = [];
  let name = null;
  text.split(/\r?\n/).forEach((line) => {
    const head = /^"?(@?[^@"\s,]+)@[^\n]*:\s*$/.exec(line);
    if (head) { name = /@(workspace|patch|link|portal|file):/.test(line) ? null : head[1]; return; }
    const v = /^ {2}version:? "?([^"\s]+)"?/.exec(line);
    if (v && name) { out.push({ name, version: v[1] }); name = null; }
  });
  return out;
}

function parseComposerLock(text) {
  const lock = JSON.parse(text);
  return [...(lock.packages || []), ...(lock['packages-dev'] || [])]
    .map((p) => ({ name: p.name, version: String(p.version || '').replace(/^v/, '') }))
    .filter((p) => /^\d/.test(p.version));
}

// poetry.lock and uv.lock are both [[package]] tables with name and version keys.
function parseTomlPackages(text) {
  return text.split(/^\[\[package\]\]\s*$/m).slice(1).map((block) => {
    const get = (k) => (new RegExp(`^${k}\\s*=\\s*"([^"]+)"`, 'm').exec(block) || [])[1];
    return { name: get('name'), version: get('version') };
  }).filter((p) => p.name && p.version);
}

const parseRequirements = (text) => text.split(/\r?\n/)
  .map((l) => /^\s*([A-Za-z0-9._-]+)(?:\[[^\]]*\])?\s*===?\s*([0-9][^\s;#\\]*)/.exec(l))
  .filter(Boolean).map((m) => ({ name: m[1], version: m[2] }));

const LOCKFILES = [
  ['package-lock.json', 'npm', parsePackageLock],
  ['npm-shrinkwrap.json', 'npm', parsePackageLock],
  ['pnpm-lock.yaml', 'npm', parsePnpmLock],
  ['yarn.lock', 'npm', parseYarnLock],
  ['composer.lock', 'composer', parseComposerLock],
  ['poetry.lock', 'pip', parseTomlPackages],
  ['uv.lock', 'pip', parseTomlPackages],
  ['requirements.txt', 'pip', parseRequirements]
];

const canonical = (ecosystem, name) => (ecosystem === 'pip' ? name.toLowerCase().replace(/[-_.]+/g, '-') : name.toLowerCase());

function collectPackages(root) {
  const files = [];
  const problems = [];
  const seen = new Map();
  LOCKFILES.forEach(([file, ecosystem, parse]) => {
    const full = path.join(root, file);
    if (!fs.existsSync(full)) return;
    try {
      const list = parse(read(full));
      files.push({ file, count: list.length });
      list.forEach((p) => seen.set(`${ecosystem} ${canonical(ecosystem, p.name)}@${p.version}`, { ecosystem, ...p }));
    } catch (e) {
      problems.push(`${file} could not be read: ${e.message}`);
    }
  });
  return { files, problems, packages: [...seen.values()] };
}

// --- versions --------------------------------------------------------------------------------

function compareVersions(a, b) {
  const split = (v) => {
    const s = String(v).trim().replace(/^v/, '').replace(/\+.*$/, '');
    const m = /^([0-9.]*[0-9])(.*)$/.exec(s) || [null, '0', s];
    return { nums: m[1].split('.').map(Number), pre: m[2].replace(/^[-._]/, '') };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (d) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  // 1.0.0-rc.1 comes before 1.0.0, but 1.0.0.post1 comes after it.
  if (!x.pre) return /^post/i.test(y.pre) ? -1 : 1;
  if (!y.pre) return /^post/i.test(x.pre) ? 1 : -1;
  return Math.sign(x.pre.localeCompare(y.pre, 'en', { numeric: true }));
}

/** GitHub range syntax: ">= 1.0, < 1.2.3", "= 2.0.0", "<= 3". An unreadable range matches. */
function inRange(version, range) {
  return String(range || '').split(',').map((s) => s.trim()).filter(Boolean).every((part) => {
    const m = /^(>=|<=|>|<|=)?\s*(\S+)$/.exec(part);
    if (!m) return true;
    const c = compareVersions(version, m[2]);
    switch (m[1]) {
      case '>=': return c >= 0;
      case '<=': return c <= 0;
      case '>': return c > 0;
      case '<': return c < 0;
      default: return c === 0;
    }
  });
}

// --- the database ----------------------------------------------------------------------------

function batches(packages) {
  const out = [];
  ['npm', 'composer', 'pip'].forEach((ecosystem) => {
    let current = [];
    let size = 0;
    packages.filter((p) => p.ecosystem === ecosystem).forEach((p) => {
      const spec = `${p.name}@${p.version}`;
      const cost = encodeURIComponent(spec).length + 3;
      if (current.length && (size + cost > MAX_QUERY || current.length >= 900)) { out.push({ ecosystem, specs: current }); current = []; size = 0; }
      current.push(spec);
      size += cost;
    });
    if (current.length) out.push({ ecosystem, specs: current });
  });
  return out;
}

async function fetchAdvisories(packages, { base = process.env.DEVOS_ADVISORIES_URL || API, token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN } = {}) {
  if (base.startsWith('file://')) return JSON.parse(read(require('url').fileURLToPath(base)));
  const all = [];
  for (const { ecosystem, specs } of batches(packages)) {
    for (const severity of REPORTED) {
      let url = `${base}?${new URLSearchParams({ ecosystem, severity, per_page: '100', affects: specs.join(',') })}`;
      while (url) {
        const headers = { accept: 'application/vnd.github+json', 'user-agent': 'devos-cli' };
        // The token only raises the rate limit, and only GitHub itself may see it.
        if (token && url.startsWith('https://api.github.com/')) headers.authorization = `Bearer ${token}`;
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
        if (res.status === 403 || res.status === 429) throw new Error('GitHub refused the request (rate limit, or a network policy); set GITHUB_TOKEN or try later');
        if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}`);
        all.push(...await res.json());
        const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') || '');
        url = next ? next[1] : null;
      }
    }
  }
  return all;
}

function match(packages, advisories) {
  const byName = new Map();
  packages.forEach((p) => {
    const key = `${p.ecosystem} ${canonical(p.ecosystem, p.name)}`;
    byName.set(key, (byName.get(key) || []).concat(p));
  });
  const hits = new Map();
  advisories.forEach((a) => {
    if (!REPORTED.includes(a.severity) || a.withdrawn_at) return;
    (a.vulnerabilities || []).forEach((v) => {
      const eco = v.package && v.package.ecosystem;
      if (!eco) return;
      (byName.get(`${eco} ${canonical(eco, v.package.name)}`) || []).forEach((p) => {
        if (!inRange(p.version, v.vulnerable_version_range)) return;
        const fixed = v.first_patched_version;
        hits.set(`${p.name}@${p.version} ${a.ghsa_id}`, {
          package: p.name, version: p.version, ecosystem: eco, severity: a.severity, id: a.ghsa_id, cve: a.cve_id || null,
          summary: a.summary || '', fixedIn: (fixed && typeof fixed === 'object' ? fixed.identifier : fixed) || null, url: a.html_url || null
        });
      });
    });
  });
  return [...hits.values()].sort((x, y) => REPORTED.indexOf(x.severity) - REPORTED.indexOf(y.severity) || x.package.localeCompare(y.package));
}

const cacheFile = (root) => path.join(root, '.agents', 'telemetry', 'advisories.json');

function sessionNote(findings) {
  if (!findings.length) return '';
  const names = [...new Set(findings.map((f) => `${f.package}@${f.version}`))];
  const n = findings.length;
  return `${n} high or critical ${n === 1 ? 'advisory' : 'advisories'} in ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}, run devos check --advisories`;
}

async function checkAdvisories(root, { offline = false, refresh = false } = {}) {
  const { files, problems, packages } = collectPackages(root);
  const base = { files, problems, packages: packages.length };
  if (!files.length) return { ...base, status: 'no-lockfile', findings: [] };
  const key = crypto.createHash('sha256').update(JSON.stringify(packages)).update(process.env.DEVOS_ADVISORIES_URL || '').digest('hex');
  let cached = null;
  try { cached = JSON.parse(read(cacheFile(root))); } catch (e) { /* no cache */ }
  if (cached && cached.key !== key) cached = null;
  if (cached && !refresh && Date.now() - Date.parse(cached.checkedAt) < CACHE_HOURS * 3600e3) {
    return { ...base, status: 'ok', cached: true, checkedAt: cached.checkedAt, findings: cached.findings };
  }
  let advisories;
  try {
    if (offline) throw new Error('DEVOS_OFFLINE is set');
    advisories = await fetchAdvisories(packages);
  } catch (e) {
    const why = (e.cause && (e.cause.code || e.cause.message)) || e.message;
    return { ...base, status: 'skipped', reason: why, findings: cached ? cached.findings : [], checkedAt: cached ? cached.checkedAt : null };
  }
  const findings = match(packages, advisories);
  const checkedAt = new Date().toISOString();
  if (fs.existsSync(path.join(root, '.agents'))) {
    fs.mkdirSync(path.dirname(cacheFile(root)), { recursive: true });
    fs.writeFileSync(cacheFile(root), `${JSON.stringify({ key, checkedAt, note: sessionNote(findings), findings }, null, 2)}\n`);
  }
  return { ...base, status: 'ok', cached: false, checkedAt, findings };
}

async function runAdvisories({ root, flags, colors, isOffline }) {
  const fixture = (process.env.DEVOS_ADVISORIES_URL || '').startsWith('file://');
  const r = await checkAdvisories(root, { offline: isOffline() && !fixture, refresh: flags.force });
  const strictFail = flags.strict && (r.findings.length > 0 || r.status === 'skipped');
  if (flags.json) {
    console.log(JSON.stringify(r, null, 2));
    return strictFail ? 1 : 0;
  }
  r.problems.forEach((p) => console.log(`${colors.yellow}[ WARN ] ${p}${colors.reset}`));
  if (r.status === 'no-lockfile') {
    console.log(`${colors.yellow}[ WARN ] No lockfile found (${LOCKFILES.map((l) => l[0]).join(', ')}), so there is nothing to check.${colors.reset}`);
    return 0;
  }
  console.log(`Checked ${r.packages} package version(s) from ${r.files.map((f) => f.file).join(', ')}.`);
  if (r.status === 'skipped') {
    console.log(`${colors.yellow}[ WARN ] skipped: no network (${r.reason})${colors.reset}`);
    if (r.checkedAt) console.log(`         Showing the last answer, from ${r.checkedAt}.`);
  }
  r.findings.forEach((f) => {
    console.log(`${f.severity === 'critical' ? colors.red : colors.yellow}[ WARN ] ${f.severity.toUpperCase()} ${f.package}@${f.version}${colors.reset}  ${f.id}${f.cve ? ` (${f.cve})` : ''}`);
    console.log(`         ${f.summary}`);
    console.log(`         ${f.fixedIn ? `Fixed in ${f.fixedIn}` : 'No fixed version yet'}${f.url ? `  ${f.url}` : ''}`);
  });
  if (r.status === 'ok' && !r.findings.length) console.log(`${colors.green}[ OK ] No high or critical advisories${r.cached ? ` (checked ${r.checkedAt})` : ''}.${colors.reset}`);
  if (r.findings.length && !flags.strict) console.log(`\n${colors.gray}Exit code is 0. Pass --strict to fail on findings, for example in CI.${colors.reset}`);
  return strictFail ? 1 : 0;
}

module.exports = { runAdvisories, checkAdvisories, collectPackages, compareVersions, inRange, match, batches, sessionNote,
  parsers: { parsePackageLock, parsePnpmLock, parseYarnLock, parseComposerLock, parseTomlPackages, parseRequirements } };
