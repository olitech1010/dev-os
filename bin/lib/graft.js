'use strict';

// The optional codebase map (https://github.com/NanoNets/Graft). Dev-OS never bundles it: the
// pack runs one pinned version through npx, only in projects that asked for it.
// What `graft init` writes was recorded in docs/plans/2026-12-24-graft-integration.md.

const fs = require('fs');
const path = require('path');
const { runTool } = require('./platform.js');

const GRAFT_VERSION = '0.32.0';
const GRAFT_PACKAGE = `@nanonets/graft@${GRAFT_VERSION}`;
const GRAFT_SIZE = 'about 225 MB on disk with its dependencies, kept in the npm cache';
// Dev-OS harness -> graft agent id. Codex and OpenCode read AGENTS.md ("agents").
const AGENT_IDS = { claude: 'claude', cursor: 'cursor', antigravity: 'antigravity', codex: 'agents', opencode: 'agents' };
const MCP_FILES = ['.mcp.json', '.cursor/mcp.json'];

/** Graft needs ^20.16.0 || >=22.3.0. */
function nodeFits(version = process.versions.node) {
  const [a, b] = version.split('.').map(Number);
  return (a === 20 && b >= 16) || (a === 22 && b >= 3) || a > 22;
}

// API keys stay out of its environment: Dev-OS only ever uses the part of Graft that needs none.
function graftEnv() {
  const env = { ...process.env, DO_NOT_TRACK: '1' };
  ['GRAFT_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY'].forEach((k) => { delete env[k]; });
  return env;
}

const runGraft = (root, args, options = {}) => runTool('npx', ['--yes', GRAFT_PACKAGE, ...args], {
  cwd: root, env: graftEnv(), encoding: 'utf8', timeout: options.timeout || 600000
});

const why = (r) => (r.error ? r.error.message : (r.stderr || r.stdout || `exit ${r.status}`).trim().split('\n').pop());

// `graft init` registers whatever it finds: a bare `graft` command (which exists only inside our
// npx call) or the package without a version (which would run the newest release at every session
// start). Write the version this Dev-OS release was checked with.
function pinMcp(root) {
  MCP_FILES.forEach((rel) => {
    const file = path.join(root, rel);
    let config;
    try { config = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return; }
    const entry = config.mcpServers && config.mcpServers.graft;
    if (!entry) return;
    entry.command = 'npx';
    entry.args = ['-y', GRAFT_PACKAGE, 'mcp'];
    entry.env = { ...(entry.env || {}), DO_NOT_TRACK: '1' };
    fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  });
}

/** Wire Graft into the project and build the map. Every problem is a warning: the pack is optional. */
function installGraft({ root, harnesses, isOffline, colors }) {
  const warn = (m) => { console.log(`${colors.yellow}[ WARN ] Codebase map: ${m}${colors.reset}`); return false; };
  if (!nodeFits()) return warn(`Graft needs Node 20.16+ or 22.3+, and this is ${process.versions.node}. Upgrade Node, then run: devos pack add graft`);
  if (isOffline()) return warn('skipped, because DEVOS_OFFLINE is set. Later: devos pack add graft');
  const ids = [...new Set([...harnesses].map((h) => AGENT_IDS[h]).filter(Boolean))];
  console.log(`Fetching ${GRAFT_PACKAGE} (${GRAFT_SIZE}).`);
  const init = runGraft(root, ['init', '.', '--yes', '--no-global', '--no-statusline', '--no-build', '--agents', ...(ids.length ? ids : ['agents'])]);
  if (init.status !== 0) return warn(`graft init did not work (${why(init)}). The rest of Dev-OS is not affected.`);
  pinMcp(root);
  console.log(`${colors.green}[ OK ] Codebase map wired for ${ids.join(', ') || 'agents'}.${colors.reset}`);
  const build = runGraft(root, ['build']);
  if (build.status !== 0) return warn(`graft build did not work (${why(build)}). Try again with: npx -y ${GRAFT_PACKAGE} build`);
  console.log(`${colors.green}[ OK ] Codebase map built in graft/ (no AI model, no key, ignored by git).${colors.reset}`);
  return true;
}

/** Without confirmation this only lists what would go. */
function removeGraft({ root, flags, isOffline, colors }) {
  if (isOffline()) { console.error(`${colors.red}[ FAIL ] Removing the pack runs graft uninstall, and DEVOS_OFFLINE is set.${colors.reset}`); return false; }
  const go = flags.yes && !flags.dryRun;
  const r = runGraft(root, ['uninstall', '.', '--no-global', ...(go ? ['--yes'] : [])]);
  if (r.status !== 0) { console.error(`${colors.red}[ FAIL ] graft uninstall did not work: ${why(r)}${colors.reset}`); return false; }
  console.log(r.stdout.trim());
  if (!go) { console.log(`\nNothing was removed. To remove these: ${colors.cyan}devos pack remove graft --yes${colors.reset}`); return false; }
  // It leaves an .ignore with only its own comment behind.
  const ignore = path.join(root, '.ignore');
  if (fs.existsSync(ignore) && /^(?:#.*re-admits the tree to search only\.\s*)?$/.test(fs.readFileSync(ignore, 'utf8'))) fs.unlinkSync(ignore);
  return true;
}

/** One line for devos doctor: { ok, text }. */
function graftHealth(root, isOffline) {
  if (!nodeFits()) return { ok: false, text: `needs Node 20.16+ or 22.3+ (this is ${process.versions.node})` };
  if (!fs.existsSync(path.join(root, 'graft', 'INDEX.md'))) return { ok: false, text: `no map yet; run npx -y ${GRAFT_PACKAGE} build` };
  if (isOffline()) return { ok: true, text: `${GRAFT_VERSION}, map present; freshness not checked offline` };
  const r = runGraft(root, ['check'], { timeout: 60000 });
  if (r.error || r.status === null) return { ok: false, text: `could not run graft check (${why(r)})` };
  return r.status === 0 ? { ok: true, text: `${GRAFT_VERSION}, map up to date` } : { ok: false, text: `the map is out of date; run npx -y ${GRAFT_PACKAGE} build` };
}

module.exports = { GRAFT_VERSION, GRAFT_PACKAGE, nodeFits, installGraft, removeGraft, graftHealth };
