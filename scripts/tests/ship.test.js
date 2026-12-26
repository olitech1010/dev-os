#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const t = require('./lib.js');
const { check } = t;

const SHIP = path.join(t.ROOT, 'bin', 'lib', 'ship.js');
if (!fs.existsSync(SHIP)) {
  check('bin/lib/ship.js exists', false);
  t.done('ship');
  return;
}
const run = (dir, flags = {}) => t.run(process.execPath, ['-e',
  `process.exitCode = require(${JSON.stringify(SHIP)}).runShip({ root: ${JSON.stringify(dir)}, flags: ${JSON.stringify(flags)} });`]);

// Secrets are made at run time so this file holds nothing that looks like one.
const filler = require('crypto').createHash('sha256').update('ship test filler').digest('base64url').slice(0, 24);
const stripe = ['sk', 'live', filler].join('_');
const sbSecret = ['sb', 'secret', filler].join('_');
const jwt = (claims) => [{ alg: 'HS256' }, claims].map((o) => Buffer.from(JSON.stringify(o)).toString('base64url')).join('.') + `.${filler}`;

// ---- a vulnerable app -------------------------------------------------------------------------
const bad = t.tempDir('ship-bad');
t.git(bad, 'init', '-q', '-b', 'main');
t.write(bad, 'package.json', '{"dependencies":{"next":"1","@supabase/supabase-js":"2"}}');
t.write(bad, '.gitignore', 'dist/\n');
t.write(bad, '.env', `NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY=${jwt({ role: 'service_role', iss: 'supabase' })}\nVITE_SUPABASE_KEY=${sbSecret}\nSESSION_SECRET=${filler}zz\n`);
t.write(bad, 'lib/pay.ts', `const a = 1;\nconst stripe = new Stripe('${stripe}');\n`);
t.write(bad, 'dist/assets/app.js', `var s="${filler}zz";\n`);
t.write(bad, 'supabase/migrations/001.sql', 'create table public.profiles (id uuid);\ncreate table if not exists "Orders" (id int);\nalter table "Orders" enable row level security;\ncreate policy "all" on "Orders" for update using (true);\n');
t.write(bad, 'app/api/posts/route.ts', 'export async function DELETE(req) {\n  await supabase.from("posts").delete().eq("id", 1);\n}\n');
t.write(bad, 'server.js', "app.use(cors({ origin: true, credentials: true }));\n");
t.write(bad, 'mysite/settings.py', 'DEBUG = True\n');
t.git(bad, 'add', '-A');
t.git(bad, 'add', '-f', '.env');

const before = t.git(bad, 'status', '--porcelain').stdout;
let r = run(bad, { json: true });
let out = {};
try { out = JSON.parse(r.stdout); } catch (e) { check('--json is valid JSON', false, r.out); }
const has = (id, file, line, severity = 'high') => (out.findings || []).some((f) => f.id === id && f.file === file && (!line || f.line === line) && f.severity === severity && f.why && f.fix);
check('exit 1 on high severity', r.status === 1, r.out);
check('public service_role variable', has('public-secret', '.env', 1), r.out);
check('secret value in a public variable', has('public-secret', '.env', 2), r.out);
check('tracked .env', has('env-tracked', '.env'), r.out);
check('hardcoded Stripe key with its line', has('hardcoded-secret', 'lib/pay.ts', 2), r.out);
check('local secret inside a built bundle', has('bundle-secret', 'dist/assets/app.js', 1), r.out);
check('table without RLS', has('rls-missing', 'supabase/migrations/001.sql', 1), r.out);
check('only the unprotected table is reported', (out.findings || []).filter((f) => f.id === 'rls-missing').length === 1, r.out);
check('update policy using (true)', has('rls-permissive', 'supabase/migrations/001.sql', 4), r.out);
check('open route is "please check"', has('route-no-auth', 'app/api/posts/route.ts', 1, 'warn'), r.out);
check('CORS origin true with credentials', has('cors-credentials', 'server.js', 1), r.out);
check('Django DEBUG', has('debug-on', 'mysite/settings.py', 1), r.out);
check('.gitignore gaps', has('gitignore', '.gitignore', 1, 'warn'), r.out);
const text = run(bad);
const leaked = [stripe, sbSecret, filler].filter((s) => (text.out + r.out).includes(s));
check('no secret value is ever printed', leaked.length === 0, `${leaked.length} leaked`);
check('text output has tags and file:line', text.out.includes('[ FAIL ]') && text.out.includes('lib/pay.ts:2'), text.out);
check('read-only', t.git(bad, 'status', '--porcelain').stdout === before);

// ---- things that must not be reported ---------------------------------------------------------
const good = t.tempDir('ship-good');
t.git(good, 'init', '-q', '-b', 'main');
t.write(good, 'package.json', '{"dependencies":{"@supabase/supabase-js":"2"}}');
t.write(good, '.gitignore', 'node_modules\n.env*\n!.env.example\ndist\n');
t.write(good, '.env', `NEXT_PUBLIC_SUPABASE_URL=https://abc.supabase.co\nNEXT_PUBLIC_SUPABASE_ANON_KEY=${jwt({ role: 'anon' })}\nNEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_${filler}\nVITE_STRIPE_PUBLISHABLE_KEY=pk_live_${filler}\nNEXT_PUBLIC_PASSWORD_MIN_LENGTH=8\nVITE_MAPBOX_TOKEN=pk.abc\nSTRIPE_SECRET_KEY=${stripe}\nSUPABASE_SERVICE_ROLE_KEY=${sbSecret}\n`);
t.write(good, '.env.test', 'SESSION_SECRET=not-a-real-one-123\n');
t.git(good, 'add', '-f', '.env.test');
t.write(good, 'web.env.ts', 'export {};\n');
t.write(good, '.env.development.local', 'NEXT_PUBLIC_FORGOT_PASSWORD=/forgot-password\n');
t.write(good, '.env.example', 'STRIPE_SECRET_KEY=sk_live_your-key-here\nDATABASE_URL=postgres://user:password@db.example.com/app\n');
t.write(good, 'lib/env.ts', `// NEXT_PUBLIC_API_SECRET is wrong, do not do it\nconst k = process.env.STRIPE_SECRET_KEY;\nconst local = 'postgresql://postgres:postgres@localhost:5432/db';\nconst demo = '${jwt({ role: 'service_role', iss: 'supabase-demo' })}';\n`);
t.write(good, 'dist/app.js', 'var u="https://abc.supabase.co";\n');
t.write(good, 'supabase/migrations/001.sql', [
  'create table profiles (id uuid);', '-- create table commented (id int);', 'create temp table scratch (id int);',
  'create table private.audit (id int);', 'create table gone (id int);', 'create table contact (id int);',
  "create function f() returns void language plpgsql as $$ begin create table inner_t (id int); end $$;",
  'create policy "read" on profiles for select using (true);',
  'create policy "srv" on profiles for all to service_role using (true);',
  'create policy "own" on profiles for update using (auth.uid() = id);'].join('\n'));
t.write(good, 'supabase/migrations/002.sql', 'ALTER TABLE ONLY public.profiles ENABLE ROW LEVEL SECURITY;\nalter table contact enable row level security;\ndrop table if exists gone;\n');
t.write(good, 'app/api/a/route.ts', 'export async function POST(req) {\n  const user = await getUser();\n  await db.post.create({});\n}\n');
t.write(good, 'app/api/b/route.ts', 'export async function GET() { return Response.json([]); }\n');
t.write(good, 'server.js', "app.use(cors({ origin: 'https://my.app', credentials: true }));\napp.use('/public', cors({ origin: '*' }));\n".replace("app.use('/public', cors({ origin: '*' }));\n", ''));
t.write(good, 'open.js', "app.use(cors({ origin: '*' }));\n");
t.git(good, 'add', '-A');
r = run(good, { json: true, strict: true });
const found = JSON.parse(r.stdout).findings;
check('a careful app has no serious findings', found.every((f) => f.severity !== 'high'), r.out);
check('only the committed test env file is mentioned', r.status === 1 && found.map((f) => `${f.id}:${f.file}`).join() === 'env-tracked:.env.test', r.out);
t.git(good, 'rm', '-q', '--cached', '.env.test');
r = run(good, { json: true, strict: true });
check('a careful app has no findings, even with --strict', r.status === 0 && JSON.parse(r.stdout).findings.length === 0, r.out);

// ---- warnings only, no git, bad input ---------------------------------------------------------
const soft = t.tempDir('ship-soft');
t.write(soft, 'supabase/migrations/1.sql', 'create table w (id int);\nalter table w enable row level security;\ncreate policy "join" on w for insert to anon with check (true);\n');
r = run(soft);
check('public insert policy only warns: exit 0', r.status === 0 && r.out.includes('[ WARN ]'), r.out);
check('works without git and says so', r.out.includes('Not a git repository'), r.out);
check('--strict exits 1 on a warning', run(soft, { strict: true }).status === 1);
check('missing folder exits 2', run(path.join(soft, 'nope')).status === 2);
r = run(t.tempDir('ship-empty'));
check('empty folder is OK', r.status === 0 && r.out.includes('[ OK ]'), r.out);

t.done('ship');
