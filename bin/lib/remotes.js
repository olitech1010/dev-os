'use strict';

// devos remotes: the git remotes agents may push to (the exfiltration gate's allowlist).

const { spawnSync } = require('child_process');
const { readConfig, writeConfig } = require('./config.js');
const { normalizeRemote } = require('../../.agents/hooks/lib/hook-input.js');

const withoutCredentials = (u) => String(u).replace(/(:\/\/)[^@/]+@/, '$1');

function gitRemotes(root) {
  const names = spawnSync('git', ['remote'], { cwd: root, encoding: 'utf8' });
  if (names.status !== 0) return [];
  return names.stdout.split('\n').filter(Boolean).map((name) => {
    const url = spawnSync('git', ['remote', 'get-url', '--push', name], { cwd: root, encoding: 'utf8' });
    return { name, url: withoutCredentials((url.stdout || '').trim()) };
  });
}

async function runRemotes({ root, flags, positional, colors, detectAgentShell, confirmPrompt }) {
  const sub = (positional[0] || 'list').toLowerCase();
  const config = readConfig(root);
  const gate = config.exfiltration || {};
  const allowed = Array.isArray(gate.allowedRemotes) ? gate.allowedRemotes : null;
  const remotes = gitRemotes(root);

  if (sub === 'list' || sub === 'status') {
    const rows = remotes.map((r) => ({ ...r, allowed: !allowed || allowed.map(normalizeRemote).includes(normalizeRemote(r.url)) }));
    if (flags.json) {
      console.log(JSON.stringify({ enabled: gate.enabled !== false, allowlist: allowed, remotes: rows }, null, 2));
      return 0;
    }
    console.log(`Exfiltration gate: ${gate.enabled === false ? `${colors.yellow}off` : `${colors.green}on`}${colors.reset}`);
    console.log(allowed
      ? `Agents may push only to the ${allowed.length} allowlisted remote(s) in .agents/config.json.`
      : 'No allowlist yet: agents may push to the remotes this clone already has, and to nothing else.');
    rows.forEach((r) => console.log(`  ${r.allowed ? `${colors.green}allowed` : `${colors.red}blocked`}${colors.reset}  ${r.name}  ${r.url}`));
    (allowed || []).filter((a) => !rows.some((r) => normalizeRemote(r.url) === normalizeRemote(a)))
      .forEach((a) => console.log(`  ${colors.green}allowed${colors.reset}  (not in this clone)  ${a}`));
    console.log(`\n  ${colors.gray}devos remotes allow <name|url>   devos remotes remove <name|url>${colors.reset}`);
    return 0;
  }

  if (sub !== 'allow' && sub !== 'remove') {
    console.error(`${colors.red}[ FAIL ] Unknown subcommand '${sub}'. Use: devos remotes list | allow <url> | remove <url>${colors.reset}`);
    return 1;
  }
  // The allowlist is what stops an agent, so an agent may not change it.
  const marker = detectAgentShell();
  if (marker || !process.stdin.isTTY) {
    console.error(`${colors.red}[ FAIL ] Only a human at a terminal may change the push allowlist${marker ? ` (${marker} is set)` : ''}.${colors.reset}`);
    console.error(`         Run this yourself: devos remotes ${sub} ${positional[1] || '<url>'}`);
    return 1;
  }
  const given = positional[1];
  if (!given) {
    console.error(`${colors.red}[ FAIL ] Name a remote or URL: devos remotes ${sub} <name|url>${colors.reset}`);
    return 1;
  }
  const url = withoutCredentials((remotes.find((r) => r.name === given) || { url: given }).url);
  // Creating the list narrows pushes to what is on it, so start from the remotes in use today.
  const base = allowed || remotes.map((r) => r.url).filter(Boolean);
  const same = (a) => normalizeRemote(a) === normalizeRemote(url);
  const next = sub === 'allow' ? base.filter((a) => !same(a)).concat(url) : base.filter((a) => !same(a));
  if (!(await confirmPrompt(`${sub === 'allow' ? 'Allow agents to push to' : 'Stop agents pushing to'} ${url}? [y/N]: `))) {
    console.log('Nothing changed.');
    return 1;
  }
  writeConfig(root, { ...config, exfiltration: { ...gate, allowedRemotes: next } });
  console.log(`${colors.green}[ OK ] .agents/config.json updated. Commit it so the whole team shares the list.${colors.reset}`);
  return 0;
}

module.exports = { runRemotes, gitRemotes };
