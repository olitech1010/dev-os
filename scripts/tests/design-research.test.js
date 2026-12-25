'use strict';
// The design-research scripts. The browser parts run only where Playwright is installed.
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const t = require('./lib.js');
const { check, write, read, exists, project } = t;

const dir = project([], 'design');
const S = '.agents/skills/design-research/scripts';
check('the skill and its scripts are installed by default', exists(dir, '.agents/skills/design-research/SKILL.md') && ['references', 'board', 'check', 'browser'].every((n) => exists(dir, `${S}/${n}.js`)));
const node = (script, args = []) => new Promise((resolve) => {
  const c = spawn(process.execPath, [path.join(dir, S, script), ...args], { cwd: dir, env: { ...t.humanEnv, HTTPS_PROXY: '' } });
  let out = '';
  c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
  c.on('close', (status) => resolve({ status, out }));
});

(async () => {
  const ref = (o = {}) => ({ file: 'sites/a.png', url: 'https://a.example/x', take: 'the day view', leave: 'the logo', ...o });
  const board = (directions) => write(dir, 'design-refs/board.json', JSON.stringify({ project: 'Shop', directions }));
  write(dir, 'design-refs/sites/a.png', 'x');
  board([{ name: 'One', summary: 's', references: [ref()] }]);
  check('one direction is not a choice', (await node('board.js')).status === 1);
  board([{ name: 'One', summary: 's', references: [ref()] }, { name: 'Two', summary: 's', references: [ref({ file: '../secret.png' })] }]);
  check('pictures from outside design-refs are refused', (await node('board.js')).status === 1);
  board([{ name: '<script>x</script>', summary: 's', palette: ['#112233', 'red;}'], references: [ref()] }, { name: 'Two', summary: 's', references: [ref({ url: 'javascript:alert(1)' })] }]);
  let r = await node('board.js');
  const html = r.status === 0 ? read(dir, 'design-refs/board.html') : '';
  check('the board is written, with foreign text escaped', html.includes('A. &lt;script&gt;') && html.includes('#112233') && !html.includes('red;}') && !html.includes('javascript:'), r.out);
  check('bad arguments are explained', (await node('references.js', ['find', 'x', '--sources', 'nope'])).status === 1 && (await node('references.js', ['capture', 'file:///etc/passwd'])).status === 1);

  const server = http.createServer((req, res) => {
    if (req.url === '/robot') { res.end('<title>Just a moment...</title><h1>Checking your browser</h1>'); return; }
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><html lang="en"><title>Shop</title><style>body{margin:0;background:#faf7f2;color:#223344;font-family:Georgia}button{background:#0a7f55;color:#fff;border-radius:6px;padding:12px 20px}${req.url === '/bad' ? '.w{width:2400px;height:9px}' : ''}</style><h1>Book a chair</h1><p>Some words about it.</p><button>Book</button><div class="w"></div></html>`);
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  const base = `http://127.0.0.1:${server.address().port}`;
  r = await node('references.js', ['capture', `${base}/`, `${base}/robot`]);
  if (r.status === 2) {
    check('without a browser the options are listed for the human', /Playwright was not found|No browser could be started/.test(r.out), r.out);
  } else {
    const index = t.json(dir, 'design-refs/index.json');
    const tokens = index.references[0].tokens;
    check('a site is captured with its real colours and type', index.references.length === 1 && tokens.backgrounds[0].value === '#faf7f2' && /^Georgia/.test(tokens.fonts[0].value) && /#0a7f55/.test(tokens.actions[0].value), JSON.stringify(index).slice(0, 500));
    check('a robot check is reported, not captured', index.failed.some((f) => f.reason === 'robot check'), JSON.stringify(index.failed));
    check('references are kept out of git', /^design-refs\/$/m.test(read(dir, '.gitignore')) && t.git(dir, 'status', '--porcelain', '-uall').stdout.indexOf('design-refs') === -1);
    r = await node('check.js', [base, '/', '--against', `design-refs/${index.references[0].files.desktop}`]);
    check('a sound page passes and gets a side-by-side page', r.status === 0 && exists(dir, 'design-refs/build/compare.html'), r.out);
    r = await node('check.js', [base, '/bad']);
    check('a page that scrolls sideways is caught', r.status === 1 && /scrolls sideways/.test(r.out), r.out);
  }
  server.close();
  t.done('design-research');
})();
