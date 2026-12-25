'use strict';
// The verify-app script against a small app with deliberate bugs. Offline; the browser parts run
// only where Playwright is installed.
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const t = require('./lib.js');
const { check, write, read, exists, project } = t;

const dir = project([], 'verify');
const script = '.agents/skills/verify-app/scripts/verify.js';
check('the skill, script and command are installed by default', exists(dir, '.agents/skills/verify-app/SKILL.md') && exists(dir, script) && exists(dir, '.claude/commands/verify.md'));
const run = (args) => new Promise((resolve) => {
  const c = spawn(process.execPath, [path.join(dir, script), ...args], { cwd: dir, env: { ...t.humanEnv, HTTPS_PROXY: '' } });
  let out = '';
  c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
  c.on('close', (status) => resolve({ status, out }));
});

const page = (body) => `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Shop</title><body>${body}</body></html>`;
let posts = 0;
const PAGES = {
  '/': page('<h1>Good page</h1><a href="/signup">Sign up</a>'),
  '/bad': page('<h1>Bad page</h1><div style="width:900px;height:9px"></div><img src="/gone.png" alt="x"><a href="/missing">Missing</a><a href="/logout">Log out</a><script>console.error("boom happened")</script>'),
  '/signup': page('<h1>Join</h1><form method="post" action="/join"><label>Email <input name="email" type="email"></label><label>Password <input name="password" type="password"></label><button>Create account</button></form>')
};
let loggedOut = false;
const server = http.createServer((req, res) => {
  if (req.url === '/logout') loggedOut = true;
  res.setHeader('content-type', 'text/html');
  if (req.method === 'POST') { posts++; res.end(page('<h1>Welcome</h1>')); return; }
  res.statusCode = PAGES[req.url] ? 200 : 404;
  res.end(PAGES[req.url] || page('<h1>Not found</h1>'));
});

const flows = (password, expect = 'Welcome', email = 'ama@example.com') => write(dir, 'flows.json', JSON.stringify({ flows: [{ name: 'sign up', route: '/signup', steps: [
  { fill: 'Email', value: email }, { fill: 'Password', value: password }, { click: 'Create account' }, { expect }] }] }));

(async () => {
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  const base = `http://127.0.0.1:${server.address().port}`;

  let r = await run(['https://shop.example.com']);
  check('a host that is not local is refused', r.status === 1 && /Only local addresses/.test(r.out), r.out);
  r = await run([base, 'https://shop.example.com/x']);
  check('a route cannot point away from this machine', r.status === 1 && /Only local addresses/.test(r.out), r.out);
  flows('devos123');
  r = await run(['https://shop.example.com', '--allow-remote', '--flows', 'flows.json']);
  check('flows are never run against a remote host', r.status === 1 && /never run/.test(r.out), r.out);
  flows('devos123', 'Welcome', 'someone@gmail.com');
  r = await run([base, '--flows', 'flows.json']);
  check('a real-looking email address is refused', r.status === 1 && /test address/.test(r.out), r.out);
  r = await run(['http://127.0.0.1:1']);
  check('an app that is not running is said so', r.status === 1 && /Start the app first/.test(r.out), r.out);

  flows('devos123');
  r = await run([base, '/', '--no-browser', '--flows', 'flows.json']);
  check('without a browser nothing is called verified and the human gets a checklist', r.status === 2 && /NOT VERIFIED/.test(r.out) && /sign up: at \/signup/.test(r.out), r.out);
  r = await run([base, '/bad', '/nope', '--no-browser']);
  check('without a browser broken files and pages are still found', r.status === 1 && /gone\.png answers 404/.test(r.out) && /\/missing answers 404/.test(r.out) && /nope: answers 404/.test(r.out), r.out);

  loggedOut = false;
  r = await run([base, '/', '--flows', 'flows.json']);
  if (r.status === 2) {
    check('without Playwright the run is marked not verified', /NOT VERIFIED/.test(r.out), r.out);
  } else {
    const report = () => t.json(dir, 'verify-shots/report.json');
    check('a sound page and sign-up flow pass, with screenshots at both widths', r.status === 0 && posts === 1 && ['home-desktop', 'home-phone', 'flow-sign-up-desktop'].every((n) => exists(dir, `verify-shots/${n}.jpg`)), r.out);
    check('screenshots are kept out of git', /^verify-shots\/$/m.test(read(dir, '.gitignore')));
    r = await run([base, '/bad']);
    const text = JSON.stringify(report().problems);
    check('console errors, broken images and links and sideways scroll are caught', r.status === 1 && /boom happened/.test(text) && /broken image: \/gone\.png/.test(text) && /broken link: \/missing/.test(text) && /\[phone\]","text":"scrolls sideways/.test(text), r.out);
    check('a log out link is not followed', !loggedOut);
    flows('devos123', 'Your dashboard');
    r = await run([base, '/', '--widths', 'phone', '--flows', 'flows.json']);
    check('a flow that does not reach its result fails', r.status === 1 && /stopped at step 4/.test(r.out), r.out);
    posts = 0;
    flows('MyRealPassw0rd!');
    r = await run([base, '/', '--widths', 'phone', '--flows', 'flows.json']);
    check('a real-looking password is never typed', r.status === 1 && posts === 0 && /never a real one/.test(r.out), r.out);
  }
  server.close();
  t.done('verify');
})();
