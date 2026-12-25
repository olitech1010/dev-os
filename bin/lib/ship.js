'use strict';

// devos ship: a safety check to run before an app goes live.
// Offline and read-only: it reads files and asks git which ones are tracked. Nothing is
// written, nothing is sent anywhere, and no secret value is ever printed.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const MAX_FILES = 20000;
const MAX_SOURCE_BYTES = 1024 * 1024;
const MAX_BUNDLE_BYTES = 8 * 1024 * 1024;

const TEXT = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|html?|json|py|rb|php|go|java|kt|cs|rs|swift|dart|sql|sh|ya?ml|toml|ini|cfg|conf|properties|tf|md|txt|xml|pem|key)$|(?:^|\/)(?:\.env[^/]*|\.npmrc|Dockerfile)$/i;
const SKIP_DIR = new Set(['node_modules', '.git', 'vendor', 'coverage', '.venv', 'venv', '__pycache__', '.agents', '.claude', '.cursor', '.opencode', '.codex', 'target', '.gradle', 'Pods']);
const BUILD_DIRS = ['dist', 'build', 'out', '.next/static', '.output/public', '.svelte-kit/output/client', 'public'];
const BUILT = /(?:^|\/)(?:dist|build|out|\.next\/static|\.output\/public|\.svelte-kit\/output\/client)\//;
const LOCKFILE = /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|composer\.lock)$/;
const ENV_FILE = /(?:^|\/)\.env(?:\.[^/]+)?$/;
const ENV_TEMPLATE = /\.(?:example|sample|template|dist|defaults|schema)$/i;
const TEST_PATH = /(?:^|\/)(?:tests?|__tests__|__mocks__|fixtures|e2e|spec)\/|\.(?:test|spec)\.[a-z]+$/i;

const PUBLIC_VAR = /\b(?:NEXT_PUBLIC|VITE|REACT_APP|EXPO_PUBLIC|NUXT_PUBLIC|GATSBY|VUE_APP|PUBLIC)_[A-Z0-9_]+\b/g;
// Names that are only ever server secrets. Publishable, anon, site and "public" keys are not here.
const SECRET_NAME = /(?:^|_)(?:SECRET|SECRET_KEY|SECRET_ACCESS_KEY|SERVICE_ROLE(?:_KEY)?|PRIVATE_KEY|PASSWORD|DB_PASS|DATABASE_URL)$|SERVICE_ROLE|(?:^|_)(?:OPENAI|ANTHROPIC|GROQ|RESEND|SENDGRID|OPENROUTER|MISTRAL|REPLICATE)(?:_API)?_KEY$/;
const isPublicSecretName = (name) => SECRET_NAME.test(name.replace(/^(?:NEXT_PUBLIC|VITE|REACT_APP|EXPO_PUBLIC|NUXT_PUBLIC|GATSBY|VUE_APP|PUBLIC)_/, ''));

const PLACEHOLDER = /x{5,}|\*{3,}|\.{3}|example|placeholder|your[-_]|change[-_]?me|dummy|fake|sample|redacted|(.)\1{9,}/i;

const KEY_PATTERNS = [
  { label: 'Stripe live secret key', re: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/g },
  { label: 'Supabase secret key', re: /\bsb_secret_[A-Za-z0-9_-]{16,}/g },
  { label: 'AWS access key id', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { label: 'Anthropic API key', re: /\bsk-ant-[A-Za-z0-9_-]{24,}/g },
  { label: 'OpenAI API key', re: /\bsk-(?:proj|svcacct)-[A-Za-z0-9_-]{24,}|\bsk-[A-Za-z0-9]{48}\b/g },
  { label: 'GitHub token', re: /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{60,})\b/g },
  { label: 'Slack token', re: /\bxox[baprs]-\d{8,}-[A-Za-z0-9-]{10,}/g },
  { label: 'SendGrid API key', re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g },
  { label: 'private key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY(?: BLOCK)?-----(?=(?:\\n|\s)+[A-Za-z0-9+/=]{40})/g }
];
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.(eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{16,}/g;
const DB_URL = /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?):\/\/[^\s:/'"`@]*:([^\s'"`@/]{6,})@([A-Za-z0-9.-]+)/g;

/** Every secret found in one line, as labels. The value itself is never returned. */
function secretsIn(line) {
  const found = [];
  for (const { label, re } of KEY_PATTERNS) {
    for (const m of line.matchAll(re)) if (label === 'private key' || !PLACEHOLDER.test(m[0])) found.push({ label });
  }
  for (const m of line.matchAll(JWT)) {
    let claims;
    try { claims = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')); } catch (e) { continue; }
    // "supabase-demo" is the fixed key of a local Supabase, printed in their docs.
    if (claims && claims.role === 'service_role' && claims.iss !== 'supabase-demo') found.push({ label: 'Supabase service_role key' });
  }
  for (const m of line.matchAll(DB_URL)) {
    const [, pass, host] = m;
    const local = /^(?:localhost|127\.|0\.0\.0\.0|host\.docker|db$|database$|postgres$|mysql$|redis$|mongo$|host$)/i.test(host) || !host.includes('.');
    if (local || /[$<>{}[\]%]|^(?:password|postgres|secret|passwd|mypassword)$/i.test(pass) || PLACEHOLDER.test(pass) || /example\./i.test(host)) continue;
    found.push({ label: 'database password in a connection string' });
  }
  return found;
}

function git(root, args) {
  return spawnSync('git', ['-c', 'core.fsmonitor=false', ...args], {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
  });
}

function walk(root, rel, out, skipBuild) {
  if (out.length >= MAX_FILES) return;
  let entries;
  try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch (e) { return; }
  for (const e of entries) {
    const child = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (SKIP_DIR.has(e.name) || (skipBuild && (BUILT.test(`${child}/`) || e.name === '.next'))) continue;
      walk(root, child, out, skipBuild);
    } else if (e.isFile() && out.length < MAX_FILES) out.push(child);
  }
}

/** Files to read, plus what git knows. Links are never followed. */
function collect(root) {
  const list = (args) => {
    const r = git(root, ['ls-files', '-z', ...args]);
    return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : null;
  };
  const tracked = list(['--cached']);
  let files;
  if (tracked) {
    files = tracked.concat(list(['--others', '--exclude-standard']) || []);
    // Ignored env files still matter: a public-prefixed secret in one ends up in the browser.
    for (const dir of new Set(['', ...files.filter((f) => /(?:^|\/)package\.json$/.test(f)).map((f) => path.posix.dirname(f).replace(/^\.$/, ''))])) {
      try {
        for (const n of fs.readdirSync(path.join(root, dir))) if (ENV_FILE.test(n)) files.push(dir ? `${dir}/${n}` : n);
      } catch (e) { /* folder is gone */ }
    }
  } else {
    files = [];
    walk(root, '', files, true);
  }
  // Built output is usually ignored by git, and it is exactly what visitors download.
  const appDirs = new Set(['', ...files.filter((f) => /(?:^|\/)package\.json$/.test(f) && !f.includes('node_modules')).map((f) => path.posix.dirname(f).replace(/^\.$/, ''))]);
  for (const app of appDirs) {
    for (const b of BUILD_DIRS) {
      const dir = app ? `${app}/${b}` : b;
      try { if (!fs.lstatSync(path.join(root, dir)).isDirectory()) continue; } catch (e) { continue; }
      walk(root, dir, files, false);
    }
  }
  const seen = [...new Set(files)].filter((f) => !f.split('/').some((p) => SKIP_DIR.has(p)));
  return { files: seen.slice(0, MAX_FILES), truncated: seen.length > MAX_FILES, tracked: tracked ? new Set(tracked) : null };
}

const blank = (s) => s.replace(/[^\n]/g, ' ');
const lineAt = (text, index) => text.slice(0, index).split('\n').length;
const envEntries = (text) => text.split('\n').map((raw, i) => {
  const m = raw.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
  return m ? { name: m[1], value: m[2].replace(/^(['"])(.*)\1.*$/, '$2').replace(/\s+#.*$/, ''), line: i + 1 } : null;
}).filter(Boolean);

function createReport() {
  const findings = [];
  const seen = new Set();
  return {
    findings,
    add(severity, id, file, line, title, why, fix) {
      const key = `${id}:${file}:${line}:${title}`;
      if (seen.has(key)) return;
      seen.add(key);
      findings.push({ id, severity, file, line, title, why, fix });
    }
  };
}

// ---- checks -----------------------------------------------------------------------------------

function checkEnvTracked(ctx) {
  for (const f of ctx.files) {
    if (!ctx.tracked || !ctx.tracked.has(f) || !ENV_FILE.test(f) || ENV_TEMPLATE.test(f)) continue;
    const text = ctx.read(f);
    if (text === null) continue;
    // Test env files are committed on purpose; only a recognisably live key is serious there.
    const testEnv = /\.env\.(?:test|testing|ci)$/i.test(f);
    const real = envEntries(text).some((e) => e.value && !PLACEHOLDER.test(e.value)
      && (secretsIn(e.value).length || (!testEnv && SECRET_NAME.test(e.name) && !/^(?:password|postgres|secret|test)$/i.test(e.value) && !/@(?:localhost|127\.0\.0\.1|db|postgres)[:/]/.test(e.value))));
    ctx.report.add(real ? 'high' : 'warn', 'env-tracked', f, 1, `${f} is saved in git`,
      real ? 'It holds secrets, and anyone who can see the repository (including its history) can read them.'
        : 'No secret was recognised in it, but env files tend to gain secrets later and git keeps every version.',
      `Run "git rm --cached ${f}", add it to .gitignore, and ${real ? 'change every secret it held (git history still has the old values).' : 'keep a .env.example with empty values instead.'}`);
  }
}

function checkPublicNames(ctx) {
  // One finding per variable, pointing at the env file when there is one.
  const order = [...ctx.files].sort((a, b) => Number(ENV_FILE.test(b)) - Number(ENV_FILE.test(a)));
  const reported = new Set();
  for (const f of order) {
    const env = ENV_FILE.test(f);
    if ((!env && !/\.(?:[cm]?[jt]sx?|vue|svelte|astro|html)$/i.test(f)) || BUILT.test(f) || TEST_PATH.test(f)) continue;
    const text = ctx.read(f);
    if (text === null) continue;
    // NEXT_PUBLIC_FORGOT_PASSWORD=/forgot and VITE_HAS_SECRET=true are settings, not secrets.
    if (env) envEntries(text).forEach((e) => { if (/^(?:true|false|\d+|\/[\w/-]*)$/i.test(e.value)) reported.add(e.name); });
    text.split('\n').forEach((line, i) => {
      if (/^\s*(?:#|\/\/|\*|\/\*)/.test(line)) return;
      for (const [name] of line.matchAll(PUBLIC_VAR)) {
        // PUBLIC_ alone is only a browser prefix when read from an env object (SvelteKit, Astro).
        if (name.startsWith('PUBLIC_') && !env && !/\benv\b/.test(line)) continue;
        if (reported.has(name) || !isPublicSecretName(name)) continue;
        reported.add(name);
        ctx.report.add('high', 'public-secret', f, i + 1, `${name} will be visible to every visitor`,
          'Variables with a public prefix are copied into the JavaScript that browsers download, and this name says it holds a server secret.',
          `Rename it without the public prefix, use it only in server code (an API route or server function), and change the secret if the app was ever deployed.`);
      }
    });
    if (env) {
      for (const e of envEntries(text)) {
        if (!/^(?:NEXT_PUBLIC|VITE|REACT_APP|EXPO_PUBLIC|NUXT_PUBLIC|GATSBY|VUE_APP|PUBLIC)_/.test(e.name) || reported.has(e.name)) continue;
        const [hit] = secretsIn(e.value);
        if (!hit) continue;
        reported.add(e.name);
        ctx.report.add('high', 'public-secret', f, e.line, `${e.name} is public but holds a secret: ${hit.label}`,
          'The public prefix copies this value into the JavaScript that browsers download.',
          'Put only publishable or anon keys in public variables. Move this one to the server and change it.');
      }
    }
  }
}

function checkKeys(ctx) {
  // Values of server-only secrets in local env files, to spot them inside built bundles.
  const local = [];
  for (const f of ctx.files.filter((x) => ENV_FILE.test(x) && !ENV_TEMPLATE.test(x))) {
    for (const e of envEntries(ctx.read(f) || '')) {
      if (!/^(?:NEXT_PUBLIC|VITE|REACT_APP|EXPO_PUBLIC|NUXT_PUBLIC|GATSBY|VUE_APP|PUBLIC)_/.test(e.name)
        && SECRET_NAME.test(e.name) && e.value.length >= 20 && !/^(?:https?|file):\/\/[^@]*$/.test(e.value) && !PLACEHOLDER.test(e.value)) local.push(e);
    }
  }
  for (const f of ctx.files) {
    if (ENV_FILE.test(f) || LOCKFILE.test(f)) continue;
    const built = BUILT.test(f);
    const text = ctx.read(f);
    if (text === null) continue;
    if (built) {
      for (const e of local) {
        const at = text.indexOf(e.value);
        if (at !== -1) {
          ctx.report.add('high', 'bundle-secret', f, lineAt(text, at), `The value of ${e.name} is inside a built file`,
            'Built files are sent to browsers, so visitors can read this secret.',
            'Stop using it in browser code, rebuild, and change the secret if this build was deployed.');
        }
      }
    }
    const inBrowser = built || /(?:^|\/)public\/.*\.(?:[cm]?js|html?|json)$/.test(f) || /^\s*['"]use client['"]/.test(text);
    let lineNo = 0;
    for (const line of text.split('\n')) {
      lineNo++;
      for (const { label } of secretsIn(line)) {
        const test = TEST_PATH.test(f) || /\.md$/i.test(f);
        ctx.report.add(test && !inBrowser ? 'warn' : 'high', inBrowser ? 'client-secret' : 'hardcoded-secret', f, lineNo,
          inBrowser ? `Secret in code that browsers download: ${label}` : `Secret written into the code: ${label}`,
          inBrowser ? 'Every visitor can read it and use your account.' : 'Anyone who gets the code (repository, build, screenshot) can use your account.',
          'Change (rotate) the key now, then load it from a server environment variable instead of writing it in a file.');
      }
    }
  }
}

function cleanSql(text) {
  // Comments out, keeping line numbers. Quoted text is kept so policy names survive.
  return text.replace(/'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === "'" ? m : blank(m)));
}

const IDENT = '(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)';
const NAME = `(${IDENT}(?:\\s*\\.\\s*${IDENT})?)`;
function tableName(raw) {
  const parts = raw.match(new RegExp(IDENT, 'g')).map((p) => (p[0] === '"' ? p.slice(1, -1) : p.toLowerCase()));
  return parts.length === 1 ? `public.${parts[0]}` : parts.join('.');
}

function checkSql(ctx) {
  const supabase = ctx.files.some((f) => /(?:^|\/)supabase\/(?:config\.toml|migrations\/)/.test(f))
    || ctx.files.some((f) => /(?:^|\/)package\.json$/.test(f) && /"@supabase\//.test(ctx.read(f) || ''));
  if (!supabase) return;
  const sql = ctx.files.filter((f) => /\.sql$/i.test(f) && !TEST_PATH.test(f) && !/seed/i.test(f)
    && /(?:^|\/)(?:migrations|schemas)\/|(?:^|\/)schema\.sql$/i.test(f)).sort();
  const tables = new Map(); // name -> where it was created
  const protectedTables = new Set();
  const policies = new Map();
  let dynamic = false;
  for (const f of sql) {
    const raw = ctx.read(f);
    if (raw === null) continue;
    const text = cleanSql(raw);
    // A block that switches RLS on for tables chosen at run time cannot be followed by reading.
    if (/execute[\s\S]{0,200}enable\s+row\s+level\s+security/i.test(text)) dynamic = true;
    // Function bodies are code that runs later, not schema.
    const top = text.replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, blank);
    const re = new RegExp([
      `create\\s+(?:(temp|temporary|unlogged|global|local|foreign)\\s+)*table\\s+(?:if\\s+not\\s+exists\\s+)?${NAME}(\\s+partition\\s+of)?`,
      `drop\\s+table\\s+(?:if\\s+exists\\s+)?${NAME}`,
      `alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?${NAME}\\s+(enable|disable|force)\\s+row\\s+level\\s+security`,
      `alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?${NAME}\\s+rename\\s+to\\s+(${IDENT})`,
      `drop\\s+policy\\s+(?:if\\s+exists\\s+)?(${IDENT})\\s+on\\s+${NAME}`,
      `create\\s+policy\\s+(${IDENT})\\s+on\\s+${NAME}([^;]*)`
    ].join('|'), 'gi');
    for (const m of top.matchAll(re)) {
      if (m[2]) {
        if (!/temp/i.test(m[1] || '') && !m[3]) {
          const name = tableName(m[2]);
          if (!tables.has(name)) tables.set(name, { file: f, line: lineAt(top, m.index) });
        }
      } else if (m[4]) {
        const name = tableName(m[4]);
        tables.delete(name);
        protectedTables.delete(name);
        for (const [k, p] of policies) if (p.table === name) policies.delete(k);
      } else if (m[5]) {
        const word = m[6].toLowerCase();
        if (word === 'enable') protectedTables.add(tableName(m[5]));
        if (word === 'disable') protectedTables.delete(tableName(m[5]));
      } else if (m[7]) {
        const from = tableName(m[7]);
        const to = `${from.split('.')[0]}.${tableName(m[8]).split('.')[1]}`;
        if (tables.has(from)) { tables.set(to, tables.get(from)); tables.delete(from); }
        if (protectedTables.delete(from)) protectedTables.add(to);
      } else if (m[9]) {
        policies.delete(`${tableName(m[10])}/${m[9].replace(/"/g, '')}`);
      } else if (m[11]) {
        const table = tableName(m[12]);
        policies.set(`${table}/${m[11].replace(/"/g, '')}`, { table, body: m[13], file: f, line: lineAt(top, m.index) });
      }
    }
  }
  for (const [name, at] of tables) {
    if (!name.startsWith('public.') || protectedTables.has(name)) continue;
    ctx.report.add(dynamic ? 'warn' : 'high', 'rls-missing', at.file, at.line,
      dynamic ? `Please check: table ${name} may not have row level security` : `Table ${name} has no row level security`,
      'Your Supabase URL and anon/publishable key are public, so without row level security anyone can read and change every row in this table.',
      `Add "alter table ${name} enable row level security;" in a new migration, then add policies for who may read and write.`);
  }
  for (const p of policies.values()) {
    const body = p.body.replace(/\s+/g, ' ').toLowerCase();
    const command = (body.match(/\bfor (select|insert|update|delete|all)\b/) || [])[1] || 'all';
    if (command === 'select' || /\bas restrictive\b/.test(body) || !/(?:using|with check) ?\(\s*\(?\s*true\s*\)?\s*\)/.test(body)) continue;
    const roles = ((body.match(/\bto ([a-z_", ]+?)(?= using| with check|$)/) || [])[1] || 'public').split(',').map((r) => r.replace(/"/g, '').trim());
    if (roles.every((r) => r === 'service_role' || r === 'postgres' || r.startsWith('supabase_'))) continue;
    const anyone = roles.some((r) => r === 'public' || r === 'anon');
    const severity = anyone && command !== 'insert' ? 'high' : 'warn';
    ctx.report.add(severity, 'rls-permissive', p.file, p.line,
      `A policy lets ${anyone ? 'anyone' : 'any signed-in user'} ${command === 'all' ? 'change' : command} every row of ${p.table}`,
      command === 'insert' ? 'This is fine for a public form (waitlist, contact) and a problem for anything else: strangers can fill the table.'
        : 'The condition is "true", so it does not check who owns the row.',
      'Limit it to the owner, for example: using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id).');
  }
}

const AUTH_HINT = /auth|session|getuser|currentuser|token|jwt|verif|signature|secret|api[-_]?key|authorization|cookies|clerk|requireuser|webhook|constructevent|protect|guard|captcha|ratelimit|rate_limit|locals\.user/i;
const DATA_WRITE = /\.(?:insert|insertOne|insertMany|update|updateOne|updateMany|delete|deleteOne|deleteMany|upsert|destroy|findByIdAndDelete|findByIdAndUpdate)\s*\(|\b(?:prisma|db)\.\w+\.create(?:Many)?\s*\(|\b(?:INSERT INTO|DELETE FROM|UPDATE \w+ SET)\b/;

function checkRoutes(ctx) {
  // Reading code cannot prove a route is open, so these are always "please check".
  const guarded = ctx.files.some((f) => /(?:^|\/)(?:middleware|proxy|hooks\.server)\.[jt]s$/.test(f) && !BUILT.test(f) && /auth|session|clerk|getuser|token/i.test(ctx.read(f) || ''));
  if (guarded) return;
  for (const f of ctx.files) {
    const appRoute = /(?:^|\/)app\/.*route\.[jt]sx?$|(?:^|\/)routes\/.*\+server\.[jt]s$/.test(f);
    const pagesRoute = /(?:^|\/)pages\/api\/.*\.[jt]sx?$/.test(f);
    if ((!appRoute && !pagesRoute) || BUILT.test(f) || TEST_PATH.test(f) || /auth|login|signup|sign-up|register/i.test(f)) continue;
    const text = ctx.read(f);
    if (text === null || AUTH_HINT.test(text)) continue;
    const write = text.match(DATA_WRITE);
    const handler = appRoute
      ? text.match(/export\s+(?:async\s+)?(?:function|const)\s+(POST|PUT|PATCH|DELETE)\b/)
      : text.match(/export\s+default/);
    if (!write || !handler) continue;
    ctx.report.add('warn', 'route-no-auth', f, lineAt(text, handler.index), 'Please check: this endpoint changes data and no sign-in check was found',
      'If it is meant for signed-in users only, anyone on the internet can call it directly.',
      'At the top of the handler, get the user from the session and return 401 when there is none. If it is public on purpose, add rate limiting.');
  }
}

function checkConfig(ctx) {
  for (const f of ctx.files) {
    if (BUILT.test(f) || TEST_PATH.test(f) || !/\.(?:[cm]?[jt]s|py|php|json|ya?ml|toml)$|(?:^|\/)\.env\.(?:production|prod)$/i.test(f) || LOCKFILE.test(f)) continue;
    const raw = ctx.read(f);
    if (raw === null) continue;
    const text = /\.(?:[cm]?[jt]s|php)$/.test(f) ? raw.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, blank) : raw;
    const add = (severity, id, re, title, why, fix) => {
      const m = text.match(re);
      if (m) ctx.report.add(severity, id, f, lineAt(text, m.index), title, why, fix);
    };
    const credentials = /credentials\s*:\s*true|Allow-Credentials['"]?\s*[,:)]\s*(?:value\s*:\s*)?['"]?true|allow_credentials\s*=\s*True|CORS_ALLOW_CREDENTIALS\s*=\s*True/i.test(text);
    if (credentials) {
      const fix = 'List the exact web addresses that may call the API (your own site), never every origin, when cookies or logins are allowed.';
      add('high', 'cors-credentials', /origin\s*:\s*true\b|CORS_(?:ORIGIN_ALLOW_ALL|ALLOW_ALL_ORIGINS)\s*=\s*True|allow_origin_regex\s*=\s*r?['"]\.\*['"]/,
        'Any website can make logged-in requests to this API', 'The server echoes back whatever origin asks and also allows cookies, so a malicious site can act as your user.', fix);
      // Starlette echoes the caller's origin when "*" meets credentials; browsers themselves refuse a literal "*".
      add(f.endsWith('.py') ? 'high' : 'warn', 'cors-wildcard', /(?:\borigin\s*:\s*|allow_origins\s*=\s*\[\s*|Allow-Origin['"]?\s*[,:)]\s*(?:value\s*:\s*)?)['"]\*['"]/,
        'CORS allows every origin together with credentials', 'This is either unsafe or silently broken, depending on the server library.', fix);
    }
    if (/(?:^|\/)(?:settings(?:\/(?:base|prod|production))?|settings_prod(?:uction)?)\.py$/.test(f)) {
      add('high', 'debug-on', /^DEBUG\s*=\s*True\b/m, 'Django debug mode is on', 'Error pages show your code and settings to visitors.', 'Set DEBUG = os.environ.get("DEBUG") == "1" and leave it unset in production.');
    }
    if (/\.env\.(?:production|prod)$/i.test(f)) {
      add('high', 'debug-on', /^\s*(?:APP_DEBUG|DEBUG|FLASK_DEBUG)\s*=\s*['"]?(?:true|1)\b/im, 'Debug mode is on in the production settings', 'Error pages can show code, settings and secrets to visitors.', 'Set it to false.');
    }
    if (f.endsWith('.py')) add('warn', 'debug-on', /^[^#\n]*\.run\([^)\n]*\bdebug\s*=\s*True/m, 'The server starts in debug mode', 'Flask debug mode lets a visitor run code if this file is how production starts.', 'Remove debug=True, or read it from an environment variable.');
    if (/(?:^|\/)config\/app\.php$/.test(f)) add('high', 'debug-on', /['"]debug['"]\s*=>\s*true\b/, 'Laravel debug mode is always on', 'Error pages show secrets to visitors.', "Use 'debug' => (bool) env('APP_DEBUG', false).");
  }
}

function checkGitignore(ctx) {
  const has = (name) => ctx.files.includes(name);
  const wanted = [];
  if (has('package.json') || ctx.files.some((f) => ENV_FILE.test(f))) wanted.push(['.env', '.env'], ['.env.local', '.env.local']);
  if (has('package.json')) wanted.push(['node_modules/', 'node_modules/x']);
  if (!wanted.length) return;
  let ignored;
  if (ctx.tracked) {
    ignored = (probe) => git(ctx.root, ['check-ignore', '-q', '--no-index', probe]).status === 0;
  } else {
    const lines = (ctx.read('.gitignore') || '').split('\n').map((l) => l.trim().replace(/^\//, '').replace(/\/$/, ''));
    ignored = (probe) => lines.some((l) => l && !l.startsWith('#') && (l === probe || l === probe.split('/')[0]
      || (l.includes('*') && new RegExp(`^${l.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*')}$`).test(probe))));
  }
  const missing = wanted.filter(([, probe]) => !ignored(probe)).map(([name]) => name);
  if (missing.length) {
    ctx.report.add('warn', 'gitignore', '.gitignore', 1, `.gitignore does not cover ${missing.join(', ')}`,
      'One "git add ." could publish your secrets or thousands of dependency files.', `Add these lines to .gitignore: ${missing.join('  ')}`);
  }
}

// ---- run --------------------------------------------------------------------------------------

function scan(root) {
  const { files, truncated, tracked } = collect(root);
  const cache = new Map();
  const notes = [];
  let skipped = 0;
  const read = (rel) => {
    if (cache.has(rel)) return cache.get(rel);
    let text = null;
    if (TEXT.test(rel) || /(?:^|\/)\.gitignore$/.test(rel)) {
      try {
        const st = fs.lstatSync(path.join(root, rel));
        if (st.isFile() && st.size <= (BUILT.test(rel) ? MAX_BUNDLE_BYTES : MAX_SOURCE_BYTES)) text = fs.readFileSync(path.join(root, rel), 'utf8');
        else if (st.isFile()) skipped++;
      } catch (e) { /* deleted but still listed by git */ }
    }
    cache.set(rel, text);
    return text;
  };
  const ctx = { root, files, tracked, read, report: createReport() };
  [checkEnvTracked, checkPublicNames, checkKeys, checkSql, checkRoutes, checkConfig, checkGitignore].forEach((c) => c(ctx));
  if (!tracked) notes.push('Not a git repository: could not check which files are saved in git.');
  if (truncated) notes.push(`Only the first ${MAX_FILES} files were checked.`);
  if (skipped) notes.push(`${skipped} very large file(s) were not read.`);
  const findings = ctx.report.findings.sort((a, b) => (a.severity === b.severity ? a.file.localeCompare(b.file) || a.line - b.line : a.severity === 'high' ? -1 : 1));
  return { files: files.length, findings, notes };
}

/** Exit code: 0 nothing serious, 1 high severity (or any finding with --strict), 2 could not run. */
function runShip({ root = process.cwd(), flags = {}, colors = {} } = {}) {
  const c = (name) => colors[name] || '';
  let result;
  try {
    if (!fs.statSync(root).isDirectory()) throw new Error(`${root} is not a folder`);
    result = scan(root);
  } catch (e) {
    if (flags.json) console.log(JSON.stringify({ ok: false, error: e.message }));
    else console.error(`${c('red')}[ FAIL ]${c('reset')} devos ship could not run: ${e.message}`);
    return 2;
  }
  const high = result.findings.filter((f) => f.severity === 'high').length;
  const warn = result.findings.length - high;
  const code = high || (flags.strict && warn) ? 1 : 0;
  if (flags.json) {
    console.log(JSON.stringify({ ok: code === 0, high, warn, filesChecked: result.files, findings: result.findings, notes: result.notes }, null, 2));
    return code;
  }
  console.log(`\n${c('bold')}devos ship${c('reset')}: safety check before going live (${result.files} files, nothing changed)\n`);
  for (const f of result.findings) {
    const tag = f.severity === 'high' ? `${c('red')}[ FAIL ]` : `${c('yellow')}[ WARN ]`;
    // A file name could hold terminal control codes.
    const safe = (s) => s.replace(/[\x00-\x1f\x7f-\x9f]/g, '?');
    console.log(`${tag}${c('reset')} ${safe(f.title)}`);
    console.log(`         where: ${safe(f.file)}:${f.line}`);
    console.log(`         why:   ${f.why}`);
    console.log(`         fix:   ${safe(f.fix)}\n`);
  }
  result.notes.forEach((n) => console.log(`${c('gray')}Note: ${n}${c('reset')}`));
  if (!result.findings.length) console.log(`${c('green')}[ OK ]${c('reset')} Nothing found by these checks. That is not proof the app is secure.`);
  else if (code) console.log(`${c('red')}[ FAIL ]${c('reset')} ${high} serious, ${warn} to check. Fix the serious ones before going live.`);
  else console.log(`${c('yellow')}[ WARN ]${c('reset')} 0 serious, ${warn} to check.`);
  return code;
}

module.exports = { runShip, scan };
