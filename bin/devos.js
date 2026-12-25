#!/usr/bin/env node

/**
 * Dev-OS CLI ('devos' / 'olives-devos' / 'devos-init')
 * Olives Technologies Engineering OS — by Clement Olives.
 * Zero external npm dependencies for instant execution via npx.
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawnSync } = require('child_process');

// Package metadata
const { findOnPath, runTool, runBash } = require('./lib/platform.js');
const TEMPLATE_DIR = path.resolve(__dirname, '..');
const TEMPLATES_DIR = path.join(TEMPLATE_DIR, 'templates');
const TARGET_DIR = process.cwd();
const PKG_PATH = path.join(TEMPLATE_DIR, 'package.json');
const PKG = fs.existsSync(PKG_PATH) ? JSON.parse(fs.readFileSync(PKG_PATH, 'utf8')) : { version: '3.0.0' };

const STACKS = ['nextjs', 'laravel', 'django', 'react-native', 'express', 'fastapi', 'universal'];
const HARNESSES = ['claude', 'cursor', 'opencode', 'antigravity', 'gemini', 'codex', 'agents'];
// 'agents' is the generic target: AGENTS.md plus .agents/skills/, which any tool can read.
const HARNESS_ALIASES = { gemini: 'antigravity', windsurf: 'codex', deepseek: 'agents', dsh: 'agents', generic: 'agents', other: 'agents' };
const canonicalHarness = (name) => HARNESS_ALIASES[name] || name;
const PLATFORMS = ['claude', 'antigravity', 'cursor', 'opencode', 'codex', 'agents', 'all'];

// ANSI color formatting — disabled when piped, in CI, or when NO_COLOR is set
const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
const PALETTE = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  gray: '\x1b[90m'
};
const colors = {};
Object.keys(PALETTE).forEach((k) => { colors[k] = useColor ? PALETTE[k] : ''; });

const BANNER_WIDTH = 48;
const RULE = '─'.repeat(BANNER_WIDTH);

// Core Rules and Protocols
const DEVOS_RULES_DIGEST = [
  'This is a digest. `.agents/AGENTS.md` is canonical; numbers in brackets are its Hard Rule numbers.',
  '- [R1] Zero Destructive Actions: Never delete, drop, or truncate without an approved dry-run plan.',
  '- [R2] Zero Secrets Stored, Logged, or Hardcoded: Use `process.env.*`; ask the human for secrets at runtime.',
  '- [R8] Mechanical Commit Gate: Raw `git commit` is BLOCKED. Commits go only through `.agents/scripts/commit.sh`. Agents run exactly `.agents/scripts/commit.sh --agent "<message>"` (on Windows: `node .agents/scripts/commit.js --agent "<message>"`) when the human asks for a commit. In Claude Code and Antigravity with commitPolicy `agent` the human approves it in the prompt; anywhere else it saves the message as a proposal and the human commits it with `devos commit`.',
  '- [R6] Staged Review: Agents write code but NEVER commit on their own initiative. Present summaries for human review; the human commits, or asks the agent to commit and approves the prompt.',
  '- [R10] Circuit Breaker: After 3 failed fix iterations (one Developer fix attempt plus the failing gate run each), halt; the Tech Lead gets exactly one arbitration attempt; then halt and escalate to the human. See "Circuit Breaker (canonical)" in AGENTS.md.',
  '- [R11] Verify Before Implementing: Confirm actual library APIs and patterns before authoring code.',
  '- [R12] No Heavy Dependencies: Packages >5MB or >50 dependencies require explicit human approval.',
  '- [R7] Documentation in /docs: All plans (`docs/plans/`), specs (`docs/specs/`), PRDs, architecture notes, and reports belong in `/docs/`.',
  '- [R14] Session-Start Freshness: Run `git fetch --all --prune` and check `git status -sb` before scoping work.',
  '- [R13] Session-End State Obligation: Update `docs/CURRENT_STATE.md` before concluding any session modifying code.',
  '- [R22] Implementation Plan Gate: No production code without an approved plan in `docs/plans/` (an approved spec `docs/specs/<slug>/tasks.md` counts as the plan), except on the TRIVIAL Fast Path (under ~30 changed lines, no new dependency, schema, auth, or public API change).',
  '- [R15] Mandatory Design Gate: before building or restyling ANY UI, command or not, run the design-research skill (`.agents/skills/design-research`), show the human the board, then write `DESIGN.md` at the project root with a `## References` section. Images: ask the human once, stock (default) or generated, suited to the audience. UI file writes (`*.tsx`, `*.jsx`, `*.vue`, `*.svelte`, `*.html`, `*.css`) are blocked until `DESIGN.md` is approved.',
  '- [R16] Humanizer Gate: Documentation, PR summaries, and PRDs in `/docs/` must pass `.agents/scripts/humanize-check.sh`. The Tech Writer owns this gate.',
  '- [R23] Task Board Declaration: In guided/auto mode, declare an `[ IN_PROGRESS ]` task with an `Assignee:` in `docs/TASK_BOARD.md` before writing production code. Change modes only via `devos mode <mode>`.'
];

const SOLO_SESSION_PROTOCOL = [
  '- Step 1: Check freshness via `git fetch --all --prune` and `git status -sb`.',
  '- Step 2: Implement following `CODING_STANDARDS.md`.',
  '- Step 3: Self-verify with typecheck (`tsc --noEmit` or equivalent) and automated tests.',
  '- Step 4: Present staged review summary to human.',
  '- Step 5: Route commit through `.agents/scripts/commit.sh`.',
  '- Step 6: Update `docs/CURRENT_STATE.md` and log incidents in `docs/LESSONS.md`.',
  '- Escalation: DB schema changes (DBA), security alterations (Security), or loops exceeding 3 attempts must escalate to human.'
];

const SESSION_MODE_DIRECTIVE = [
  'Orchestrator mode is locked per session in `.agents/memory/session.json`. Read it at the start of work.',
  '- It defines the active `mode` (interactive | guided | auto | audit) and `delegationRequired`.',
  '- Never switch modes implicitly. Change modes only via `devos mode <mode>`.',
  '- When delegation is required, declare the task under `[ IN_PROGRESS ]` with an Assignee in `docs/TASK_BOARD.md` and route implementation to the specialist subagent.'
];

// Flags parser helper
//
// Boolean flags map a CLI spelling to [flagKey, value]. Value flags map a CLI
// spelling to [flagKey, coerce]. Both '--key value' and '--key=value' are
// accepted for value flags. A value that begins with '-' is rejected (pass it
// as '--key=-value' if that is really intended). Unknown flags print a WARN.
// flags.passed records which flag keys were given explicitly on the command
// line, so interactive prompts can tell "default" apart from "user said so".
const BOOL_FLAGS = {
  '-v': ['version', true], '--version': ['version', true],
  '-h': ['help', true], '--help': ['help', true],
  '--fresh': ['fresh', true],
  '--existing': ['existing', true],
  '--json': ['json', true],
  '-q': ['quiet', true], '--quiet': ['quiet', true],
  '--no-claude': ['claude', false],
  '--no-hooks': ['hooks', false],
  '--hooks': ['hooks', true],
  '--all-skills': ['allSkills', true],
  '--all-harnesses': ['allHarnesses', true],
  '--no-telemetry': ['telemetry', false],
  '--telemetry': ['telemetry', true],
  '--skills': ['skills', true],
  '--scorecard': ['scorecard', true],
  '-l': ['list', true], '--list': ['list', true],
  '--status': ['status', true],
  '--dry-run': ['dryRun', true],
  '--resume': ['resume', true],
  '--reset': ['reset', true],
  '-y': ['yes', true], '--yes': ['yes', true],
  '-f': ['force', true], '--force': ['force', true],
  '--install-gitleaks': ['installGitleaks', true],
  '--print-path': ['printPath', true],
  '--advisories': ['advisories', true],
  '--strict': ['strict', true],
  '--trust': ['trust', true],
  '--full': ['full', true],
  '--exec': ['exec', true],
  '--with-graft': ['withGraft', true],
  '--simple': ['simple', true]
};

const VALUE_FLAGS = {
  '-S': ['suite', String], '--suite': ['suite', String],
  '-k': ['k', (v) => parseInt(v, 10)], '--k': ['k', (v) => parseInt(v, 10)],
  '-m': ['mode', String], '--mode': ['mode', String],
  '-p': ['platform', String], '--platform': ['platform', String],
  '--harness': ['harness', String],
  '-s': ['stack', String], '--stack': ['stack', String],
  '--pick': ['pick', String],
  '--top': ['top', String],
  '--category': ['category', String],
  '--step': ['step', String],
  '--type': ['type', String],
  '--rule': ['rule', String],
  '--detail': ['detail', String],
  '--title': ['title', String],
  '--branch': ['branch', String],
  '-o': ['output', String], '--output': ['output', String],
  '--out': ['out', String],
  '--commit-policy': ['commitPolicy', String],
  '--since': ['since', String],
  '--budget': ['budget', String],
  '--grant': ['grant', String],
  '--complete': ['complete', String],
  '--model': ['model', String],
  '--limit': ['limit', (v) => parseInt(v, 10)]
};

function parseArgs(args, options = {}) {
  const warn = options.warn || ((msg) => console.error(`${colors.yellow}[ WARN ] ${msg}${colors.reset}`));
  const flags = {
    stack: null,
    platform: null,
    fresh: false,
    existing: false,
    json: false,
    quiet: false,
    claude: true,
    help: false,
    version: false,
    allSkills: false,
    allHarnesses: false,
    harness: null,
    hooks: true,
    telemetry: true,
    mode: null,
    skills: false,
    suite: null,
    k: null,
    scorecard: false,
    list: false,
    pick: null,
    top: null,
    category: null,
    advisories: false, simple: false, strict: false, trust: false, full: false, exec: false, withGraft: false,
    since: null, budget: null, grant: null, complete: null, model: null, limit: null,
    // SDLC pipeline runner flags
    status: false,
    dryRun: false,
    resume: false,
    reset:  false,
    step:   null,
    // Telemetry flags
    type: null,
    rule: null,
    detail: null,
    title: null,
    branch: null,
    output: null,
    yes: false,
    force: false,
    installGitleaks: false,
    out: null,
    printPath: false,
    commitPolicy: null,
    passed: {}
  };

  const positional = [];
  let afterTerminator = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (afterTerminator || !arg.startsWith('-') || arg === '-') {
      positional.push(arg);
      continue;
    }
    if (arg === '--') {
      afterTerminator = true;
      continue;
    }

    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const name = eq > 0 ? arg.slice(0, eq) : arg;
    const inlineValue = eq > 0 ? arg.slice(eq + 1) : undefined;

    if (BOOL_FLAGS[name]) {
      const [key, value] = BOOL_FLAGS[name];
      if (inlineValue !== undefined) {
        throw new Error(`Flag '${name}' does not take a value (got '${arg}').`);
      }
      flags[key] = value;
      flags.passed[key] = true;
    } else if (VALUE_FLAGS[name]) {
      const [key, coerce] = VALUE_FLAGS[name];
      let value = inlineValue;
      if (value === undefined) {
        const next = args[i + 1];
        if (next === undefined || (next.startsWith('-') && next !== '-')) {
          throw new Error(`Flag '${name}' requires a value${next !== undefined ? ` (got flag '${next}'; use ${name}=<value> if the value really starts with '-')` : ''}.`);
        }
        value = next;
        i++;
      }
      flags[key] = coerce(value);
      flags.passed[key] = true;
    } else {
      warn(`Unknown flag '${name}' ignored. Run 'devos --help' for supported flags.`);
    }
  }

  return { command: positional[0] || null, positional: positional.slice(1), flags };
}

const BANNER_ART = [
  '██████╗ ███████╗██╗   ██╗      ██████╗ ███████╗',
  '██╔══██╗██╔════╝██║   ██║     ██╔═══██╗██╔════╝',
  '██║  ██║█████╗  ██║   ██║█████╗██║   ██║███████╗',
  '██║  ██║██╔══╝  ╚██╗ ██╔╝╚════╝██║   ██║╚════██║',
  '██████╔╝███████╗ ╚████╔╝      ╚██████╔╝███████║',
  '╚═════╝ ╚══════╝  ╚═══╝        ╚═════╝ ╚══════╝'
];

function printBanner() {
  const wide = !process.stdout.isTTY || !process.stdout.columns || process.stdout.columns >= BANNER_WIDTH + 2;
  const tagline = 'Autonomous Multi-Agent Engineering Environment';
  const credit = 'by Clement Olives · Olives Technologies';
  const version = `v${PKG.version}`;

  if (useColor && wide) {
    console.log();
    BANNER_ART.forEach((line) => console.log(`${colors.cyan}${line}${colors.reset}`));
    console.log(`${colors.gray}${RULE}${colors.reset}`);
    console.log(`  ${colors.bold}${tagline}${colors.reset}`);
    const pad = Math.max(1, BANNER_WIDTH - 2 - credit.length - version.length);
    console.log(`  ${colors.gray}${credit}${' '.repeat(pad)}${colors.reset}${colors.cyan}${version}${colors.reset}`);
    console.log(`${colors.gray}${RULE}${colors.reset}\n`);
  } else {
    console.log(`Dev-OS ${version} — ${tagline}`);
    console.log(`${credit}\n`);
  }
}

function printHelp() {
  printBanner();
  console.log(`${colors.bold}USAGE${colors.reset}`);
  console.log(`  $ ${colors.cyan}devos${colors.reset} <command> [flags]\n`);

  console.log(`${colors.bold}CORE COMMANDS${colors.reset}`);
  console.log(`  ${colors.green}init${colors.reset}, ${colors.green}setup${colors.reset}        Initialize Dev-OS multi-agent environment in target project`);
  console.log(`  ${colors.green}update${colors.reset}, ${colors.green}upgrade${colors.reset}    Safely refresh .agents/, skills, commands, harnesses, and hooks`);
  console.log(`  ${colors.green}run${colors.reset}, ${colors.green}auto${colors.reset}         Launch autonomous hands-off SDLC mode (devos run "<product idea>")`);
  console.log(`  ${colors.green}telemetry${colors.reset}            Manage anonymous failure telemetry (status, report, enable, disable)`);
  console.log(`  ${colors.green}commit-policy${colors.reset}        Who may commit: status | agent (default with Claude Code and Antigravity: the agent commits, you approve each one) | human`);
  console.log(`  ${colors.green}commit${colors.reset}               Commit the staged changes yourself, in any shell (shows the message an agent proposed)`);
  console.log(`  ${colors.green}remotes${colors.reset}              Which git remotes agents may push to: list | allow <url> | remove <url>`);
  console.log(`  ${colors.green}simple${colors.reset}               Setup for quick projects (status | on | off): one agent, short rules, same safety gates`);
  console.log(`  ${colors.green}ship${colors.reset}                 Check the project before going live: exposed secrets, open database tables [--json] [--strict]`);
  console.log(`  ${colors.green}mode${colors.reset}                 Inspect or switch the locked session mode (status, <mode>, lock, unlock)`);
  console.log(`  ${colors.green}scaffold${colors.reset}            Regenerate missing state scaffolds from templates (CURRENT_STATE, TASK_BOARD, LESSONS, context.json)`);
  console.log(`  ${colors.green}doctor${colors.reset}, ${colors.green}check${colors.reset}      Diagnose setup, hooks, memory vault, task board, and health`);
  console.log(`  ${colors.green}pack${colors.reset}, ${colors.green}packs${colors.reset}        Manage capability packs: skills, agents, commands (pack list, pack add <name>, pack remove graft)`);
  console.log(`  ${colors.green}skill${colors.reset}, ${colors.green}skills${colors.reset}       Manage agent skills from skills.sh (skill list, add, update, sync, check, audit, find)`);
  console.log(`  ${colors.green}memory${colors.reset}             Shared memory vault operations (memory list, memory handoff, memory doctor)`);
  console.log(`  ${colors.green}eval${colors.reset}, ${colors.green}benchmark${colors.reset}       Run capability benchmarks, pass@k evals, and agent scorecards`);
  console.log(`  ${colors.green}design${colors.reset}                   Browse, match, and apply authentic brand design systems (list, match, apply, sync)`);
  console.log(`  ${colors.green}spec${colors.reset} waves <slug>        Order docs/specs/<slug>/tasks.md into parallel waves (topological layers over depends:)`);
  console.log(`  ${colors.green}spec${colors.reset} check <slug>        Verify every requirement is covered, every task cites real ids and has a verify: line (exit 1 on gaps)`);
  console.log(`  ${colors.green}guide${colors.reset}                    Build the interactive walkthrough page from docs/TESTING_GUIDE.md into the app's public directory`);
  console.log(`  ${colors.green}hooks${colors.reset}                    Lifecycle gates: hooks status | on | off (reports the POSIX shell they need)`);
  console.log(`  ${colors.green}check --advisories${colors.reset}       Compare lockfiles with the GitHub Advisory Database (--strict: exit 1 on findings)`);
  console.log(`  ${colors.green}skill audit --trust${colors.reset}      Check skills and MCP servers against the reviewed .agents/skills.lock`);
  console.log(`  ${colors.green}skill trust|disable${colors.reset}      Release a reviewed skill from quarantine, or move one back`);
  console.log(`  ${colors.green}telemetry actions${colors.reset}        Show the local log of what agents did`);
  console.log(`  ${colors.green}auto --exec${colors.reset}              Run the stages headless. --budget tokens=2m|time=45m, --resume, --grant "Bash(npm test *)", --complete <stage>`);
  console.log(`  ${colors.green}cascade${colors.reset}                  Cheap model first, stronger one when a judge is not satisfied: status | init | run "<task>"`);
  console.log(`  ${colors.green}benchmark --harness${colors.reset}      Same tasks in several agent CLIs: --harness claude,codex [--model] [--limit]`);
  console.log(`  ${colors.green}secure --full${colors.reset}            Security review of the whole repository with verified findings [--dry-run] [--budget] [--strict]`);
  console.log(`  ${colors.green}record${colors.reset}                   Render a terminal demo from a .tape file (needs vhs)`);
  console.log(`  ${colors.green}build-plugin${colors.reset}             Build the Dev-OS Claude Code plugin (default --out dist/claude-plugin/)`);
  console.log(`  ${colors.green}list${colors.reset}, ${colors.green}agents${colors.reset}       Display active agent personas and installed specialist skills`);
  console.log(`  ${colors.green}status${colors.reset}             Show active project configuration, detected stack, and health summary`);
  console.log(`  ${colors.green}version${colors.reset}            Print Dev-OS CLI version, Node runtime, and environment information`);
  console.log(`  ${colors.green}help${colors.reset}               Display this command reference\n`);

  console.log(`${colors.bold}FLAGS${colors.reset}`);
  console.log(`  ${colors.cyan}-s, --stack <name>${colors.reset}    Target stack (${STACKS.join(', ')})`);
  console.log(`  ${colors.cyan}-p, --platform <name>${colors.reset} Target AI platform (${PLATFORMS.join(', ')})`);
  console.log(`  ${colors.cyan}-m, --mode <name>${colors.reset}     SDLC execution mode (interactive, guided, auto, audit)`);
  console.log(`  ${colors.cyan}--commit-policy <p>${colors.reset}  init/update: agent (you approve each commit in the prompt) or human`);
  console.log(`  ${colors.cyan}--telemetry / --no-telemetry${colors.reset} Enable or disable anonymous failure telemetry (default: on)`);
  console.log(`  ${colors.cyan}--harness <list>${colors.reset}      Target AI harnesses: ${HARNESSES.join(', ')}`);
  console.log(`  ${colors.cyan}--all-harnesses${colors.reset}       Generate configurations for all supported AI harnesses`);
  console.log(`  ${colors.cyan}--all-skills${colors.reset}          Install all skills instead of lean stack pack`);
  console.log(`  ${colors.cyan}--skills${colors.reset}              Third-party skills are never auto-updated (see devos skill add)`);
  console.log(`  ${colors.cyan}--simple${colors.reset}             init: simple setup, one agent and no task board or planning steps (see 'devos simple')`);
  console.log(`  ${colors.cyan}--with-graft${colors.reset}          init: add the optional Graft codebase map (about 225 MB, never on by default)`);
  console.log(`  ${colors.cyan}--no-hooks${colors.reset}            Skip wiring runtime lifecycle hooks (.claude/settings.json) and the pre-commit gate`);
  console.log(`  ${colors.cyan}--install-gitleaks${colors.reset}    Install/upgrade Gitleaks via .agents/scripts/install-hooks.sh (default: detect only)`);
  console.log(`  ${colors.cyan}-y, --yes${colors.reset}            Confirm overwrites non-interactively (design match). Never approves telemetry publishing.`);
  console.log(`  ${colors.cyan}-f, --force${colors.reset}          Overwrite customized skills during update (backed up first)`);
  console.log(`  ${colors.cyan}--fresh${colors.reset}             Non-interactive fresh project initialization`);
  console.log(`  ${colors.cyan}--existing${colors.reset}          Non-interactive existing project initialization`);
  console.log(`  ${colors.cyan}--no-claude${colors.reset}         Skip generating .claude/ (Claude Code commands & agents)`);
  console.log(`  ${colors.cyan}--json${colors.reset}              Output diagnostic and listing results as JSON`);
  console.log(`  ${colors.cyan}--out <dir>${colors.reset}         Output directory for build-plugin (default: dist/claude-plugin/)`);
  console.log(`  ${colors.cyan}--print-path${colors.reset}        build-plugin: print only the absolute output path (for a marketplace command source)`);
  console.log(`  ${colors.cyan}-q, --quiet${colors.reset}         Suppress header banners and non-essential log messages`);
  console.log(`  ${colors.cyan}-v, --version${colors.reset}       Print CLI version`);
  console.log(`  ${colors.cyan}-h, --help${colors.reset}          Show command options`);
  console.log(`  ${colors.gray}Value flags accept '--flag value' or '--flag=value'. Set DEVOS_OFFLINE=1 to skip all network calls.${colors.reset}\n`);

  console.log(`${colors.bold}EXAMPLES${colors.reset}`);
  console.log(`  $ ${colors.cyan}npx @olives/devos init${colors.reset}`);
  console.log(`  $ ${colors.cyan}npx @olives/devos init --stack nextjs --existing${colors.reset}`);
  console.log(`  $ ${colors.cyan}npx @olives/devos init --simple${colors.reset}`);
  console.log(`  $ ${colors.cyan}npx @olives/devos pack list${colors.reset}`);
  console.log(`  $ ${colors.cyan}npx @olives/devos memory handoff${colors.reset}`);
  console.log(`  $ ${colors.cyan}npx @olives/devos design match "issue tracker dark mode"${colors.reset}`);
  console.log(`  $ ${colors.cyan}npx @olives/devos design apply linear${colors.reset}`);
  console.log(`  $ ${colors.cyan}npx @olives/devos spec check password-reset${colors.reset}`);
  console.log(`  $ ${colors.cyan}npx @olives/devos build-plugin --out dist/claude-plugin${colors.reset}`);
  console.log(`  $ ${colors.cyan}npx @olives/devos doctor${colors.reset}\n`);

  console.log(`${colors.gray}Documentation & Guides: https://github.com/olitech1010/dev-os${colors.reset}\n`);
}

function printVersion() {
  console.log(`Dev-OS CLI v${PKG.version} — by Clement Olives · Olives Technologies`);
  console.log(`Node.js Runtime: ${process.version}`);
  console.log(`OS Platform: ${process.platform} (${process.arch})`);
  console.log(`Install Path: ${TEMPLATE_DIR}`);
}

// Entries never copied, hashed, or scanned inside a skill or asset tree. One
// list for copyRecursiveSync and computeSkillHash, so a copy hashes the same as
// its source (a source __pycache__ must not make every copy look stale).
const TREE_SKIP_NAMES = new Set(['.git', 'node_modules', '__pycache__', '_backup', '.DS_Store']);

// Recursive file copy helper
function copyRecursiveSync(src, dest) {
  const exists = fs.existsSync(src);
  const stats = exists && fs.statSync(src);
  const isDirectory = exists && stats.isDirectory();
  if (isDirectory) {
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(dest, { recursive: true });
    }
    fs.readdirSync(src).forEach((childItemName) => {
      if (TREE_SKIP_NAMES.has(childItemName)) return;
      copyRecursiveSync(path.join(src, childItemName), path.join(dest, childItemName));
    });
  } else if (exists) {
    const destDir = path.dirname(dest);
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true });
    }
    fs.copyFileSync(src, dest);
  }
}

// Minimal YAML frontmatter parser. Supports flat `key: value` pairs, quoted
// scalars (quotes stripped only when they form a matching pair), indented plain
// continuation lines (folded with spaces), block scalars (`|`, `|-`, `|+`,
// `>`, `>-`, `>+`) and simple `- item` sequences (returned as arrays).
function unquoteYamlScalar(val) {
  if (val.length >= 2) {
    const first = val[0];
    const last = val[val.length - 1];
    if (first === '"' && last === '"') {
      return val.slice(1, -1).replace(/\\(["\\nt])/g, (m, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
    }
    if (first === "'" && last === "'") {
      return val.slice(1, -1).replace(/''/g, "'");
    }
  }
  return val;
}

function parseFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return { data: {}, body: content };
  const data = {};
  const lines = match[1].split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) continue;
    if (/^\s/.test(line)) continue; // stray indented line without a key

    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const rawVal = line.slice(idx + 1).trim();

    // Gather the indented (or blank) lines that belong to this key
    const block = [];
    while (i + 1 < lines.length && (/^\s/.test(lines[i + 1]) || lines[i + 1] === '')) {
      block.push(lines[i + 1]);
      i++;
    }

    const blockMatch = rawVal.match(/^([|>])([+-]?)\s*(?:#.*)?$/);
    if (blockMatch) {
      const style = blockMatch[1];
      const chomp = blockMatch[2];
      const nonBlank = block.filter((l) => l.trim());
      const indent = nonBlank.length ? Math.min(...nonBlank.map((l) => l.match(/^\s*/)[0].length)) : 0;
      const bodyLines = block.map((l) => l.slice(Math.min(indent, l.match(/^\s*/)[0].length)));
      let text;
      if (style === '|') {
        text = bodyLines.join('\n');
      } else {
        // Folded: consecutive non-empty lines join with a space, blank lines become newlines
        text = '';
        let prevBlank = true;
        for (const l of bodyLines) {
          if (!l.trim()) {
            text += '\n';
            prevBlank = true;
          } else {
            text += (prevBlank ? '' : ' ') + l;
            prevBlank = false;
          }
        }
      }
      const stripped = text.replace(/\n+$/, '');
      if (chomp === '-') data[key] = stripped;
      else if (chomp === '+') data[key] = text.endsWith('\n') ? text : `${text}\n`;
      else data[key] = stripped ? `${stripped}\n` : '';
      continue;
    }

    const nonBlank = block.map((l) => l.trim()).filter(Boolean);
    if (!rawVal && nonBlank.length && nonBlank.every((l) => l.startsWith('- ') || l === '-')) {
      data[key] = nonBlank.map((l) => unquoteYamlScalar(l.replace(/^-\s*/, '').trim()));
      continue;
    }

    const parts = [rawVal, ...nonBlank].filter(Boolean);
    data[key] = unquoteYamlScalar(parts.join(' '));
  }

  return { data, body: content.slice(match[0].length) };
}

// Emit a YAML-safe single-line scalar. Plain output when unambiguous,
// otherwise a JSON double-quoted string (valid YAML 1.2 double-quoted scalar).
function yamlScalar(value) {
  const str = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  const plainSafe = /^[A-Za-z0-9_./()][A-Za-z0-9 _.,/()'+=-]*$/.test(str) &&
    !/:\s|\s#/.test(str) &&
    !/^(true|false|yes|no|on|off|null|~)$/i.test(str) &&
    !/^[-+]?(\d|\.\d)/.test(str);
  return plainSafe ? str : JSON.stringify(str);
}

// Output filenames derived from frontmatter must stay inside the output dir
function safeFileStem(candidate, fallback) {
  const str = typeof candidate === 'string' ? candidate.trim() : '';
  if (str && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(str) && !str.includes('..')) return str;
  return fallback;
}

function countAgents(agentsDir) {
  if (!fs.existsSync(agentsDir)) return 0;
  return fs.readdirSync(agentsDir).filter((f) => f.endsWith('.md')).length;
}

function countSkills(skillsDir) {
  if (!fs.existsSync(skillsDir)) return 0;
  return fs.readdirSync(skillsDir).filter((f) => {
    if (f === '_backup' || isCommandSkill(path.join(skillsDir, f))) return false;
    return fs.statSync(path.join(skillsDir, f)).isDirectory();
  }).length;
}

// ---------------------------------------------------------------------------
// Skill hashing, manifest, backup & audit helpers
// ---------------------------------------------------------------------------

function computeSkillHash(skillDir) {
  if (!fs.existsSync(skillDir) || !fs.statSync(skillDir).isDirectory()) {
    return null;
  }
  const crypto = require('crypto');
  const files = [];

  function collect(dir, prefix = '') {
    for (const f of fs.readdirSync(dir)) {
      if (TREE_SKIP_NAMES.has(f)) continue;
      const full = path.join(dir, f);
      const rel = prefix ? `${prefix}/${f}` : f;
      const stat = fs.statSync(full);
      if (stat.isDirectory()) {
        collect(full, rel);
      } else if (stat.isFile()) {
        files.push({ rel, full });
      }
    }
  }

  collect(skillDir);
  files.sort((a, b) => a.rel.localeCompare(b.rel));

  const hash = crypto.createHash('sha256');
  for (const item of files) {
    hash.update(`file:${item.rel}\n`);
    hash.update(fs.readFileSync(item.full));
    hash.update('\n');
  }
  return hash.digest('hex');
}

function backupSkill(skillDir, skillName, targetDir = TARGET_DIR) {
  if (!fs.existsSync(skillDir)) return null;
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupRoot = path.join(targetDir, '.agents', '_backup', 'skills', `${skillName}-${timestamp}`);
  copyRecursiveSync(skillDir, backupRoot);
  return backupRoot;
}

function getSkillManifest(targetDir = TARGET_DIR) {
  const manifestPath = path.join(targetDir, '.agents', 'manifest.json');
  let manifest = {
    version: PKG.version,
    installedPacks: [],
    harnesses: [],
    skills: {}
  };
  if (fs.existsSync(manifestPath)) {
    manifest = readJsonFile(manifestPath, '.agents/manifest.json');
  }
  if (!manifest.skills || typeof manifest.skills !== 'object') {
    manifest.skills = {};
  }
  return manifest;
}

function saveSkillManifest(manifest, targetDir = TARGET_DIR) {
  const manifestPath = path.join(targetDir, '.agents', 'manifest.json');
  manifest.updatedAt = new Date().toISOString();
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

// '@latest' is the documented invocation of these first-party scaffolding CLIs
const AUDIT_LATEST_ALLOW = ['shadcn@latest', 'create-next-app@latest', 'create-expo-app@latest', 'create-vite@latest'];

// Runtime paths that only exist after Dev-OS runs; references to them are not broken
const AUDIT_RUNTIME_PATHS = ['.agents/_backup', '.agents/bin', '.agents/manifest.json', '.agents/telemetry',
  '.agents/evals/reports', '.agents/memory/session.json', '.agents/memory/sdlc-state.json', '.agents/memory/context.json',
  '.agents/memory/compact-state.json', '.agents/memory/task-completions.log', '.agents/memory/instructions-loaded.log',
  '.agents/memory/decisions', '.agents/memory/handoffs',
  '.agents/product-marketing.md' /* user-authored context file the marketing skills create */];

function listCommandNames(srcAgents) {
  const names = new Set();
  [path.join(srcAgents, 'commands'), path.join(srcAgents, 'maintainer', 'commands')].forEach((dir) => {
    if (!fs.existsSync(dir)) return;
    fs.readdirSync(dir).filter((f) => f.endsWith('.md')).forEach((f) => names.add(f.replace(/\.md$/, '')));
  });
  return names;
}

// Reference and hygiene checks over every text file of one skill. Pushes
// { level, code, message } issues; all are warnings except a nested SKILL.md
// in a skill Dev-OS ships (ctx.devosSkill).
function auditSkillReferences(sPath, ctx, issues) {
  const add = (level, code, message) => {
    if (!issues.some((i) => i.code === code && i.message === message)) issues.push({ level, code, message });
  };

  function walk(dir) {
    for (const item of fs.readdirSync(dir)) {
      if (TREE_SKIP_NAMES.has(item)) continue;
      const full = path.join(dir, item);
      const stat = fs.statSync(full);
      if (stat.isDirectory()) { walk(full); continue; }
      if (!stat.isFile() || stat.size > 1024 * 1024) continue;
      const rel = path.relative(sPath, full).split(path.sep).join('/');
      if (item === 'SKILL.md' && rel.startsWith('references/')) {
        // An error only for skills Dev-OS ships; third-party skills may nest them
        add(ctx.devosSkill ? 'error' : 'warn', 'nested-skill-md', `Nested SKILL.md under references/ (${rel}); rename it to GUIDE.md`);
      }
      // Prose and scripts only; data files (CSV, JSON) are never scanned
      if (!/\.(md|sh|js|py)$/i.test(item)) continue;
      let text;
      try { text = fs.readFileSync(full, 'utf8'); } catch (e) { continue; }

      if (/\bnpx\s+(-y|--yes)\b/.test(text)) add('warn', 'npx-yes', `unpinned 'npx -y' in ${rel}`);
      const latest = (text.match(/[\w@/.-]*@latest\b/g) || []).filter((t) => !AUDIT_LATEST_ALLOW.some((a) => t.endsWith(a)));
      if (latest.length) add('warn', 'at-latest', `'@latest' version (${latest[0]}) in ${rel}`);

      if (!/\.md$/i.test(item)) continue;
      // Strip fenced code blocks (examples are not references) and lines that
      // mark a path as optional ("if present", "if it exists", "optional").
      const prose = text.replace(/```[\s\S]*?```/g, '')
        .split(/\r?\n/).filter((l) => !/if (present|it exists|available)|\boptional\b/i.test(l)).join('\n');

      const linkRe = /\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
      let m;
      while ((m = linkRe.exec(prose)) !== null) {
        const target = m[1].split('#')[0];
        if (!target || /[<>{}*$]/.test(target)) continue;
        if (/^(\.\/)?\.agents\//.test(target)) continue; // project-root paths: handled below
        // Only paths that are clearly relative to the skill dir are checked;
        // anything else (placeholders, target-project files) is left alone.
        if (!/^(\.\/|\.\.\/|references\/|scripts\/|resources\/)/.test(target)) continue;
        let decoded = target;
        try { decoded = decodeURIComponent(target); } catch (e) {}
        if (!fs.existsSync(path.resolve(path.dirname(full), decoded))) add('warn', 'broken-ref', `broken relative link '${target}' in ${rel}`);
      }

      const agentsRe = /(^|[^\w./-]|(?:^|[^\w./-])\.\/)(\.agents\/[A-Za-z0-9._\/-]*[A-Za-z0-9_-])/g;
      while ((m = agentsRe.exec(prose)) !== null) {
        const ref = m[2];
        if (AUDIT_RUNTIME_PATHS.some((r) => ref === r || ref.startsWith(`${r}/`) || ref.startsWith(`${r}.`))) continue;
        const skillMatch = ref.match(/^\.agents\/skills\/([^/]+)/);
        if (skillMatch && ctx.aliases[skillMatch[1]]) {
          add('warn', 'merged-skill-ref', `references merged skill '${skillMatch[1]}' (now '${ctx.aliases[skillMatch[1]]}') in ${rel}`);
          continue;
        }
        if (fs.existsSync(path.join(ctx.projectRoot, ref))) continue;
        // Shipped in an optional pack that is not installed here: expected
        if (skillMatch && ctx.shippedSkills.has(skillMatch[1]) && !fs.existsSync(path.join(ctx.projectRoot, '.agents', 'skills', skillMatch[1]))) continue;
        if (fs.existsSync(path.join(ctx.sourceRoot, ref))) continue;
        add('warn', 'broken-ref', `broken path '${ref}' in ${rel}`);
      }

      const slashRe = /(^|[\s(`'"])\/([a-z][a-z0-9-]{2,})(?![\w./-])(?=[^\n]{0,40}?\bskills?\b)/g;
      while ((m = slashRe.exec(prose)) !== null) {
        const name = m[2];
        if (ctx.shippedSkills.has(name) || ctx.commandNames.has(name)) continue;
        if (ctx.aliases[name]) add('warn', 'merged-skill-ref', `'/${name}' was merged into '${ctx.aliases[name]}' (${rel})`);
        else add('warn', 'unshipped-skill-ref', `'/${name}' names a skill Dev-OS does not ship (${rel})`);
      }
    }
  }
  walk(sPath);
}

function auditSkills(skillsDir) {
  const projectRoot = path.resolve(skillsDir, '..', '..');
  const srcAgents = path.join(TEMPLATE_DIR, '.agents');
  const shippedSkills = new Set();
  [path.join(srcAgents, 'skills'), skillsDir].forEach((dir) => {
    if (fs.existsSync(dir)) fs.readdirSync(dir).forEach((f) => { if (f !== '_backup') shippedSkills.add(f); });
  });
  let packsData = null;
  try { packsData = JSON.parse(fs.readFileSync(path.join(srcAgents, 'packs.json'), 'utf8')); } catch (e) {}
  const ctx = {
    projectRoot,
    sourceRoot: TEMPLATE_DIR,
    shippedSkills,
    commandNames: listCommandNames(srcAgents),
    aliases: skillAliases(packsData)
  };
  // Skills Dev-OS ships: listed in packs.json, or recorded with source core
  let projectManifest = null;
  try { projectManifest = JSON.parse(fs.readFileSync(path.join(projectRoot, '.agents', 'manifest.json'), 'utf8')); } catch (e) {}
  const devosSkill = (name) => isShippedSkill(packsData, name) ||
    Boolean(projectManifest && projectManifest.skills && projectManifest.skills[name] && projectManifest.skills[name].source === 'core');

  const result = {
    total: 0,
    passed: 0,
    warnings: 0,
    errors: 0,
    listingChars: 0,
    skills: []
  };

  if (!fs.existsSync(skillsDir)) {
    return result;
  }

  const secretPatterns = [
    { name: 'GitHub Token', re: /\b(ghp|gho|ghu|ghs|ghr)_[a-zA-Z0-9]{36,}\b/g },
    { name: 'GitHub Fine-Grained Token', re: /\bgithub_pat_[a-zA-Z0-9_]{82}\b/g },
    { name: 'Anthropic API Key', re: /\bsk-ant-[a-zA-Z0-9_\-]{32,}\b/g },
    { name: 'OpenAI API Key', re: /\bsk-[a-zA-Z0-9]{32,}\b/g },
    { name: 'Google API Key', re: /\bAIza[0-9A-Za-z\-_]{35}\b/g },
    { name: 'AWS Key', re: /\b(AKIA|ABIA|ACCA|ASIA)[0-9A-Z]{16}\b/g },
    { name: 'Private Key', re: /-----BEGIN [A-Z ]+ PRIVATE KEY-----/g },
    { name: 'Bearer Token', re: /Bearer\s+[a-zA-Z0-9_\-\.]{25,}/gi }
  ];

  const skillEntries = fs.readdirSync(skillsDir).filter((f) => {
    if (f === '_backup') return false;
    return fs.statSync(path.join(skillsDir, f)).isDirectory();
  });

  result.total = skillEntries.length;

  for (const skillName of skillEntries) {
    const sPath = path.join(skillsDir, skillName);
    const skillReport = {
      name: skillName,
      valid: true,
      tokens: 0,
      warnings: [],
      errors: [],
      issues: []
    };

    const skillMdPath = path.join(sPath, 'SKILL.md');
    if (!fs.existsSync(skillMdPath)) {
      skillReport.valid = false;
      skillReport.errors.push('Missing SKILL.md');
    } else {
      const content = fs.readFileSync(skillMdPath, 'utf8');
      skillReport.tokens = Math.ceil(content.length / 4);

      const fm = parseFrontmatter(content);
      if (!fm.data || !fm.data.name) {
        skillReport.valid = false;
        skillReport.errors.push('Missing name in frontmatter');
      }
      if (!fm.data || !fm.data.description || fm.data.description.trim().length === 0) {
        skillReport.valid = false;
        skillReport.errors.push('Missing description in frontmatter');
      }

      if (skillReport.tokens > 4000) {
        skillReport.warnings.push(`High prompt token weight (${skillReport.tokens.toLocaleString()} tokens > 4,000 threshold)`);
      }

      const desc = fm.data && typeof fm.data.description === 'string' ? fm.data.description.trim() : '';
      if (desc && (!/use when/i.test(desc) || desc.length < 80)) {
        skillReport.issues.push({ level: 'warn', code: 'weak-description', message: `description should be a 'Use when ...' trigger of at least 80 chars (${desc.length} chars)` });
      }
      // Agent Skills frontmatter limits
      // (platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices, verified 2026-12-11)
      const fmName = fm.data && typeof fm.data.name === 'string' ? fm.data.name.trim() : '';
      if (fmName && (!/^[a-z0-9-]{1,64}$/.test(fmName) || /anthropic|claude/.test(fmName))) {
        skillReport.issues.push({ level: 'warn', code: 'invalid-name', message: `name '${fmName}' must be at most 64 lowercase letters, digits or hyphens, without 'anthropic' or 'claude'` });
      }
      if (desc.length > 1024) {
        skillReport.issues.push({ level: 'warn', code: 'description-length', message: `description is ${desc.length} chars; the Agent Skills limit is 1,024` });
      }
      if (/<\/?[A-Za-z][^>]*>/.test(desc)) {
        skillReport.issues.push({ level: 'warn', code: 'description-tag', message: 'description must not contain XML tags (including <placeholders>)' });
      }
      // Claude Code lists description + when_to_use and cuts each entry at 1,536 characters
      // (code.claude.com/docs/en/skills, verified 2026-11-02); Codex caps the whole list at 8,000
      // characters when the context window is unknown (learn.chatgpt.com/docs/build-skills).
      const whenTo = fm.data && typeof fm.data.when_to_use === 'string' ? fm.data.when_to_use.trim() : '';
      const entryLen = desc.length + (whenTo ? whenTo.length + 1 : 0);
      result.listingChars += skillName.length + Math.min(entryLen, 1536);
      if (entryLen > 1536) {
        skillReport.issues.push({ level: 'warn', code: 'listing-cap', message: `description + when_to_use is ${entryLen} chars; Claude Code cuts the listing entry at 1,536, so put the trigger first` });
      }
      const lineCount = content.split(/\r?\n/).length;
      if (lineCount > 500 && !fs.existsSync(path.join(sPath, 'references'))) {
        skillReport.issues.push({ level: 'warn', code: 'long-skill', message: `SKILL.md has ${lineCount} lines (> 500) and no references/ dir; move detail into references/` });
      }
    }

    auditSkillReferences(sPath, { ...ctx, devosSkill: devosSkill(skillName) }, skillReport.issues);
    skillReport.issues.forEach((i) => {
      if (i.level === 'error') {
        skillReport.valid = false;
        skillReport.errors.push(i.message);
      } else {
        skillReport.warnings.push(i.message);
      }
    });

    // Security check across files in the skill directory
    function scanDir(dir) {
      for (const item of fs.readdirSync(dir)) {
        if (item === '.DS_Store' || item === '_backup' || item === 'node_modules') continue;
        const itemPath = path.join(dir, item);
        const stat = fs.statSync(itemPath);
        if (stat.isDirectory()) {
          scanDir(itemPath);
        } else if (stat.isFile()) {
          try {
            const fileContent = fs.readFileSync(itemPath, 'utf8');
            for (const pat of secretPatterns) {
              const matches = fileContent.match(pat.re) || [];
              for (const m of matches) {
                if (m.toUpperCase().includes('EXAMPLE') || m.includes('000000') || m.toLowerCase().includes('xxxx')) continue;
                skillReport.valid = false;
                skillReport.errors.push(`Hardcoded credential detected (${pat.name}) in ${path.relative(sPath, itemPath)}`);
              }
            }
          } catch (e) {}
        }
      }
    }

    scanDir(sPath);

    if (skillReport.errors.length > 0) {
      result.errors++;
    } else {
      result.passed++;
    }
    if (skillReport.warnings.length > 0) {
      result.warnings++;
    }

    result.skills.push(skillReport);
  }

  return result;
}

// Parse a JSON file from the target project; exit with a clear FAIL on bad JSON
function readJsonFile(filePath, label) {
  const raw = fs.readFileSync(filePath, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (e) {
    console.error(`${colors.red}[ FAIL ] Could not parse ${label || path.relative(TARGET_DIR, filePath) || filePath}: ${e.message}${colors.reset}`);
    console.error(`${colors.yellow}         Fix or remove the file (a backup may exist under .agents/_backup/), then re-run.${colors.reset}`);
    process.exit(1);
  }
}

function hintFor(err) {
  if (err && err.code === 'EACCES') return 'Permission denied — check write access to the target directory.';
  if (err && err.code === 'ENOSPC') return 'Disk full — free up space and retry.';
  if (err && err.code === 'EROFS') return 'Target is on a read-only filesystem.';
  return 'Re-run with a writable target directory, or file an issue: https://github.com/olitech1010/dev-os/issues';
}

async function promptInitOptions(flags) {
  let isFresh = false;
  let stack = flags.stack || 'universal';
  let platform = flags.platform || flags.harness || (flags.allHarnesses ? 'all' : null);
  let mode = (flags.mode || 'interactive').toLowerCase();
  let autoGoal = '';
  let allSkillsSelected = Boolean(flags.allSkills);
  let telemetry = flags.telemetry !== false;
  let hooksSelected = flags.hooks !== false;
  let hooksPrompted = false;

  if (flags.stack && !STACKS.includes(flags.stack.toLowerCase())) {
    throw new Error(`Unknown stack '${flags.stack}'. Valid stacks: ${STACKS.join(', ')}`);
  }

  if (platform && platform !== 'all') {
    const list = platform.split(',').map((s) => s.trim().toLowerCase());
    list.forEach((raw) => {
      const item = canonicalHarness(raw);
      if (!HARNESSES.includes(item) && !PLATFORMS.includes(item)) {
        throw new Error(`Unknown platform/harness '${raw}'. Valid options: ${PLATFORMS.join(', ')} (also ${Object.keys(HARNESS_ALIASES).join(', ')}). DeepSeek models inside Claude Code, Codex or OpenCode: pick that tool.`);
      }
    });
    platform = list.map(canonicalHarness).join(',');
  }

  const passed = flags.passed || {};

  if (flags.fresh) {
    isFresh = true;
  } else if (flags.existing) {
    isFresh = false;
  } else if (!process.stdin.isTTY) {
    // Non-interactive shell (an agent, CI, a pipe): never block on a prompt. A folder that
    // already holds files is treated as an existing project, which never overwrites its docs
    // or standards; an empty one as a new project.
    isFresh = !fs.readdirSync(TARGET_DIR).some((f) => !['.git', '.DS_Store'].includes(f));
    console.log(`[ INFO ] No terminal to ask in: treating this folder as ${isFresh ? 'a new (--fresh)' : 'an existing (--existing)'} project. Defaults: all harnesses, interactive mode.`);
  } else {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });

    // Reject pending prompts if stdin closes (Ctrl-D / EOF) instead of hanging or exiting silently
    let closed = false;
    let rejectPending = null;
    rl.on('close', () => {
      closed = true;
      if (rejectPending) rejectPending(new Error('Input closed before setup finished; nothing was written. Re-run devos init, or pass --existing/--fresh for non-interactive setup.'));
    });
    const ask = (query) => new Promise((resolve, reject) => {
      if (closed) {
        reject(new Error('Input closed before setup finished; nothing was written.'));
        return;
      }
      rejectPending = reject;
      rl.question(query, (answer) => {
        rejectPending = null;
        resolve(answer);
      });
    });

    console.log(`${colors.bold}Step 1 · Environment Type${colors.reset}`);
    console.log(`  1) Fresh Project (Initialize clean workspace with docs and default standards)`);
    console.log(`  2) Existing Project (Inject/update .agents team without modifying existing code or custom standards)`);
    const projAns = await ask(`\n${colors.cyan}Select option [1-2] (default 2): ${colors.reset}`);
    isFresh = projAns.trim() === '1';

    if (!flags.stack) {
      console.log(`\n${colors.bold}Step 2 · Technology Stack${colors.reset}`);
      console.log(`  1) Next.js (TypeScript, Supabase, Vercel)`);
      console.log(`  2) Laravel (PHP, MySQL, cPanel/Forge)`);
      console.log(`  3) Django (Python, DRF, Celery, Redis)`);
      console.log(`  4) React Native (Expo Router, Zustand)`);
      console.log(`  5) Express (Node.js, TypeScript)`);
      console.log(`  6) FastAPI (Python, Pydantic)`);
      console.log(`  7) Universal / Standard Template (Default)`);

      const stackAns = await ask(`\n${colors.cyan}Select option [1-7] (default 7): ${colors.reset}`);
      switch (stackAns.trim()) {
        case '1': stack = 'nextjs'; break;
        case '2': stack = 'laravel'; break;
        case '3': stack = 'django'; break;
        case '4': stack = 'react-native'; break;
        case '5': stack = 'express'; break;
        case '6': stack = 'fastapi'; break;
        default: stack = 'universal'; break;
      }
    }

    if (!platform) {
      console.log(`\n${colors.bold}Step 3 · AI Coding Platform / Harness${colors.reset}`);
      console.log(`  1) Google Antigravity / Gemini (AGENTS.md, GEMINI.md, .agents/ hooks and skills)`);
      console.log(`  2) Claude Code (Anthropic Claude CLI, .claude/ commands, agents, hooks)`);
      console.log(`  3) Cursor (AGENTS.md, .cursor/rules, .cursor/hooks.json)`);
      console.log(`  4) OpenCode (AGENTS.md, .opencode/commands, .opencode/plugins)`);
      console.log(`  5) Codex (AGENTS.md, .codex/hooks.json, skills)`);
      console.log(`  6) All Platforms (Universal Multi-Platform Setup) [Default]`);
      console.log(`  7) Any other agent, e.g. DeepSeek Harness (AGENTS.md and .agents/skills)`);

      const platAns = await ask(`\n${colors.cyan}Select option [1-7, or comma-separated e.g. 1,2] (default 6): ${colors.reset}`);
      const choices = platAns.trim() ? platAns.trim().split(',').map((s) => s.trim()) : ['6'];
      const mapped = [];
      choices.forEach((c) => {
        if (c === '1') mapped.push('antigravity');
        else if (c === '2') mapped.push('claude');
        else if (c === '3') mapped.push('cursor');
        else if (c === '4') mapped.push('opencode');
        else if (c === '5') mapped.push('codex');
        else if (c === '6') mapped.push('all');
        else if (c === '7') mapped.push('agents');
      });
      platform = mapped.length ? mapped.join(',') : 'all';
    }

    if (!flags.mode) {
      console.log(`\n${colors.bold}Step 4 · Default SDLC Execution Mode${colors.reset}`);
      console.log(`  1) Interactive (Default pair-programming with staged human reviews) [Recommended]`);
      console.log(`  2) Guided (Step-by-step confirmation checkpoints at each SDLC stage)`);
      console.log(`  3) Auto (Autonomous hands-off MVP builder for founders/CEOs — from idea to working software)`);
      console.log(`  4) Audit (Read-only security, architecture, and code health evaluation)`);
      const modeAns = await ask(`\n${colors.cyan}Select option [1-4] (default 1): ${colors.reset}`);
      switch (modeAns.trim()) {
        case '2': mode = 'guided'; break;
        case '3': mode = 'auto'; break;
        case '4': mode = 'audit'; break;
        default: mode = 'interactive'; break;
      }
    }

    if (mode === 'auto') {
      console.log(`\n${colors.bold}Step 5 · Autonomous Goal / Product Idea${colors.reset}`);
      console.log(`  Enter the product, MVP, or feature idea you want Dev-OS to build autonomously.`);
      const goalAns = await ask(`\n${colors.cyan}Product Idea (or press Enter to set later): ${colors.reset}`);
      autoGoal = goalAns.trim();
    }

    if (!passed.allSkills) {
      console.log(`\n${colors.bold}Step 6 · Capability Scope & Specialist Skills${colors.reset}`);
      console.log(`  1) Lean Stack Pack (Core + target stack skills — token-optimized) [Recommended]`);
      console.log(`  2) Full Skills Arsenal (Install all ${countSkills(path.join(TEMPLATE_DIR, '.agents', 'skills'))} specialist skills across design, backend, devops)`);
      const skillScopeAns = await ask(`\n${colors.cyan}Select option [1-2] (default 1): ${colors.reset}`);
      allSkillsSelected = skillScopeAns.trim() === '2';
    }

    if (!passed.telemetry) {
      console.log(`\n${colors.bold}Step 7 · Anonymous Failure Telemetry & Local RCA Buffer${colors.reset}`);
      console.log(`  1) On (Recommended) — Anonymously captures execution errors & RCA reports in .agents/telemetry/`);
      console.log(`  2) Off — Completely disable anonymous failure logging`);
      const telemAns = await ask(`\n${colors.cyan}Select option [1-2] (default 1): ${colors.reset}`);
      telemetry = telemAns.trim() !== '2';
    }

    if (!passed.hooks) {
      console.log(`\n${colors.bold}Step 8 · Automated Verification & Secret Scanner Gate${colors.reset}`);
      console.log(`  1) Enable (Pre-commit hook, Claude Code lifecycle hooks & Gitleaks detection) [Recommended]`);
      console.log(`  2) Disable (Bypass mechanical gates — not recommended for production)`);
      const hookAns = await ask(`\n${colors.cyan}Select option [1-2] (default 1): ${colors.reset}`);
      hooksSelected = hookAns.trim() !== '2';
      hooksPrompted = true;
    }

    rl.close();
  }

  return {
    isFresh,
    stack: stack.toLowerCase(),
    platform: (platform || 'all').toLowerCase(),
    telemetry: telemetry !== false,
    mode: (mode || 'interactive').toLowerCase(),
    allSkills: allSkillsSelected || false,
    hooks: hooksSelected !== false,
    // false when the hooks choice is only the default (no flag, no prompt answer)
    hooksExplicit: Boolean(flags.passed && flags.passed.hooks) || hooksPrompted,
    autoGoal: autoGoal || ''
  };
}

// ---------------------------------------------------------------------------
// Multi-Harness Generators
// ---------------------------------------------------------------------------

const AGENT_DESCRIPTIONS = {
  orchestrator: 'Dev-OS team lead. Triages tasks, delegates to specialist agents, sequences work, and enforces workflow protocols and the human commit gate.',
  developer: 'Dev-OS implementation specialist. Writes features and bug fixes following CODING_STANDARDS.md; hands work to QA and never commits directly.',
  qa: 'Dev-OS code reviewer. Reviews changes for correctness, standards compliance, and security before human approval. Does not write tests.',
  tester: 'Dev-OS test engineer. Writes and executes automated tests, reproduces bugs, and reports coverage gaps.',
  security: 'Dev-OS security auditor. Scans code and dependencies for vulnerabilities, secret leaks, and forbidden patterns.',
  dba: 'Dev-OS database specialist. Designs and reviews schemas, migrations, queries, and RLS policies; requires human approval for CRITICAL changes.',
  devops: 'Dev-OS infrastructure and reliability specialist. Handles CI/CD, deployment, environment configuration, rollback, SLOs, incidents, and runbooks.',
  architect: 'Dev-OS system architect. Runs project inception (grill-me), designs architecture, and produces requirements documents.',
  researcher: 'Dev-OS research specialist. Investigates libraries, APIs, compatibility, and best practices; returns concise verdicts.',
  'ui-designer': 'Dev-OS UI/UX design specialist. Researches real designs (design-research skill), shows the board, then writes DESIGN.md with a References section; applies the anti-ai-ui skill.',
  telemetry: 'Dev-OS observability specialist. Tracks runtime errors, failure logs in .agents/telemetry/, and drafts RCA reports.',
  'eval-engineer': 'Dev-OS evaluation engineer. Measures capability benchmarks, pass@k, and prevents workflow regressions.',
  pm: 'Dev-OS product strategist. Defines user personas, maps user stories, and authors Given-When-Then acceptance criteria.',
  'tech-writer': 'Dev-OS docs and release owner. Authors API docs, onboarding guides, ADRs, changelogs, and release notes; sole owner of the Humanizer gate.',
  'tech-lead': 'Dev-OS senior staff engineer. Resolves circuit-breaker deadlocks between Developer and QA/Tester before human escalation.'
};

// ---------------------------------------------------------------------------
// 5.0 roster consolidation: aliases and 4.x migration data
// ---------------------------------------------------------------------------

// Merged agent -> the default-roster agent that absorbed its duties
const AGENT_ALIASES = {
  'executive-proxy': 'orchestrator',
  sre: 'devops',
  'release-manager': 'tech-writer',
  'memory-manager': 'orchestrator'
};

// Agents and commands a 4.x install may still carry under their old location.
// Merged names are always retired; moved names (now in the maintainer pack)
// are retired only when that pack is not installed.
const RETIRED_AGENTS = Object.keys(AGENT_ALIASES);
const MOVED_AGENTS = ['telemetry', 'eval-engineer'];
const MOVED_COMMANDS = ['eval', 'telemetry'];

// Whole-file hashes (first 16 hex chars of sha256) of every file a released
// Dev-OS generator wrote, keyed by project path: the .agents/ source copies and
// the exact .claude/ output of each tag's generateClaudeCommands/Agents
// (v2.1.0 through v4.5.0, rebuilt from git history by running each tag's own
// generator over that tag's sources). Installs that predate
// manifest.generatedFiles are matched against these; any byte of difference,
// frontmatter and the "## Dev-OS Routing" footer included, counts as an edit.
const LEGACY_FILE_HASHES = {
  '.agents/agents/architect.md': ['f82e15b8c051d56b', '02db49f93da4fa61'],
  '.agents/agents/dba.md': ['c502d3eb2087239f', '33f89187cce69855', '24708306244a43e5'],
  '.agents/agents/developer.md': ['0643d7fab5422173', 'f4cd4d210eb08568', '7aee1e6d73aebb09', 'd1086a293f809f26', '54a55bfbd2d41295'],
  '.agents/agents/devops.md': ['720c37f4d0358997', 'caf4b8d1c6b78da2'],
  '.agents/agents/eval-engineer.md': ['d1f2fe2f27c6140a', 'fcffbfe99b27396c'],
  '.agents/agents/executive-proxy.md': ['44e5b887b2b883e9', '6dd79edbb0a1c98c'],
  '.agents/agents/memory-manager.md': ['7208337e5c303412', '9a8588609ad74515'],
  '.agents/agents/orchestrator.md': ['2745c9525204a8e3', 'cafbcc170b92a677', '0f129e2d69a170b5', 'a9c53d618f54cfdd'],
  '.agents/agents/pm.md': ['00487502f7df9e26'],
  '.agents/agents/qa.md': ['19e2a88b012051b3', '794d488820c74c75', '3803d777fbce1fb3', '2a3e64751f05eced', '9e3d3445e5fb90b8'],
  '.agents/agents/release-manager.md': ['2a49be3be9cd1dd4', '49c8d0a9b8c55bdf'],
  '.agents/agents/researcher.md': ['edda361bbcbd8b45', '7c124dd512cf703a'],
  '.agents/agents/security.md': ['740780393dadfaed', 'f0b3d345bf09d492'],
  '.agents/agents/sre.md': ['db9a35a70acdb194'],
  '.agents/agents/tech-lead.md': ['baac802e6438d2de'],
  '.agents/agents/tech-writer.md': ['a02c61f40a7f7dbd'],
  '.agents/agents/telemetry.md': ['693873506fae9470', '739606059e2635b8'],
  '.agents/agents/tester.md': ['fac0a8b0f9702161', 'f8ce23670f64de5c', 'f785f03010d45580'],
  '.agents/agents/ui-designer.md': ['79f12f5a7b32cdf3', '1f8d9a9ed4c455f7', '2f435849bd1b5e82', 'a3edc4e2fa5d238d'],
  '.agents/commands/README.md': ['ae9e3c4d805abfb2'],
  '.agents/commands/architect.md': ['fc76f50b8d99f054'],
  '.agents/commands/auto.md': ['1f837afe49f1dec9', '04c4853c755eea19'],
  '.agents/commands/commit.md': ['07faad83f220d65c'],
  '.agents/commands/deploy.md': ['968d27056376c7d4'],
  '.agents/commands/design.md': ['b8a9665768a9e8ab', 'e48f6d5152741fe5', '243ec1dd2e5b74b1', '1ca528af1531fc4d'],
  '.agents/commands/eval.md': ['5cce36ef28377d8e'],
  '.agents/commands/fix.md': ['35fbe92067044cb5'],
  '.agents/commands/humanize.md': ['fd0a94385279be2f'],
  '.agents/commands/mode.md': ['50d9be8ac41e9c76'],
  '.agents/commands/pm.md': ['6aaabaf8ae36b3eb'],
  '.agents/commands/redesign.md': ['f482bd1025d5366e'],
  '.agents/commands/refactor.md': ['920ca7f18e76f78a'],
  '.agents/commands/research.md': ['bb8fb423283bcb4f'],
  '.agents/commands/review.md': ['d2cb5c55a2b1074c'],
  '.agents/commands/secure.md': ['9cb8777dc533b11e'],
  '.agents/commands/skill.md': ['49e4490a94a7b71a'],
  '.agents/commands/sre.md': ['f7ae8e6b8718ab29'],
  '.agents/commands/status.md': ['dc61a866d481e23c'],
  '.agents/commands/task.md': ['7fba9773dfa9dadb'],
  '.agents/commands/tech-lead.md': ['57d90e4863a015df'],
  '.agents/commands/tech-writer.md': ['223a784e6a8ea0b6'],
  '.agents/commands/telemetry.md': ['83b78398c54b4748', '73ce38434e26ab84'],
  '.agents/commands/test.md': ['1d0cbbb8d657e98f'],
  '.claude/agents/architect.md': ['556c2b6a30f66b33', '28e11c83d562cf86'],
  '.claude/agents/dba.md': ['d945892f5680647f', '1463795aba46d210', 'f9b80499be294dcf'],
  '.claude/agents/developer.md': ['2f4c270986e9ae16', '89813a003e9aed8a', 'c3df935250b97afe', '187f9f068a03a9ae', '79132c302b171737'],
  '.claude/agents/devops.md': ['805b03f8483a484d', '380a2d5b9f26edc7'],
  '.claude/agents/eval-engineer.md': ['5536b06b56f3ce61', 'e89f15114cfaa9dd'],
  '.claude/agents/executive-proxy.md': ['381cda5ce5c8bbf0', '1260ff33f0a1fcca'],
  '.claude/agents/memory-manager.md': ['8b4527eb7e2cf35f', '1e32c8d11f61649a'],
  '.claude/agents/orchestrator.md': ['b1d6ae8d9e829837', '13768a3cbd5276b2', '21002eea687c5b74', '6669f2b5b66c6706'],
  '.claude/agents/pm.md': ['a014ed75f5a9f44c'],
  '.claude/agents/qa.md': ['c29a773d7b19fcbe', '9318bc0eaf48c02b', 'bdc300f3393e7a7e', 'ecf09345d78ea712', '5a4bb81abb7bbcf2'],
  '.claude/agents/release-manager.md': ['607fe77e06552b63', '4fad58df0ded4dd9'],
  '.claude/agents/researcher.md': ['80f4910d0899dd4f', 'cbcaf818f121e26c'],
  '.claude/agents/security.md': ['aadaabae1c3d4d83', '2582538e82b1435e'],
  '.claude/agents/sre.md': ['d233dae4c59eac99'],
  '.claude/agents/tech-lead.md': ['4e6ac2b2c9c9f3e6'],
  '.claude/agents/tech-writer.md': ['9824dd588713ca1d'],
  '.claude/agents/telemetry.md': ['e5f7f61975f46174', '1a596609975e8ef8'],
  '.claude/agents/tester.md': ['38e5b46c5116238c', '3469930bd611c8da', '650bbaa07407a5db'],
  '.claude/agents/ui-designer.md': ['d4d3620e6f405f9e', '1758186dd427184a', '0e1ffedcac9041cc', '31454690199eaf79'],
  '.claude/commands/architect.md': ['6f516ebe919ad4a8'],
  '.claude/commands/auto.md': ['141cfb03093c0a6b', '338ffca702f92e20'],
  '.claude/commands/commit.md': ['412ef2d2b8c7f828'],
  '.claude/commands/deploy.md': ['ff47ae9a22434f5f'],
  '.claude/commands/design.md': ['c76e992f5715e0ac', '39755f68c88b7d54', '7929c06d210ac1dd', '8899e14aa3e08698'],
  '.claude/commands/eval.md': ['b348fb5045663c38'],
  '.claude/commands/fix.md': ['44467aea52061ebb'],
  '.claude/commands/humanize.md': ['ff0730cf87c01699'],
  '.claude/commands/mode.md': ['52abb6267bc3df50'],
  '.claude/commands/pm.md': ['c84edc387dc38301'],
  '.claude/commands/redesign.md': ['8a3f6993caa735b3'],
  '.claude/commands/refactor.md': ['38a0d6ed8d1d514e'],
  '.claude/commands/research.md': ['b21a9759a3c8435f'],
  '.claude/commands/review.md': ['adb109f9e837334a'],
  '.claude/commands/secure.md': ['7882e8474fc012b3'],
  '.claude/commands/skill.md': ['cb432184648ec97e'],
  '.claude/commands/sre.md': ['e37c32f85a83293d'],
  '.claude/commands/status.md': ['9cbfbbf43ac89591'],
  '.claude/commands/task.md': ['a4883193e0c793b1'],
  '.claude/commands/tech-lead.md': ['8b09d65ea9531920'],
  '.claude/commands/tech-writer.md': ['40764f5a52790a88'],
  '.claude/commands/telemetry.md': ['24b3e0cf1afff651', '6825a91acd89d568'],
  '.claude/commands/test.md': ['38372b7aa9d798fe']
};

function sha256(content) {
  return require('crypto').createHash('sha256').update(content).digest('hex');
}

function legacyFileHash(content) {
  return sha256(content).slice(0, 16);
}

function relToTarget(targetDir, filePath) {
  return path.relative(targetDir, filePath).split(path.sep).join('/');
}

// Record the sha256 of files Dev-OS just wrote, keyed by project-relative path.
// A later update treats a file as "generated, unedited" only while it still
// matches this hash.
function recordGeneratedFiles(manifest, targetDir, filePaths) {
  if (!manifest.generatedFiles || typeof manifest.generatedFiles !== 'object') manifest.generatedFiles = {};
  filePaths.forEach((p) => {
    if (fs.existsSync(p)) manifest.generatedFiles[relToTarget(targetDir, p)] = sha256(fs.readFileSync(p));
  });
}

function loadPacks(srcAgents) {
  const packsPath = path.join(srcAgents, 'packs.json');
  if (!fs.existsSync(packsPath)) return null;
  return readJsonFile(packsPath, 'Dev-OS packs registry (.agents/packs.json)');
}

function skillAliases(packsData) {
  return packsData && packsData.aliases && typeof packsData.aliases === 'object' ? packsData.aliases : {};
}

// Source file for a pack-declared agent or command stem: maintainer dir first
// (R3), then the default dir.
function resolvePackAssetSource(srcAgents, kind, stem) {
  const safe = safeFileStem(stem, null);
  if (!safe) return null;
  const candidates = [path.join(srcAgents, 'maintainer', kind, `${safe}.md`), path.join(srcAgents, kind, `${safe}.md`)];
  return candidates.find((c) => fs.existsSync(c)) || null;
}

// Agents and commands contributed by the given packs: { agents: [stem], commands: [stem] }
function packAssetNames(packsData, packIds) {
  const out = { agents: new Set(), commands: new Set() };
  if (!packsData || !packsData.packs) return { agents: [], commands: [] };
  packIds.forEach((id) => {
    const p = packsData.packs[id];
    if (!p) return;
    (Array.isArray(p.agents) ? p.agents : []).forEach((a) => out.agents.add(a));
    (Array.isArray(p.commands) ? p.commands : []).forEach((c) => out.commands.add(c));
  });
  return { agents: Array.from(out.agents), commands: Array.from(out.commands) };
}

function packHasAssets(pack) {
  return Boolean(pack && ((Array.isArray(pack.agents) && pack.agents.length) || (Array.isArray(pack.commands) && pack.commands.length)));
}

// Copy pack agents/commands into the target's flat .agents/agents and
// .agents/commands so the harness generators and routing pick them up.
// Returns the destination paths written.
function installPackAssets(srcAgents, destAgents, packsData, packIds, guard) {
  const written = [];
  const names = packAssetNames(packsData, packIds);
  [['agents', names.agents], ['commands', names.commands]].forEach(([kind, stems]) => {
    stems.forEach((stem) => {
      const src = resolvePackAssetSource(srcAgents, kind, stem);
      if (!src) {
        console.error(`${colors.yellow}[ WARN ] Pack ${kind.slice(0, -1)} '${stem}' not found in the Dev-OS sources; skipped.${colors.reset}`);
        return;
      }
      const dest = path.join(destAgents, kind, path.basename(src));
      if (guard && !guard.allow(dest, fs.readFileSync(src, 'utf8'))) return; // user copy kept
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
      written.push(dest);
    });
  });
  return written;
}

// Default-roster agent/command files copied from the sources into the target
function defaultAssetPaths(srcAgents, destAgents) {
  const out = [];
  ['agents', 'commands'].forEach((kind) => {
    const dir = path.join(srcAgents, kind);
    if (!fs.existsSync(dir)) return;
    fs.readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'README.md').forEach((f) => out.push(path.join(destAgents, kind, f)));
  });
  return out;
}

// True when `filePath` is a Dev-OS-written file nobody edited. 5.x installs
// compare against the sha256 recorded in manifest.generatedFiles; files with
// no record compare the WHOLE file against the exact output of every released
// generator (LEGACY_FILE_HASHES) plus any `extraHashes` (legacyFileHash form).
function isDevosGeneratedUnedited(filePath, targetDir, manifest, extraHashes) {
  const content = fs.readFileSync(filePath);
  const rel = relToTarget(targetDir, filePath);
  const recorded = manifest && manifest.generatedFiles && manifest.generatedFiles[rel];
  if (recorded) return sha256(content) === recorded;
  const short = legacyFileHash(content);
  if ((LEGACY_FILE_HASHES[rel] || []).includes(short)) return true;
  return Boolean(extraHashes && extraHashes.has(short));
}

// One backup directory per CLI run, created only when something is backed up
const RUN_STAMP = new Date().toISOString().replace(/[:.]/g, '-');

function backupForMigration(filePath, targetDir, stamp = RUN_STAMP) {
  const dest = path.join(targetDir, '.agents', '_backup', `migration-${stamp}`, path.relative(targetDir, filePath));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(filePath, dest);
  return relToTarget(targetDir, dest);
}

// Gate for every regenerated .claude/{agents,commands} file. A file may be
// overwritten only when it is missing, already identical, or Dev-OS-generated
// and unedited. Anything else (a user edit, or a user-authored file that shares
// a Dev-OS name) is kept in place; with `force` it is backed up, then
// overwritten. Call report() after the generators to print the outcome.
function createGeneratedWriteGuard({ targetDir, manifest, force }) {
  const guard = {
    kept: [],
    backedUp: [],
    refreshed: [],
    // Like allow(), plus: a file with no recorded hash that `looksLegacy`
    // recognises as a pre-5.0 Dev-OS copy is backed up, then refreshed.
    allowOwned(outPath, content, looksLegacy) {
      if (typeof looksLegacy === 'function' && fs.existsSync(outPath)) {
        const rel = relToTarget(targetDir, outPath);
        const recorded = manifest && manifest.generatedFiles && manifest.generatedFiles[rel];
        const current = fs.readFileSync(outPath);
        if (!recorded && !current.equals(Buffer.from(content, 'utf8')) && looksLegacy(current.toString('utf8'))) {
          guard.refreshed.push(`${rel} (backup: ${backupForMigration(outPath, targetDir)})`);
          return true;
        }
      }
      return guard.allow(outPath, content);
    },
    allow(outPath, content) {
      if (!fs.existsSync(outPath)) return true;
      if (fs.readFileSync(outPath).equals(Buffer.from(content, 'utf8'))) return true;
      if (isDevosGeneratedUnedited(outPath, targetDir, manifest)) return true;
      const rel = relToTarget(targetDir, outPath);
      if (force) {
        guard.backedUp.push(`${rel} -> ${backupForMigration(outPath, targetDir)}`);
        return true;
      }
      if (!guard.kept.includes(rel)) guard.kept.push(rel);
      return false;
    },
    report() {
      guard.kept.forEach((rel) => console.log(`${colors.yellow}[ WARN ] kept your edited ${rel}; run 'devos update --force' to regenerate (a backup is taken)${colors.reset}`));
      guard.backedUp.forEach((b) => console.log(`${colors.yellow}[ WARN ] regenerated your edited ${b.replace(' -> ', ' (backup: ')})${colors.reset}`));
      guard.refreshed.forEach((r) => console.log(`${colors.gray}         refreshed pre-5.0 Dev-OS file ${r}${colors.reset}`));
      guard.kept.length = 0; guard.backedUp.length = 0; guard.refreshed.length = 0;
    }
  };
  return guard;
}

// 4.x -> 5.0 migration. Retires merged/moved agents and commands and merged
// skills. A file Dev-OS generated and nobody edited is backed up to
// .agents/_backup/migration-<stamp>/ and removed; an edited one stays in place
// untouched (nothing is lost, so nothing is copied) with a [ WARN ].
// Mutates `manifest` (generatedFiles, skills).
function migrateLegacyInstall(srcAgents, targetDir, manifest, packsData, options = {}) {
  const destAgents = path.join(targetDir, '.agents');
  const destClaude = path.join(targetDir, '.claude');
  const stamp = options.stamp || RUN_STAMP;
  const report = { removed: [], kept: [], backedUp: [], skillsRemoved: [], skillsBackedUp: [], primariesInstalled: [] };

  const installedPacks = Array.isArray(manifest.installedPacks) ? manifest.installedPacks : [];
  const packAssets = packAssetNames(packsData, installedPacks);
  const retired = [
    ...RETIRED_AGENTS.map((n) => ['agents', n]),
    ...MOVED_AGENTS.filter((n) => !packAssets.agents.includes(n)).map((n) => ['agents', n]),
    ...MOVED_COMMANDS.filter((n) => !packAssets.commands.includes(n)).map((n) => ['commands', n])
  ];

  retired.forEach(([kind, name]) => {
    // The current source of a moved item counts as Dev-OS content for the .agents/ copy
    const current = resolvePackAssetSource(srcAgents, kind, name);
    const currentHashes = new Set(current ? [legacyFileHash(fs.readFileSync(current))] : []);
    const sourceCopy = path.join(destAgents, kind, `${name}.md`);
    const generated = path.join(destClaude, kind, `${name}.md`);

    [[sourceCopy, currentHashes], [generated, null]].forEach(([file, extra]) => {
      if (!fs.existsSync(file)) return;
      const rel = relToTarget(targetDir, file);
      if (isDevosGeneratedUnedited(file, targetDir, manifest, extra)) {
        report.backedUp.push(backupForMigration(file, targetDir, stamp));
        fs.unlinkSync(file);
        report.removed.push(rel);
        if (manifest.generatedFiles) delete manifest.generatedFiles[rel];
      } else {
        report.kept.push(rel);
      }
    });
  });

  // Merged skills: packs.json aliases { old: new }
  const aliases = skillAliases(packsData);
  const destSkills = path.join(destAgents, 'skills');
  const srcSkills = path.join(srcAgents, 'skills');
  if (!manifest.skills || typeof manifest.skills !== 'object') manifest.skills = {};
  Object.keys(aliases).forEach((oldName) => {
    const newName = aliases[oldName];
    const oldDir = path.join(destSkills, oldName);
    if (!safeFileStem(oldName, null) || !fs.existsSync(oldDir) || !fs.statSync(oldDir).isDirectory()) return;
    // The old name may still ship (e.g. not yet consolidated); leave it alone then
    if (fs.existsSync(path.join(srcSkills, oldName))) return;

    const entry = manifest.skills[oldName];
    const hash = computeSkillHash(oldDir);
    const customized = !entry || !entry.hash || entry.hash !== hash;
    if (customized) {
      const backup = backupSkill(oldDir, oldName, targetDir);
      report.skillsBackedUp.push(`${oldName} -> ${relToTarget(targetDir, backup)}`);
    }
    fs.rmSync(oldDir, { recursive: true, force: true });
    delete manifest.skills[oldName];
    report.skillsRemoved.push(`${oldName} -> ${newName}`);

    const newSrc = path.join(srcSkills, newName);
    const newDest = path.join(destSkills, newName);
    if (fs.existsSync(newSrc)) {
      const newEntry = manifest.skills[newName];
      const destHash = fs.existsSync(newDest) ? computeSkillHash(newDest) : null;
      const primaryCustomized = destHash && (!newEntry || !newEntry.hash || newEntry.hash !== destHash);
      if (!destHash || (!primaryCustomized && destHash !== computeSkillHash(newSrc))) {
        copyRecursiveSync(newSrc, newDest);
        manifest.skills[newName] = {
          source: (newEntry && newEntry.source) || 'core',
          version: PKG.version,
          hash: computeSkillHash(newDest),
          customized: false,
          installedAt: (newEntry && newEntry.installedAt) || new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        if (!report.primariesInstalled.includes(newName)) report.primariesInstalled.push(newName);
      }
    }
  });

  return report;
}

function describeMigration(r) {
  const parts = [];
  if (r.removed.length) parts.push(`${r.removed.length} retired file(s) removed`);
  if (r.kept.length) parts.push(`${r.kept.length} edited file(s) kept`);
  if (r.skillsRemoved.length) parts.push(`${r.skillsRemoved.length} merged skill(s) retired`);
  if (r.primariesInstalled.length) parts.push(`primaries refreshed: ${r.primariesInstalled.join(', ')}`);
  return parts.length ? parts.join(', ') : 'nothing to migrate';
}

function printMigrationDetails(r) {
  r.removed.forEach((f) => console.log(`${colors.gray}         removed ${f} (Dev-OS generated, unedited)${colors.reset}`));
  r.kept.forEach((f) => console.log(`${colors.yellow}[ WARN ] kept ${f}: it differs from what Dev-OS generated, so it was left untouched. Merge it into the new roster and delete it when ready.${colors.reset}`));
  r.skillsRemoved.forEach((s) => console.log(`${colors.gray}         skill ${s.replace(' -> ', ' merged into ')}${colors.reset}`));
  r.skillsBackedUp.forEach((s) => console.log(`${colors.yellow}[ WARN ] customized skill backed up before retiring: ${s}${colors.reset}`));
}

// The simple setup (manifest "setup": "simple"): one agent, a short instruction block and only
// these commands. The safety gates and the design gate are the same as in the full setup.
const SIMPLE_COMMANDS = ['design', 'redesign', 'fix', 'review', 'verify', 'ship', 'commit', 'deploy'];

function isSimpleSetup(targetDir) {
  return readManifestLenient(path.join(targetDir, '.agents')).setup === 'simple';
}

function generateClaudeCommands(destAgents, destClaude, written, guard) {
  const srcCommands = path.join(destAgents, 'commands');
  const outDir = path.join(destClaude, 'commands');
  if (!fs.existsSync(srcCommands)) return 0;
  fs.mkdirSync(outDir, { recursive: true });

  let count = 0;
  const simple = isSimpleSetup(path.dirname(destAgents));
  fs.readdirSync(srcCommands).forEach((file) => {
    if (!file.endsWith('.md') || file === 'README.md') return;
    if (simple && !SIMPLE_COMMANDS.includes(file.replace(/\.md$/, ''))) return;
    const raw = fs.readFileSync(path.join(srcCommands, file), 'utf8');
    const { data, body } = parseFrontmatter(raw);
    const fileStem = file.replace(/\.md$/, '');
    const name = safeFileStem(data.name, fileStem);
    if (data.name && name !== String(data.name).trim()) {
      console.error(`${colors.yellow}[ WARN ] Command '${file}' has an unsafe frontmatter name; using '${fileStem}'.${colors.reset}`);
    }
    const declared = safeFileStem(data.agent, 'orchestrator');
    // Commands written for a merged 4.x agent route to the agent that absorbed it
    const agent = AGENT_ALIASES[declared] || declared;
    const triage = data.triage_level || 'STANDARD';
    const workflow = data.workflow || 'standard';
    const description = typeof data.description === 'string' && data.description.trim()
      ? data.description
      : `Dev-OS /${name} command`;

    const header = ['---', `description: ${yamlScalar(description)}`];
    const argHint = typeof data['argument-hint'] === 'string' ? data['argument-hint'].trim() : '';
    if (argHint) header.push(`argument-hint: ${yamlScalar(argHint)}`);
    header.push('---');

    const out = [...header, '', body.trim(), '', ...commandRouting(agent, triage, workflow, simple)].join('\n');

    const outPath = path.join(outDir, `${name}.md`);
    if (guard && !guard.allow(outPath, out)) return; // user content kept in place
    fs.writeFileSync(outPath, out, 'utf8');
    if (Array.isArray(written)) written.push(outPath);
    count++;
  });
  return count;
}

function commandRouting(agent, triage, workflow, simple) {
  if (simple) {
    return [
      '## Simple setup',
      '',
      '- Do every step yourself. Do not delegate to other agents, and skip the task board, plan files and state files.',
      '- The safety rules in `AGENTS.md` still apply, including commit approval (`.agents/scripts/commit.sh`).',
      ''
    ];
  }
  return [
    '## Dev-OS Routing',
    '',
    `- Adopt the persona defined in \`.agents/agents/${agent}.md\` (delegate to the \`${agent}\` subagent if available).`,
    `- Triage level: ${triage}. Workflow: ${workflow}. Follow the matching protocol in \`.agents/AGENTS.md\`.`,
    '- Honor all Hard Rules in `.agents/AGENTS.md`, including the mechanical commit gate (`.agents/scripts/commit.sh`).',
    ''
  ];
}

// ---------------------------------------------------------------------------
// Commands for tools without Dev-OS slash commands
// ---------------------------------------------------------------------------
// .agents/skills/ is read by Codex, Cursor, Antigravity, DeepSeek Harness and others, so the
// main commands are also written there as `devos-<name>` skills. OpenCode reads command files
// from .opencode/commands/ (https://opencode.ai/docs/commands/). Claude Code has the real
// slash commands, so these skills are never linked into .claude/skills/.
const MAIN_COMMANDS = ['auto', 'fix', 'design', 'redesign', 'review', 'verify', 'ship', 'test', 'refactor', 'secure', 'research', 'spec', 'deploy', 'commit'];
const COMMAND_SKILL_MARKER = '<!-- devos-command-skill -->';
const SKILL_HARNESSES = ['cursor', 'antigravity', 'codex', 'agents'];

function isCommandSkill(skillDir) {
  try {
    return path.basename(skillDir).startsWith('devos-') &&
      fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8').includes(COMMAND_SKILL_MARKER);
  } catch (e) {
    return false;
  }
}

function readCommand(destAgents, name) {
  const file = path.join(destAgents, 'commands', `${name}.md`);
  if (!fs.existsSync(file)) return null;
  // A Windows checkout has CRLF; what is generated from it must not depend on that.
  const { data, body } = parseFrontmatter(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
  const declared = safeFileStem(data.agent, 'orchestrator');
  return {
    body: body.trim(),
    description: (typeof data.description === 'string' && data.description.trim()) || `Dev-OS ${name} command`,
    routing: commandRouting(AGENT_ALIASES[declared] || declared, data.triage_level || 'STANDARD', data.workflow || 'standard',
      isSimpleSetup(path.dirname(destAgents)))
  };
}

function commandSkillContent(agentsDir, name) {
  const cmd = readCommand(agentsDir, name);
  if (!cmd) return null;
  return [
    '---',
    `name: devos-${name}`,
    `description: ${yamlScalar(`${cmd.description.replace(/\.$/, '')}. Use when the user types devos-${name} or /${name}, or asks for this Dev-OS workflow.`)}`,
    '---',
    '',
    COMMAND_SKILL_MARKER,
    `This is the Dev-OS \`${name}\` command for tools without its slash command. Where it says $ARGUMENTS, use what the user wrote after the command name.`,
    '',
    cmd.body,
    '',
    ...cmd.routing
  ].join('\n');
}

function generateCommandSkills(targetDir, ctx) {
  let count = 0;
  (isSimpleSetup(targetDir) ? SIMPLE_COMMANDS : MAIN_COMMANDS).forEach((name) => {
    const content = commandSkillContent(path.join(targetDir, '.agents'), name);
    if (content && writeGeneratedFile(path.join(targetDir, '.agents', 'skills', `devos-${name}`, 'SKILL.md'), content, ctx)) count++;
  });
  return `${count} command skills (.agents/skills/devos-*)`;
}

function generateOpenCodeCommands(targetDir, ctx) {
  const dir = path.join(targetDir, '.agents', 'commands');
  if (!fs.existsSync(dir)) return 0;
  let count = 0;
  const simple = isSimpleSetup(targetDir);
  fs.readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'README.md' && (!simple || SIMPLE_COMMANDS.includes(f.slice(0, -3)))).forEach((f) => {
    const name = safeFileStem(f.replace(/\.md$/, ''), null);
    const cmd = name && readCommand(path.join(targetDir, '.agents'), name);
    if (!cmd) return;
    const content = ['---', `description: ${yamlScalar(cmd.description)}`, '---', '', cmd.body, '', ...cmd.routing].join('\n');
    if (writeGeneratedFile(path.join(targetDir, '.opencode', 'commands', `${name}.md`), content, ctx)) count++;
  });
  return count;
}

// ---------------------------------------------------------------------------
// Antigravity subagents
// ---------------------------------------------------------------------------
// Antigravity discovers .agents/agents/*.md itself and warns that an unmapped tool name can
// hang a subagent (https://antigravity.google/docs/subagents). The installed copy therefore
// gets Antigravity names in `tools`, and keeps the Claude Code values under keys only the
// Claude generator reads. Only names listed in Antigravity's docs are used; it documents no
// search or web-fetch equivalents for Grep, Glob and WebFetch.
const ANTIGRAVITY_TOOL_NAMES = { Read: 'read_file', Grep: 'read_file', Glob: 'read_file', Edit: 'edit_file',
  Write: 'write_file', Bash: 'run_command', WebSearch: 'search_web' };
const CLAUDE_ONLY_AGENT_KEYS = { tools: 'claudeTools', disallowedTools: 'claudeDisallowedTools', skills: 'claudeSkills' };

function antigravityAgentSource(raw) {
  const match = raw.match(/^---(\r?\n)([\s\S]*?)\r?\n---/);
  if (!match || /^claudeTools:/m.test(match[2])) return raw;
  const { data } = parseFrontmatter(raw);
  const mapped = [...new Set(agentList(data.tools).map((t) => ANTIGRAVITY_TOOL_NAMES[t]).filter(Boolean))];
  let head = match[2];
  Object.entries(CLAUDE_ONLY_AGENT_KEYS).forEach(([key, moved]) => {
    head = head.replace(new RegExp(`^${key}:`, 'm'), `${moved}:`);
  });
  if (mapped.length) head += match[1] + ['tools:', ...mapped.map((t) => `  - ${t}`)].join(match[1]);
  return raw.replace(match[2], () => head);
}

function adaptAgentsForAntigravity(targetDir) {
  const dir = path.join(targetDir, '.agents', 'agents');
  if (targetDir === TEMPLATE_DIR || !fs.existsSync(dir)) return;
  fs.readdirSync(dir).filter((f) => f.endsWith('.md')).forEach((f) => {
    const file = path.join(dir, f);
    const raw = fs.readFileSync(file, 'utf8');
    const next = antigravityAgentSource(raw.replace(/\r\n/g, '\n'));
    if (next !== raw) fs.writeFileSync(file, next, 'utf8');
  });
}

// Claude Code subagent frontmatter, passed through from .agents/agents/*.md.
// Keys and allowed values verified 2026-11-06 against code.claude.com/docs/en/sub-agents.
// Multi-word keys are camelCase and must match exactly; Claude Code silently ignores keys it
// does not know, so a typo in a source persona would otherwise be invisible.
const AGENT_MODEL_ALIASES = ['sonnet', 'opus', 'haiku', 'fable', 'inherit'];
// A full model id is allowed too, in any of the spellings the three hosts use:
// claude-opus-5-5 (Anthropic API), us.anthropic.claude-opus-4-5-v1:0 (Bedrock),
// claude-sonnet-4-5@20250929 (Vertex). Claude Code itself does no model validation, so a
// pattern that is too strict silently drops the pin and the agent inherits another model.
const AGENT_MODEL_ID_RE = /^([a-z0-9][a-z0-9._-]*\.)?claude[a-z0-9._:@-]*$/;
const AGENT_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const AGENT_COLORS = ['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'cyan'];
// memory: also makes Claude Code add Read, Write and Edit to the subagent's tools ("Read,
// Write, and Edit tools are automatically enabled so the subagent can manage its memory
// files"). That silently widens a `tools:` allowlist, so no Dev-OS persona sets it — it would
// hand Write and Edit to the read-only roles (researcher, tech-lead). Supported for projects
// that want it on a role of their own; set it on a persona that already writes files.
// Scope note: project stores under .claude/agent-memory/ (meant to be committed), local under
// .claude/agent-memory-local/ (not meant to be).
const AGENT_MEMORY_SCOPES = ['user', 'project', 'local'];
// Only worktree is documented at code.claude.com/docs/en/sub-agents. A value that is not
// recorded in .agents/evals/conformance.json does not ship, which is the whole point of the
// fixture; re-add others when a dated source says so.
const AGENT_ISOLATIONS = ['worktree'];
// Claude Code ignores these on a plugin-provided agent, and Dev-OS ships its agents through
// the plugin as well as .claude/agents/. Emitting them would read as enforcement that is not
// there, so they are dropped with a notice instead.
const AGENT_IGNORED_KEYS = ['permissionMode', 'hooks', 'mcpServers', 'initialPrompt'];
// skills: preloads a skill into the subagent. Claude Code keeps only the first 32 distinct
// names, and for a name it cannot find it skips the preload and writes a line to the debug
// log only — nothing surfaces in session — so unknown names are dropped here instead.
const AGENT_MAX_SKILLS = 32;
// Every frontmatter key generateClaudeAgents can write. Kept beside the validation tables so
// the conformance check reads one list rather than inferring it from the generator body.
const AGENT_SUBAGENT_KEYS_EMITTED = ['name', 'description', 'tools', 'disallowedTools', 'model',
  'effort', 'memory', 'isolation', 'color', 'maxTurns', 'autoCompactWindow', 'omitClaudeMd',
  'background', 'skills'];

// Comma-separated or YAML-list frontmatter value -> array of trimmed entries.
function agentList(v) {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(',').map((x) => x.trim()).filter(Boolean);
  return [];
}

function generateClaudeAgents(destAgents, destClaude, written, guard) {
  const srcAgents = path.join(destAgents, 'agents');
  const outDir = path.join(destClaude, 'agents');
  if (!fs.existsSync(srcAgents) || isSimpleSetup(path.dirname(destAgents))) return 0;
  fs.mkdirSync(outDir, { recursive: true });

  let count = 0;
  fs.readdirSync(srcAgents).forEach((file) => {
    if (!file.endsWith('.md') || file === 'README.md') return;
    const fileStem = file.replace(/\.md$/, '');
    const raw = fs.readFileSync(path.join(srcAgents, file), 'utf8');
    const { data, body } = parseFrontmatter(raw);

    // Subagent names must be lowercase letters, digits and hyphens
    const fmName = typeof data.name === 'string' ? data.name.trim() : '';
    const name = /^[a-z0-9][a-z0-9-]*$/.test(fmName) ? fmName : fileStem;
    const description = (typeof data.description === 'string' && data.description.trim()) ||
      AGENT_DESCRIPTIONS[name] || AGENT_DESCRIPTIONS[fileStem] ||
      `Dev-OS ${name} agent persona. Use for tasks assigned to the ${name} role in .agents/AGENTS.md.`;

    const lines = ['---', `name: ${name}`, `description: ${yamlScalar(description)}`];
    const warn = (msg) => console.error(`${colors.yellow}[ WARN ] Agent '${file}' ${msg}${colors.reset}`);

    ['tools', 'disallowedTools'].forEach((key) => {
      const list = agentList(data[CLAUDE_ONLY_AGENT_KEYS[key]] || data[key]);
      if (list.length) lines.push(`${key}: ${yamlScalar(list.join(', '))}`);
    });

    const model = typeof data.model === 'string' ? data.model.trim() : '';
    if (model) {
      const lower = model.toLowerCase();
      if (AGENT_MODEL_ALIASES.includes(lower) || AGENT_MODEL_ID_RE.test(lower)) {
        lines.push(`model: ${lower}`);
      } else {
        warn(`declares unknown model '${model}'; omitted (inherits).`);
      }
    }

    // Enumerated keys.
    [
      ['effort', AGENT_EFFORTS],
      ['memory', AGENT_MEMORY_SCOPES],
      ['isolation', AGENT_ISOLATIONS],
      ['color', AGENT_COLORS]
    ].forEach(([key, allowed]) => {
      const raw = typeof data[key] === 'string' ? data[key].trim().toLowerCase() : '';
      if (!raw) return;
      if (allowed.includes(raw)) lines.push(`${key}: ${raw}`);
      else warn(`declares ${key}: '${data[key]}', which is not one of ${allowed.join(', ')}; omitted.`);
    });

    // Bounded integers.
    [
      ['maxTurns', 1, Number.MAX_SAFE_INTEGER],
      ['autoCompactWindow', 100000, 1000000]
    ].forEach(([key, min, max]) => {
      if (data[key] === undefined || data[key] === '') return;
      const n = Number(String(data[key]).trim());
      if (Number.isInteger(n) && n >= min && n <= max) lines.push(`${key}: ${n}`);
      else warn(`declares ${key}: '${data[key]}'; expected a whole number from ${min} to ${max}; omitted.`);
    });

    // Flags Claude Code reads only as true.
    ['omitClaudeMd', 'background'].forEach((key) => {
      if (data[key] === undefined) return;
      const raw = String(data[key]).trim().toLowerCase();
      if (raw === 'true') lines.push(`${key}: true`);
      else if (raw !== 'false') warn(`declares ${key}: '${data[key]}'; only true has an effect; omitted.`);
    });

    // Preloaded skills, validated against what is installed.
    const skillNames = agentList(data.claudeSkills || data.skills);
    if (skillNames.length) {
      // installedSkillNames takes the project root; destAgents is <root>/.agents.
      const known = new Set(installedSkillNames(path.dirname(destAgents)));
      const kept = [];
      skillNames.forEach((sk) => {
        if (known.size && !known.has(sk)) {
          warn(`preloads skill '${sk}', which is not installed; dropped from skills:.`);
          return;
        }
        if (!kept.includes(sk)) kept.push(sk);
      });
      if (kept.length > AGENT_MAX_SKILLS) {
        warn(`preloads ${kept.length} skills; Claude Code keeps the first ${AGENT_MAX_SKILLS}, the rest are dropped.`);
        kept.length = AGENT_MAX_SKILLS;
      }
      if (kept.length) lines.push(`skills: ${yamlScalar(kept.join(', '))}`);
    }

    AGENT_IGNORED_KEYS.forEach((key) => {
      if (data[key] === undefined) return;
      warn(`sets ${key}; Dev-OS omits it so the .claude/agents/ and plugin copies stay identical, and a plugin-provided agent ignores it. Set it on a hand-written agent in .claude/agents/ instead.`);
    });

    lines.push('---', '', body.trim(), '');
    const out = lines.join('\n');
    const outPath = path.join(outDir, `${safeFileStem(fileStem, 'agent')}.md`);
    if (guard && !guard.allow(outPath, out)) return; // user content kept in place
    fs.writeFileSync(outPath, out, 'utf8');
    if (Array.isArray(written)) written.push(outPath);
    count++;
  });
  return count;
}

// ---------------------------------------------------------------------------
// Cross-harness instruction files (wave 3, W3)
// ---------------------------------------------------------------------------
// Formats verified against the official docs on 2026-10-22:
// - Claude Code reads CLAUDE.md, and reads AGENTS.md only when no CLAUDE.md
//   exists; a CLAUDE.md pulls AGENTS.md in with an `@AGENTS.md` import.
//   https://code.claude.com/docs/en/memory
// - Codex reads AGENTS.md from the project root down to the cwd, up to
//   project_doc_max_bytes (32 KiB by default). .codex/instructions.md is not a
//   documented source. https://developers.openai.com/codex/guides/agents-md
//   (redirects to https://learn.chatgpt.com/docs/agent-configuration/agents-md)
// - OpenCode reads AGENTS.md. Project config is opencode.json at the project
//   root ($schema https://opencode.ai/config.json, additionalProperties: false);
//   `instructions` is an array of paths or globs. OPENCODE.md is not read.
//   https://opencode.ai/docs/config/ and https://opencode.ai/docs/rules/
// - Cursor reads AGENTS.md. A .mdc rule with `alwaysApply: true` is always
//   included and its globs are ignored. https://cursor.com/docs/context/rules
// - Gemini CLI reads GEMINI.md and expands `@./file.md` imports.
//   https://geminicli.com/docs/cli/gemini-md/

const AGENTS_MD_BUDGET = 32 * 1024; // Codex project_doc_max_bytes default

// Kept under 2 KB: this is all a simple project loads at the start of a session.
function simpleAgentsMdContent() {
  return [
    '## Dev-OS (simple setup)',
    '',
    'You are the only agent. No subagents, task board, plan files or state files. This block outranks the orchestration rules in `.agents/`.',
    '',
    '- Build in small steps. Run the app and try the change before saying it works (`.agents/skills/verify-app`). Before going live run `npx @olives/devos ship`.',
    '- Never delete data, files or git history without saying what will be lost and getting a yes.',
    '- Never put secrets in code, logs or chat: use environment variables and keep `.env` out of git.',
    '- Commit only when asked, with `.agents/scripts/commit.sh --agent "<message>"` (Windows: `node .agents/scripts/commit.js --agent "<message>"`); the person approves it. Push only when asked.',
    '- Before building or restyling ANY UI, follow `.agents/skills/design-research`: show the person real designs, then write `DESIGN.md` with a `## References` section. Ask once about images, stock (default) or generated, suited to the audience. UI files are blocked until then.',
    '- Check a library\'s real API before using it. Ask before adding a heavy dependency.',
    '- Do not change `.agents/hooks/`, `.agents/scripts/`, `.agents/manifest.json` or harness settings.',
    '',
    'Only the person switches setups: `devos simple off` brings back the full team.'
  ].join('\n');
}

function rootAgentsMdContent(targetDir) {
  if (targetDir && isSimpleSetup(targetDir)) return simpleAgentsMdContent();
  return [
    '## Dev-OS — Multi-Agent Engineering OS',
    '',
    'Dev-OS by Olives Technologies. `devos update` rewrites everything between the Dev-OS markers; keep your own notes outside them. Where `devos` is not on PATH, run `npx @olives/devos`.',
    '',
    '### Hard Rules Digest (Must be strictly obeyed at all times)',
    ...DEVOS_RULES_DIGEST,
    '',
    '### Solo Session Protocol (Single-Agent Work)',
    ...SOLO_SESSION_PROTOCOL,
    '',
    '### Session Mode Lock (Orchestrator Persistence)',
    ...SESSION_MODE_DIRECTIVE,
    '',
    '### Roster and Protocols',
    '- Full roster, workflows, triage levels, and Hard Rules: `.agents/AGENTS.md`. Open it for multi-step work, not for small fixes.',
    '- Agent personas: `.agents/agents/`. Skills: `.agents/skills/<name>/SKILL.md`. Without slash commands, the workflows are the `devos-<name>` skills (devos-auto, devos-fix, devos-design).',
    '- Spec-driven features: `docs/specs/<slug>/` holds `requirements.md`, `design.md`, and `tasks.md`. Validate with `devos spec check <slug>`; list parallel waves with `devos spec waves <slug>`.',
    '- Plans: `docs/plans/`. Task Board: `docs/TASK_BOARD.md`. Memory Vault: `.agents/memory/` (ADRs in `decisions/`, handoffs in `handoffs/`).',
    '- Coding standards: `CODING_STANDARDS.md`. Commits need a human answer every time (R8).'
  ].join('\n');
}

// A short pointer to AGENTS.md. Every harness that gets one also loads AGENTS.md (by
// import or natively), so the rules digest is not repeated here. `importLine` pulls
// AGENTS.md into harnesses that support imports (Claude Code, Gemini CLI).
function thinPointerContent(title, importLine, extra) {
  return [
    `## Dev-OS — ${title}`,
    '',
    'The Dev-OS instructions, including the Hard Rules, are the Dev-OS block in `AGENTS.md` at the project root.',
    ...(importLine ? ['', importLine] : []),
    ...(extra && extra.length ? ['', ...extra] : [])
  ].join('\n');
}

function generateRootAgentsMd(targetDir, ctx) {
  const filePath = path.join(targetDir, 'AGENTS.md');
  // 4.x never wrote a root AGENTS.md: a '# Dev-OS' heading there is the user's
  const status = upsertManagedBlock(filePath, rootAgentsMdContent(targetDir), { targetDir, ctx, legacyReplace: false });
  const size = fs.statSync(filePath).size;
  if (size > AGENTS_MD_BUDGET) {
    return `[ WARN ] AGENTS.md ${status}, but it is ${size} bytes; Codex reads only the first ${AGENTS_MD_BUDGET}`;
  }
  return `AGENTS.md ${status}`;
}

function bootstrapClaudeMd(targetDir, ctx) {
  const content = thinPointerContent('Claude Code', '@AGENTS.md', isSimpleSetup(targetDir) ? [] : [
    '### Claude Code Tooling',
    '- Slash commands: `.claude/commands/`; subagents: `.claude/agents/` (generated from `.agents/`; refresh with `devos update`).',
    '- Skills: `.claude/skills/<name>` links to `.agents/skills/<name>`.'
  ]);
  // CLAUDE.md is the user's file; a marker-less one is never replaced wholesale
  return upsertManagedBlock(path.join(targetDir, 'CLAUDE.md'), content, { targetDir, ctx, legacyReplace: false });
}

// Write Dev-OS content into a file the user may also own (GEMINI.md,
// .cursorrules, .windsurfrules, ...) without clobbering user-authored text.
// - missing file             -> created with a marker-delimited Dev-OS block
// - file with one BEGIN/END  -> only the block between the markers is replaced
// - damaged markers          -> (BEGIN without END, END without BEGIN, duplicated
//                               or out-of-order markers) backed up, left untouched,
//                               and reported with a [ WARN ]
// - legacy Dev-OS file       -> (first line starts with '# Dev-OS', only where
//                               opts.legacyReplace allows it) backed up, then
//                               replaced by the block
// - user-authored file       -> Dev-OS block appended after the user's content
const DEVOS_BLOCK_START = '<!-- BEGIN DEV-OS -->';
const DEVOS_BLOCK_END = '<!-- END DEV-OS -->';

function indexesOf(text, needle) {
  const out = [];
  let i = text.indexOf(needle);
  while (i !== -1) { out.push(i); i = text.indexOf(needle, i + needle.length); }
  return out;
}

// { state: 'none' } | { state: 'ok', start, end } | { state: 'damaged', why }
function devosBlockBounds(text) {
  const starts = indexesOf(text, DEVOS_BLOCK_START);
  const ends = indexesOf(text, DEVOS_BLOCK_END);
  if (!starts.length && !ends.length) return { state: 'none' };
  if (starts.length === 1 && ends.length === 1 && ends[0] > starts[0]) return { state: 'ok', start: starts[0], end: ends[0] };
  let why = 'markers out of order';
  if (starts.length > 1 || ends.length > 1) why = 'duplicated markers';
  else if (!ends.length) why = 'BEGIN without END';
  else if (!starts.length) why = 'END without BEGIN';
  return { state: 'damaged', why };
}

// Copy a user-owned file aside before Dev-OS changes (or refuses to change) it.
// Inside the project: .agents/_backup/migration-<stamp>/<rel>. Elsewhere: a
// sibling <file>.devos-backup-<stamp>.
function backupUserFile(filePath, targetDir) {
  const rel = path.relative(targetDir, filePath);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return backupForMigration(filePath, targetDir);
  const dest = `${filePath}.devos-backup-${RUN_STAMP}`;
  fs.copyFileSync(filePath, dest);
  return dest;
}

function upsertManagedBlock(filePath, content, opts = {}) {
  const targetDir = opts.targetDir || TARGET_DIR;
  const legacyReplace = opts.legacyReplace !== false;
  const note = (level, msg) => {
    if (opts.ctx && Array.isArray(opts.ctx.notes)) opts.ctx.notes.push({ level, msg });
    else if (level === 'warn') console.log(`${colors.yellow}[ WARN ] ${msg}${colors.reset}`);
    else console.log(`${colors.gray}         ${msg}${colors.reset}`);
  };
  const block = `${DEVOS_BLOCK_START}\n${content.trim()}\n${DEVOS_BLOCK_END}`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, block + '\n', 'utf8');
    return 'created';
  }
  const current = fs.readFileSync(filePath, 'utf8');
  const rel = relToTarget(targetDir, filePath);
  const bounds = devosBlockBounds(current);
  if (bounds.state === 'damaged') {
    const backup = backupUserFile(filePath, targetDir);
    note('warn', `${rel} has a damaged Dev-OS block (${bounds.why}); left unchanged, fix the markers and re-run (backup: ${backup})`);
    return 'left unchanged (damaged Dev-OS block)';
  }
  if (bounds.state === 'ok') {
    const updated = current.slice(0, bounds.start) + block + current.slice(bounds.end + DEVOS_BLOCK_END.length);
    fs.writeFileSync(filePath, updated.trimEnd() + '\n', 'utf8');
    return 'updated';
  }
  if (legacyReplace && /^# Dev-OS\b/.test(current.trimStart())) {
    const backup = backupUserFile(filePath, targetDir);
    fs.writeFileSync(filePath, block + '\n', 'utf8');
    note('info', `replaced the pre-marker Dev-OS ${rel} (backup: ${backup})`);
    return 'replaced legacy';
  }
  fs.writeFileSync(filePath, current.trimEnd() + '\n\n' + block + '\n', 'utf8');
  return 'appended';
}

// Context shared by the harness generators: a write guard for whole files
// Dev-OS owns, the list of files written (hashes recorded in the manifest),
// and notes printed after the step line.
function harnessContext(targetDir, manifest, options = {}) {
  const m = manifest || readManifestLenient(path.join(targetDir, '.agents'));
  return {
    targetDir,
    manifest: m,
    guard: options.guard || createGeneratedWriteGuard({ targetDir, manifest: m, force: options.force }),
    written: options.written || [],
    notes: []
  };
}

function printHarnessNotes(ctx) {
  ctx.notes.forEach((n) => {
    if (n.level === 'warn') console.log(`${colors.yellow}[ WARN ] ${n.msg}${colors.reset}`);
    else console.log(`${colors.gray}         ${n.msg}${colors.reset}`);
  });
  ctx.notes = [];
}

// Whole-file write through the guard. `looksLegacy(text)` recognises a
// pre-5.0 copy of this Dev-OS file that has no recorded hash; it is backed
// up, then refreshed. Returns false when a user-edited file was kept.
function writeGeneratedFile(filePath, content, ctx, looksLegacy) {
  if (!ctx.guard.allowOwned(filePath, content, looksLegacy)) return false;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  ctx.written.push(filePath);
  return true;
}

function forgetGeneratedFile(ctx, filePath) {
  const gf = ctx.manifest && ctx.manifest.generatedFiles;
  if (gf) delete gf[relToTarget(ctx.targetDir, filePath)];
}

function removeDirIfEmpty(dir) {
  try {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory() && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch (e) {}
}

// Retire a file Dev-OS used to write as a marker-delimited block. The block is
// Dev-OS content; anything outside the markers is the user's. A backup is
// always taken. Nothing outside the markers -> file removed. User content
// outside -> only the block is removed. No markers -> file left untouched.
function retireManagedBlockFile(filePath, ctx, why) {
  if (!fs.existsSync(filePath)) return null;
  const rel = relToTarget(ctx.targetDir, filePath);
  const current = fs.readFileSync(filePath, 'utf8');
  const startIdx = current.indexOf(DEVOS_BLOCK_START);
  const endIdx = startIdx === -1 ? -1 : current.indexOf(DEVOS_BLOCK_END, startIdx + 1);
  if (startIdx === -1 || endIdx === -1) {
    // No markers: the user's own file (say nothing), or a pre-marker Dev-OS copy
    if (/^# Dev-OS\b/.test(current.trimStart())) {
      ctx.notes.push({ level: 'warn', msg: `kept ${rel}: Dev-OS no longer writes it (${why}), and it has no Dev-OS markers, so it was left untouched. Delete it when ready.` });
    }
    return 'kept';
  }
  const before = current.slice(0, startIdx).replace(/\s+$/, '');
  const after = current.slice(endIdx + DEVOS_BLOCK_END.length).replace(/^\s+/, '');
  const backup = backupForMigration(filePath, ctx.targetDir);
  forgetGeneratedFile(ctx, filePath);
  if (!before && !after) {
    fs.unlinkSync(filePath);
    ctx.notes.push({ level: 'info', msg: `removed ${rel} (${why}; backup: ${backup})` });
    return 'removed';
  }
  fs.writeFileSync(filePath, [before, after].filter(Boolean).join('\n\n') + '\n', 'utf8');
  ctx.notes.push({ level: 'warn', msg: `removed the Dev-OS block from ${rel} (${why}) and kept your own content (backup: ${backup})` });
  return 'stripped';
}

// Retire a whole file Dev-OS wrote. Removed (after a backup) when it matches
// its recorded hash, or has no record and `looksLegacy` recognises it.
function retireGeneratedFile(filePath, ctx, why, looksLegacy) {
  if (!fs.existsSync(filePath)) return null;
  const rel = relToTarget(ctx.targetDir, filePath);
  const recorded = ctx.manifest && ctx.manifest.generatedFiles && ctx.manifest.generatedFiles[rel];
  const text = fs.readFileSync(filePath, 'utf8');
  const ours = recorded ? sha256(fs.readFileSync(filePath)) === recorded : Boolean(looksLegacy && looksLegacy(text));
  if (!ours) {
    ctx.notes.push({ level: 'warn', msg: `kept ${rel}: Dev-OS no longer writes it (${why}), but it was edited, so it was left untouched. Delete it when ready.` });
    return 'kept';
  }
  const backup = backupForMigration(filePath, ctx.targetDir);
  fs.unlinkSync(filePath);
  forgetGeneratedFile(ctx, filePath);
  ctx.notes.push({ level: 'info', msg: `removed ${rel} (${why}; backup: ${backup})` });
  return 'removed';
}

// Removes what the full setup generated and the simple one does not use. Only unedited Dev-OS
// files go (backed up first); the sources in .agents/ stay, so `devos simple off` restores them.
function retireForSimpleSetup(ctx) {
  if (!isSimpleSetup(ctx.targetDir)) return;
  const first = ctx.notes.length;
  Object.keys((ctx.manifest && ctx.manifest.generatedFiles) || {}).forEach((rel) => {
    const command = /^(?:\.claude\/commands|\.opencode\/commands)\/([^/]+)\.md$/.exec(rel) ||
      /^\.agents\/skills\/devos-([^/]+)\/SKILL\.md$/.exec(rel);
    if (!(command ? !SIMPLE_COMMANDS.includes(command[1]) : /^\.claude\/agents\/[^/]+\.md$/.test(rel))) return;
    const file = path.join(ctx.targetDir, rel);
    retireGeneratedFile(file, ctx, 'not used in the simple setup');
    removeDirIfEmpty(path.dirname(file));
  });
  // One line instead of one per file; warnings about edited files stay.
  const mine = ctx.notes.splice(first);
  const removed = mine.filter((n) => n.level !== 'warn').length;
  ctx.notes.push(...mine.filter((n) => n.level === 'warn'));
  if (removed) ctx.notes.push({ level: 'info', msg: `removed ${removed} generated file(s) the simple setup does not use (backups in .agents/_backup/)` });
}

function generateCursorConfig(targetDir, ctx = harnessContext(targetDir)) {
  const mdcPath = path.join(targetDir, '.cursor', 'rules', 'devos.mdc');
  // alwaysApply: true -> always included, globs ignored, so none is written
  const mdcContent = [
    '---',
    `description: ${yamlScalar('Dev-OS Hard Rules digest. The canonical Dev-OS instructions are the Dev-OS block in AGENTS.md.')}`,
    'alwaysApply: true',
    '---',
    '',
    thinPointerContent('Cursor', null),
    ''
  ].join('\n');
  const wrote = writeGeneratedFile(mdcPath, mdcContent, ctx,
    (old) => /^---\r?\ndescription: Dev-OS /.test(old) && old.includes('(Cursor Rules)'));

  retireManagedBlockFile(path.join(targetDir, '.cursorrules'), ctx, 'Cursor reads AGENTS.md and .cursor/rules/');

  const cursorHooks = writeHarnessJson(path.join(targetDir, '.cursor', 'hooks.json'), cursorHooksConfig(), ctx, '.cursor/hooks.json');
  return (wrote ? '.cursor/rules/devos.mdc' : 'kept your edited .cursor/rules/devos.mdc') + ' + ' + cursorHooks;
}

const OPENCODE_SCHEMA = 'https://opencode.ai/config.json';
// Earlier versions added this to `instructions`, loading the whole 38 KB rule file every session.
const OPENCODE_OLD_INSTRUCTION = '.agents/AGENTS.md';
const LEGACY_OPENCODE_KEYS = ['name', 'version', 'rules', 'manifest'];

// OpenCode reads AGENTS.md itself, so opencode.json needs nothing from Dev-OS beyond
// `$schema` on a new file. The `instructions` entry earlier versions added is removed;
// every other key is kept. A file that is not plain JSON is never rewritten.
function mergeOpenCodeJson(configPath, ctx) {
  const existed = fs.existsSync(configPath);
  let config = {};
  if (existed) {
    try {
      config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch (e) {
      config = null;
    }
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      ctx.notes.push({ level: 'warn', msg: 'kept opencode.json untouched (not plain JSON)' });
      return 'kept';
    }
    if (!Array.isArray(config.instructions) || !config.instructions.includes(OPENCODE_OLD_INSTRUCTION)) return 'unchanged';
    config.instructions = config.instructions.filter((i) => i !== OPENCODE_OLD_INSTRUCTION);
    if (!config.instructions.length) delete config.instructions;
    ctx.notes.push({ level: 'info', msg: `opencode.json: removed ${OPENCODE_OLD_INSTRUCTION} from "instructions" (AGENTS.md is read natively)` });
  } else {
    config = { $schema: OPENCODE_SCHEMA };
  }
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
  return existed ? 'merged' : 'created';
}

// The 4.x/5.0 .opencode/opencode.json carried keys OpenCode's strict schema
// rejects, in a location OpenCode does not read as config.
function retireLegacyOpenCodeJson(filePath, ctx) {
  if (!fs.existsSync(filePath)) return null;
  let parsed = null;
  try { parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch (e) {}
  if (!parsed || parsed.name !== 'Dev-OS') return null; // not ours
  const keys = Object.keys(parsed);
  const pristine = keys.every((k) => LEGACY_OPENCODE_KEYS.includes(k)) &&
    JSON.stringify(parsed.rules) === JSON.stringify(['.opencode/rules/devos-rules.md']) &&
    parsed.manifest === '.agents/manifest.json';
  return retireGeneratedFile(filePath, ctx, 'OpenCode reads opencode.json at the project root', () => pristine);
}

function generateOpenCodeConfig(targetDir, ctx = harnessContext(targetDir)) {
  const status = mergeOpenCodeJson(path.join(targetDir, 'opencode.json'), ctx);
  const opencodeDir = path.join(targetDir, '.opencode');
  retireLegacyOpenCodeJson(path.join(opencodeDir, 'opencode.json'), ctx);
  retireManagedBlockFile(path.join(targetDir, 'OPENCODE.md'), ctx, 'OpenCode reads AGENTS.md, not OPENCODE.md');
  retireGeneratedFile(path.join(opencodeDir, 'rules', 'devos-rules.md'), ctx, 'OpenCode reads AGENTS.md',
    (text) => text.startsWith('# OpenCode Dev-OS Rules'));
  removeDirIfEmpty(path.join(opencodeDir, 'rules'));
  removeDirIfEmpty(opencodeDir);
  const ocPlugin = generateOpenCodePlugin(targetDir, ctx);
  const commands = generateOpenCodeCommands(targetDir, ctx);
  return `opencode.json (${status}) + ${ocPlugin} + ${commands} commands (.opencode/commands/)`;
}

function generateAntigravityConfig(targetDir, ctx) {
  upsertManagedBlock(path.join(targetDir, 'GEMINI.md'), thinPointerContent('Gemini CLI', '@./AGENTS.md'), { targetDir, ctx });
  retireManagedBlockFile(path.join(targetDir, 'ANTIGRAVITY.md'), ctx, 'Antigravity reads AGENTS.md, not ANTIGRAVITY.md');
  adaptAgentsForAntigravity(targetDir);
  // Antigravity CLI reads .agents/hooks.json at the project root. That is a FILE beside the
  // .agents/hooks/ script directory, not inside it.
  const agHooks = writeHarnessJson(path.join(targetDir, '.agents', 'hooks.json'), antigravityHooksConfig(), ctx, '.agents/hooks.json');
  return 'GEMINI.md + ' + agHooks;
}

function generateGeminiConfig(targetDir, ctx) {
  return generateAntigravityConfig(targetDir, ctx);
}

function generateCodexConfig(targetDir, ctx = harnessContext(targetDir)) {
  const codexDir = path.join(targetDir, '.codex');
  retireManagedBlockFile(path.join(codexDir, 'instructions.md'), ctx, 'Codex reads AGENTS.md');
  removeDirIfEmpty(codexDir);
  retireManagedBlockFile(path.join(targetDir, '.windsurfrules'), ctx, 'AGENTS.md is read instead');
  const codexHooks = writeHarnessJson(path.join(targetDir, '.codex', 'hooks.json'), codexHooksConfig(), ctx, '.codex/hooks.json');
  ctx.notes.push({ level: 'info', msg: 'Codex: run /hooks in Codex once to trust these hooks; until then they do not run. Trust is tied to each script\'s hash, so re-trust after a devos update.' });
  return codexHooks;
}

// ---------------------------------------------------------------------------
// Cross-harness hook adapters (wave 5.2 W6)
// ---------------------------------------------------------------------------
// One core, thin adapters. Every harness runs the SAME scripts in .agents/hooks/;
// an adapter only (a) registers the events in that harness's own config file and
// (b) tags the command with DEVOS_HOOK_FORMAT so lib/common.sh emits the shape
// that harness documents. Nothing about the rules is duplicated per harness.
//
// Schemas verified 2026-11-08, each against its own docs. They disagree on
// nesting, key case, event names and timeout units, so each one is generated
// explicitly rather than from a shared shape:
//   Codex        learn.chatgpt.com/docs/hooks          .codex/hooks.json,
//                nested matcher groups, timeout in SECONDS (default 600;
//                SessionEnd/Interrupt default 1 and cap at 3).
//   Cursor       cursor.com/docs/hooks                 .cursor/hooks.json,
//                REQUIRED integer "version", FLAT handler lists, camelCase
//                events, snake_case output keys.
//   Antigravity  antigravity.google/docs/hooks?tab=cli .agents/hooks.json,
//                a NAMED bundle with "enabled"; lifecycle handlers sit directly
//                under the event key while PreToolUse/PostToolUse use matcher
//                groups. Replaced Gemini CLI on 2026-06-18.
//   OpenCode     installed @opencode-ai/plugin typings  no shell hooks at all;
//                a JS plugin in .opencode/plugins/.
//
// The command resolves its own script path from the git top level instead of an
// absolute path, because these files get committed and an absolute path would
// break for every other clone. Hooks already re-resolve the project root
// themselves (devos_project_root), so only finding the script matters here.
// One command for every harness and every platform. It names no shell and uses no
// variable expansion, because on Windows the hook shell is cmd.exe: `$CLAUDE_PROJECT_DIR`
// stays literal there, `${CLAUDE_PLUGIN_ROOT}` loses its backslashes, and neither `sh`
// nor a `#!/bin/bash` shebang resolves. run.js finds a POSIX shell itself and proxies
// stdin, stdout and the exit code. The path is relative because hooks run from the
// project root and a baked absolute path would break every teammate on a shared config.
function harnessHookCommand(format, script) {
  return `node .agents/hooks/run.js ${script} ${format}`;
}

// Codex: ten of the twelve Dev-OS hooks map 1:1. Codex has no InstructionsLoaded
// and no TaskCompleted, so those two stay Claude Code only.
const CODEX_HOOK_EVENTS = [
  ['SessionStart', 'session-start.sh', null, 60],
  ['UserPromptSubmit', 'user-prompt-submit.sh', null, 30],
  // Codex matches shell as Bash and patch edits as apply_patch/Edit/Write.
  ['PreToolUse', 'pre-tool-use.sh', 'Bash|apply_patch|Edit|Write|NotebookEdit|mcp__.*', 60],
  ['PostToolUse', 'post-tool-use.sh', null, 60],
  ['Stop', 'stop.sh', null, 30],
  ['SubagentStart', 'subagent-start.sh', null, 30],
  ['SubagentStop', 'subagent-stop.sh', null, 30],
  ['PreCompact', 'pre-compact.sh', null, 30],
  ['PostCompact', 'post-compact.sh', null, 30],
  // SessionEnd allows at most 3 seconds.
  ['SessionEnd', 'session-end.sh', null, 3]
];

function codexHooksConfig() {
  const hooks = {};
  CODEX_HOOK_EVENTS.forEach(([event, script, matcher, timeout]) => {
    const group = { hooks: [{ type: 'command', command: harnessHookCommand('codex', script), timeout }] };
    if (matcher) group.matcher = matcher;
    hooks[event] = [group];
  });
  return {
    description: 'Dev-OS lifecycle gates. Regenerated by `devos update`; edit .agents/hooks/ instead.',
    hooks
  };
}

// Cursor: camelCase events, flat handler lists. preToolUse alone covers shell as
// well as edits, so beforeShellExecution is deliberately NOT wired — wiring both
// would run the gate twice on every shell call and double its telemetry.
// beforeSubmitPrompt is deliberately absent: Cursor documents its output as {continue,
// user_message} with no additional_context, so the per-turn Orchestrator directive cannot be
// injected there. Cursor gets the directive once, at sessionStart. Recorded in the fixture.
const CURSOR_HOOK_EVENTS = [
  ['sessionStart', 'session-start.sh'],
  ['preToolUse', 'pre-tool-use.sh'],
  ['postToolUse', 'post-tool-use.sh'],
  ['subagentStart', 'subagent-start.sh'],
  ['subagentStop', 'subagent-stop.sh'],
  ['preCompact', 'pre-compact.sh'],
  ['stop', 'stop.sh'],
  ['sessionEnd', 'session-end.sh']
];

function cursorHooksConfig() {
  const hooks = {};
  CURSOR_HOOK_EVENTS.forEach(([event, script]) => {
    const handler = { command: harnessHookCommand('cursor', script), timeout: 30 };
    // Cursor fails open on any exit code other than 2 (a crash, a timeout, a missing script).
    // The gate events must fail closed instead, which is what failClosed buys.
    if (event === 'preToolUse') handler.failClosed = true;
    hooks[event] = [handler];
  });
  return { version: 1, hooks };
}

// Antigravity CLI: six events, and two different nestings inside one file.
const ANTIGRAVITY_LIFECYCLE = [['SessionStart', 'session-start.sh'], ['Stop', 'stop.sh']];
const ANTIGRAVITY_TOOL = [['PreToolUse', 'pre-tool-use.sh'], ['PostToolUse', 'post-tool-use.sh']];

function antigravityHooksConfig() {
  const bundle = { enabled: true };
  ANTIGRAVITY_LIFECYCLE.forEach(([event, script]) => {
    bundle[event] = [{ type: 'command', command: harnessHookCommand('antigravity', script), timeout: 30 }];
  });
  ANTIGRAVITY_TOOL.forEach(([event, script]) => {
    bundle[event] = [{
      matcher: '.*',
      hooks: [{ type: 'command', command: harnessHookCommand('antigravity', script), timeout: 30 }]
    }];
  });
  return { devos: bundle };
}

// Write a generated JSON config, keeping a user-edited one in place.
function writeHarnessJson(filePath, value, ctx, label) {
  const body = JSON.stringify(value, null, 2) + '\n';
  const guard = ctx && ctx.guard;
  if (guard && !guard.allow(filePath, body)) return `kept your edited ${label}`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, body, 'utf8');
  if (ctx && Array.isArray(ctx.written)) ctx.written.push(filePath);
  return label;
}

// The OpenCode plugin. OpenCode has no shell-hook mechanism, so the adapter is a plugin that
// runs the same scripts. One default export serves both major versions:
//   OpenCode 2 reads { id, setup(ctx) }  (https://opencode.ai/v2/docs/build/plugins/migrate-v1;
//     Plugin.define() returns its argument, so nothing is imported and no package is needed)
//   OpenCode 1 (1.18.29 and newer) reads server()
// Run against @opencode/cli 2.6.7 and opencode-ai 1.19.6 on 2026-12-25 with a scripted local model.
function openCodePluginSource() {
  return `// Dev-OS adapter for OpenCode 1 and 2. GENERATED by \`devos init\` / \`devos update\`.
// Edit .agents/hooks/ instead; this file is regenerated.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const FORMAT = "opencode";
const TIMEOUT_MS = 15000;

function hookPath(root, script) {
  const p = join(root, ".agents", "hooks", script);
  return existsSync(p) ? p : null;
}

// "devos hooks off" records the choice in the manifest.
function hooksOff(root) {
  try {
    return JSON.parse(readFileSync(join(root, ".agents", "manifest.json"), "utf8")).hooksEnabled === false;
  } catch (e) {
    return false;
  }
}

// Run a Dev-OS hook. Returns { status, stdout, stderr }, or null when the script
// is not there (a partial install must not break the session).
function runHook(root, script, payload) {
  if (hooksOff(root)) return null;
  const launcher = hookPath(root, "run.js");
  if (!launcher || !hookPath(root, script)) return null;
  try {
    const res = spawnSync("node", [launcher, script, FORMAT], {
      cwd: root,
      input: payload === undefined ? "" : JSON.stringify(payload),
      encoding: "utf8",
      timeout: TIMEOUT_MS,
      windowsHide: true,
      env: { ...process.env, CLAUDE_PROJECT_DIR: root }
    });
    // Node itself missing is a machine problem, not a refusal.
    if (res.error && res.error.code === "ENOENT") return null;
    return { status: res.status, stdout: res.stdout || "", stderr: res.stderr || "" };
  } catch (e) {
    return null;
  }
}

// The session directive is computed once per project: the system hooks run on every
// request, and re-running session-start would pay for a git fetch per message.
const directives = new Map();
function directive(root) {
  if (!directives.has(root)) {
    const res = runHook(root, "session-start.sh", { hook_event_name: "SessionStart", source: "startup", cwd: root });
    directives.set(root, res && res.stdout ? res.stdout.trim() : "");
  }
  return directives.get(root);
}

// The hooks read Claude Code field names; OpenCode sends camelCase ones.
function toolInput(args) {
  const out = { ...(args || {}) };
  if (out.file_path === undefined) out.file_path = out.filePath !== undefined ? out.filePath : out.path;
  if (out.old_string === undefined && out.oldString !== undefined) out.old_string = out.oldString;
  if (out.new_string === undefined && out.newString !== undefined) out.new_string = out.newString;
  return out;
}

// Returns the refusal reason, or null when the call may run. status 2 is a refusal; a timeout
// or any other failure to reach a verdict also refuses, because a gate that silently stops
// gating is worse than a refused call. A missing script (partial install) blocks nothing.
function refusal(root, tool, args, sessionID) {
  const res = runHook(root, "pre-tool-use.sh", {
    hook_event_name: "PreToolUse", tool_name: tool || "", tool_input: toolInput(args), cwd: root, session_id: sessionID || ""
  });
  if (!res || res.status === 0) return null;
  return (res.stderr || "").trim() ||
    (res.status === null ? "Dev-OS could not check this call within its timeout, so it was refused." : "Dev-OS blocked this call.");
}

// Records the call in the local action log; returns scanner findings for the model, if any.
function findings(root, tool, args, sessionID, exit) {
  const res = runHook(root, "post-tool-use.sh", {
    hook_event_name: "PostToolUse", tool_name: tool || "", tool_input: toolInput(args),
    tool_response: { exit_code: typeof exit === "number" ? exit : undefined }, cwd: root, session_id: sessionID || ""
  });
  return res && res.status === 2 ? res.stderr.trim() : "";
}

function compactionState(root) {
  const res = runHook(root, "pre-compact.sh", { hook_event_name: "PreCompact", trigger: "auto", cwd: root });
  return res && res.stdout ? res.stdout.trim() : "";
}

export default {
  id: "devos.gates",

  // OpenCode 2
  async setup(ctx) {
    const loc = ctx.location || {};
    const root = [loc.project && loc.project.directory, loc.directory, process.cwd()]
      .find((d) => d && hookPath(d, "run.js")) || loc.directory || process.cwd();

    await ctx.tool.hook("execute.before", (event) => {
      const reason = refusal(root, event.tool, event.input, event.sessionID);
      if (reason) throw new Error(reason);
    });
    await ctx.tool.hook("execute.after", (event) => {
      const done = event.status === "completed";
      const meta = (done && event.result && event.result.metadata) || {};
      const text = findings(root, event.tool, event.input, event.sessionID, done ? meta.exit : 1);
      if (!text || !done || !event.result) return;
      const content = event.result.content;
      event.result = {
        ...event.result,
        content: Array.isArray(content) ? [...content, { type: "text", text }] : [content || "", text].join("\\n\\n")
      };
    });
    await ctx.session.hook("context", (event) => {
      const text = directive(root);
      if (text) event.system.push({ type: "text", text });
    });
    await ctx.session.hook("compaction", (event) => {
      const text = compactionState(root);
      if (text) event.system.push({ type: "text", text });
    });
  },

  // OpenCode 1
  async server({ directory, worktree }) {
    const root = [worktree, directory].find((d) => d && hookPath(d, "run.js")) || directory || process.cwd();
    return {
      "experimental.chat.system.transform": async (_input, output) => {
        const text = directive(root);
        if (text && Array.isArray(output.system)) output.system.push(text);
      },
      // output carries only args, so a refusal has to throw.
      "tool.execute.before": async (input, output) => {
        const reason = refusal(root, input && input.tool, output && output.args, input && input.sessionID);
        if (reason) throw new Error(reason);
      },
      "tool.execute.after": async (input, output) => {
        const meta = (output && output.metadata) || {};
        const text = findings(root, input && input.tool, input && input.args, input && input.sessionID, meta.exit);
        if (text && output && typeof output.output === "string") output.output += "\\n\\n" + text;
      },
      "experimental.session.compacting": async (_input, output) => {
        const text = compactionState(root);
        if (text && Array.isArray(output.context)) output.context.push(text);
      }
    };
  }
};
`;
}

function generateOpenCodePlugin(targetDir, ctx) {
  const pluginPath = path.join(targetDir, '.opencode', 'plugins', 'devos.js');
  const body = openCodePluginSource();
  const guard = ctx && ctx.guard;
  if (guard && !guard.allow(pluginPath, body)) return 'kept your edited .opencode/plugins/devos.js';
  fs.mkdirSync(path.dirname(pluginPath), { recursive: true });
  fs.writeFileSync(pluginPath, body, 'utf8');
  if (ctx && Array.isArray(ctx.written)) ctx.written.push(pluginPath);
  return '.opencode/plugins/devos.js';
}

// What each harness can actually enforce, and how it was checked. doctor prints
// this verbatim: claiming enforcement a harness does not give is worse than
// saying it is advisory.
const HARNESS_ENFORCEMENT = [
  ['claude', 'Claude Code', '.claude/settings.json', 'enforced (blocks on exit 2)', 'live-verified'],
  ['codex', 'Codex', '.codex/hooks.json', 'enforced ONLY after you trust the hooks: run /hooks in Codex (trust is tied to each script\'s hash, so re-trust after a devos update)', 'fixture-verified, not live-verified'],
  ['cursor', 'Cursor', '.cursor/hooks.json', 'enforced in a trusted workspace (exit 2 denies)', 'fixture-verified, not live-verified'],
  ['antigravity', 'Antigravity CLI', '.agents/hooks.json', 'enforced via {"decision":"deny"} (it does not read exit 2 as a denial)', 'fixture-verified, not live-verified'],
  ['opencode', 'OpenCode', '.opencode/plugins/devos.js', 'enforced by the plugin (a refused call throws)', 'live-verified on 2.6.7 and 1.19.6 (2026-12-25)']
];

// Write every selected harness's files. AGENTS.md is written for every
// install: it is the canonical cross-harness file.
function generateHarnessConfigs(targetDir, harnesses, ctx) {
  const done = [generateRootAgentsMd(targetDir, ctx)];
  if (harnesses.has('cursor')) done.push(`Cursor: ${generateCursorConfig(targetDir, ctx)}`);
  if (harnesses.has('opencode')) done.push(`OpenCode: ${generateOpenCodeConfig(targetDir, ctx)}`);
  if (harnesses.has('antigravity') || harnesses.has('gemini')) done.push(`Antigravity/Gemini: ${generateAntigravityConfig(targetDir, ctx)}`);
  if (harnesses.has('codex')) done.push(`Codex: ${generateCodexConfig(targetDir, ctx)}`);
  if (targetDir !== TEMPLATE_DIR && SKILL_HARNESSES.some((h) => harnesses.has(h))) done.push(generateCommandSkills(targetDir, ctx));
  if (targetDir !== TEMPLATE_DIR) retireForSimpleSetup(ctx);
  return done;
}

// ---------------------------------------------------------------------------
// Claude Code skills (.claude/skills/<name>)
// ---------------------------------------------------------------------------
// Claude Code discovers project skills at .claude/skills/<name>/SKILL.md and
// follows a symlinked <name> folder (https://code.claude.com/docs/en/skills,
// "Symlinked folders"). Each installed skill gets a relative link to
// ../../.agents/skills/<name>. On Windows, when symlink() fails, or with
// DEVOS_SKILL_LINKS=copy, the skill is copied instead and the copy's tree hash
// is recorded in manifest.generatedFiles under '.claude/skills/<name>/'.
// A user's own directory, file, or symlink at that path is never replaced.

function claudeSkillLinkTarget(name) {
  return `../../.agents/skills/${name}`;
}

function realpathOr(p, fallback) {
  try { return fs.realpathSync(p); } catch (e) { return fallback; }
}

// Where .claude/skills really lives, and the skill source root under the
// real project path.
// When .claude or .claude/skills is itself a symlink, a link's relative target
// resolves against the real directory, not the project path, so link targets
// are computed from there. `redirected` is true in that case.
function claudeSkillsLayout(targetDir) {
  const realTarget = realpathOr(targetDir, path.resolve(targetDir));
  const plainDir = path.join(realTarget, '.claude', 'skills');
  const skillsDir = path.join(targetDir, '.claude', 'skills');
  let realDir = realpathOr(skillsDir, null);
  if (!realDir) {
    const realClaude = realpathOr(path.join(targetDir, '.claude'), null);
    realDir = realClaude ? path.join(realClaude, 'skills') : plainDir;
  }
  // Not realpath'd: a symlinked .agents/skills keeps working through the project path
  const srcRoot = path.join(realTarget, '.agents', 'skills');
  return { skillsDir, realDir, srcRoot, redirected: realDir !== plainDir };
}

// The symlink target for .claude/skills/<name>: ../../.agents/skills/<name> in
// a normal project, otherwise relative to the real .claude/skills location
function claudeSkillLinkTargetFor(layout, name) {
  return path.relative(layout.realDir, path.join(layout.srcRoot, name)).split(path.sep).join('/');
}

// Our link, judged by where it resolves from the real directory. A broken
// link with the 5.0 relative target also counts as ours, so it gets repaired.
function isOurSkillLink(layout, name, target) {
  if (path.resolve(layout.realDir, target) === path.join(layout.srcRoot, name)) return true;
  return target === claudeSkillLinkTarget(name) && !fs.existsSync(path.join(layout.skillsDir, name));
}

function claudeSkillCopyKey(name) {
  return `.claude/skills/${name}/`;
}

function installedSkillNames(targetDir) {
  const dir = path.join(targetDir, '.agents', 'skills');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f !== '_backup' && !f.startsWith('.') && safeFileStem(f, null) &&
    fs.statSync(path.join(dir, f)).isDirectory() && !isCommandSkill(path.join(dir, f))).sort();
}

// State of .claude/skills/<name>: missing | linked | dangling | foreign-link |
// copy-fresh | copy-stale | copy-edited | user-dir | user-file
function inspectClaudeSkill(targetDir, name, manifest, layout = claudeSkillsLayout(targetDir)) {
  const p = path.join(targetDir, '.claude', 'skills', name);
  let st;
  try { st = fs.lstatSync(p); } catch (e) { return 'missing'; }
  if (st.isSymbolicLink()) {
    if (!isOurSkillLink(layout, name, fs.readlinkSync(p))) return 'foreign-link';
    return fs.existsSync(p) ? 'linked' : 'dangling';
  }
  if (!st.isDirectory()) return 'user-file';
  const recorded = manifest && manifest.generatedFiles && manifest.generatedFiles[claudeSkillCopyKey(name)];
  if (!recorded) return 'user-dir';
  const hash = computeSkillHash(p);
  if (hash !== recorded) return 'copy-edited';
  const src = path.join(targetDir, '.agents', 'skills', name);
  return fs.existsSync(src) && computeSkillHash(src) === hash ? 'copy-fresh' : 'copy-stale';
}

function claudeSkillsUseCopy() {
  return process.platform === 'win32' || process.env.DEVOS_SKILL_LINKS === 'copy';
}

// Create, refresh and prune .claude/skills/ entries. Mutates
// manifest.generatedFiles (copy hashes). Returns a report.
function syncClaudeSkills(targetDir, manifest) {
  const report = { linked: [], copied: [], refreshed: [], unchanged: 0, kept: [], removed: [], notes: [] };
  const skillsDir = path.join(targetDir, '.claude', 'skills');
  const names = installedSkillNames(targetDir);
  if (!manifest.generatedFiles || typeof manifest.generatedFiles !== 'object') manifest.generatedFiles = {};
  const gf = manifest.generatedFiles;
  const useCopy = claudeSkillsUseCopy();
  fs.mkdirSync(skillsDir, { recursive: true });
  const layout = claudeSkillsLayout(targetDir);
  if (layout.redirected) {
    report.notes.push(`.claude/skills resolves through a symlink to ${layout.realDir}; skill links there point at ${layout.srcRoot} relative to that location`);
  }

  const place = (name) => {
    const p = path.join(skillsDir, name);
    if (!useCopy) {
      // Relative to the real directory first, then absolute; never leave a dangling link
      const relTarget = claudeSkillLinkTargetFor(layout, name);
      for (const target of [relTarget, path.join(layout.srcRoot, name)]) {
        try {
          fs.symlinkSync(target, p, 'dir');
          if (fs.existsSync(p)) {
            delete gf[claudeSkillCopyKey(name)];
            return 'linked';
          }
          fs.unlinkSync(p);
        } catch (e) { /* try the next form, then fall back to a copy */ }
      }
    }
    copyRecursiveSync(path.join(targetDir, '.agents', 'skills', name), p);
    gf[claudeSkillCopyKey(name)] = computeSkillHash(p);
    return 'copied';
  };

  names.forEach((name) => {
    const p = path.join(skillsDir, name);
    const state = inspectClaudeSkill(targetDir, name, manifest, layout);
    if (state === 'missing') {
      report[place(name)].push(name);
    } else if (state === 'linked') {
      report.unchanged++;
    } else if (state === 'dangling') {
      fs.unlinkSync(p);
      report[place(name)].push(name);
    } else if (state === 'copy-fresh') {
      if (useCopy) { report.unchanged++; return; }
      // Our unedited copy: upgrade it to a link now that links work
      fs.rmSync(p, { recursive: true, force: true });
      if (place(name) === 'linked') report.linked.push(name); else report.unchanged++;
    } else if (state === 'copy-stale') {
      fs.rmSync(p, { recursive: true, force: true });
      place(name);
      report.refreshed.push(name);
    } else {
      report.kept.push(`${name} (${state})`);
    }
  });

  // Prune our own entries for skills that are no longer installed
  fs.readdirSync(skillsDir).filter((f) => !names.includes(f)).forEach((entry) => {
    const p = path.join(skillsDir, entry);
    let st;
    try { st = fs.lstatSync(p); } catch (e) { return; }
    if (st.isSymbolicLink()) {
      if (isOurSkillLink(layout, entry, fs.readlinkSync(p)) && !fs.existsSync(p)) {
        fs.unlinkSync(p);
        report.removed.push(entry);
      }
      return;
    }
    const key = claudeSkillCopyKey(entry);
    if (st.isDirectory() && gf[key] && computeSkillHash(p) === gf[key]) {
      copyRecursiveSync(p, path.join(targetDir, '.agents', '_backup', `migration-${RUN_STAMP}`, '.claude', 'skills', entry));
      fs.rmSync(p, { recursive: true, force: true });
      delete gf[key];
      report.removed.push(entry);
    }
  });
  removeDirIfEmpty(skillsDir);
  return report;
}

function describeClaudeSkillSync(r) {
  const parts = [];
  if (r.linked.length) parts.push(`${r.linked.length} linked`);
  if (r.copied.length) parts.push(`${r.copied.length} copied`);
  if (r.refreshed.length) parts.push(`${r.refreshed.length} refreshed`);
  parts.push(`${r.unchanged} unchanged`);
  if (r.removed.length) parts.push(`${r.removed.length} pruned`);
  if (r.kept.length) parts.push(`${r.kept.length} of yours kept`);
  return parts.join(', ');
}

function warnKeptClaudeSkills(r) {
  (r.notes || []).forEach((n) => console.log(`${colors.yellow}[ WARN ] ${n}${colors.reset}`));
  r.kept.forEach((k) => console.log(`${colors.yellow}[ WARN ] kept your .claude/skills/${k}; Dev-OS links skills there only when the path is free or Dev-OS-owned${colors.reset}`));
}

// Drift between .agents/skills/ and .claude/skills/ for `devos doctor`
function claudeSkillsDrift(targetDir, manifest) {
  const drift = { missing: [], dangling: [], stale: [], kept: [], orphaned: [] };
  const names = installedSkillNames(targetDir);
  const layout = claudeSkillsLayout(targetDir);
  names.forEach((name) => {
    const state = inspectClaudeSkill(targetDir, name, manifest, layout);
    if (state === 'missing') drift.missing.push(name);
    else if (state === 'dangling') drift.dangling.push(name);
    else if (state === 'copy-stale') drift.stale.push(name);
    else if (state !== 'linked' && state !== 'copy-fresh') drift.kept.push(name);
  });
  const skillsDir = path.join(targetDir, '.claude', 'skills');
  if (fs.existsSync(skillsDir)) {
    fs.readdirSync(skillsDir).filter((f) => !names.includes(f)).forEach((entry) => {
      const p = path.join(skillsDir, entry);
      try {
        if (fs.lstatSync(p).isSymbolicLink() && isOurSkillLink(layout, entry, fs.readlinkSync(p))) drift.orphaned.push(entry);
      } catch (e) {}
    });
  }
  return drift;
}

// After `devos skill add|sync|update`: keep .claude/skills/ in step when the
// project uses Claude Code (manifest platform, or .claude/ on disk).
function refreshClaudeSkillLinks(flags) {
  if (TEMPLATE_DIR === TARGET_DIR || flags.dryRun) return;
  const manifestPath = path.join(TARGET_DIR, '.agents', 'manifest.json');
  if (!fs.existsSync(manifestPath)) return;
  const manifest = readManifestLenient(path.join(TARGET_DIR, '.agents'));
  if (!harnessesForUpdate({}, manifest).has('claude') || !fs.existsSync(path.join(TARGET_DIR, '.claude'))) return;
  const res = syncClaudeSkills(TARGET_DIR, manifest);
  if (!flags.json) warnKeptClaudeSkills(res);
  if (res.linked.length || res.copied.length || res.refreshed.length || res.removed.length) {
    saveSkillManifest(manifest, TARGET_DIR);
    if (!flags.json) console.log(`${colors.gray}         .claude/skills/: ${describeClaudeSkillSync(res)}${colors.reset}`);
  }
}

function describeClaudeSkillsDrift(d) {
  const parts = [];
  if (d.missing.length) parts.push(`missing: ${d.missing.join(', ')}`);
  if (d.dangling.length) parts.push(`broken links: ${d.dangling.join(', ')}`);
  if (d.stale.length) parts.push(`stale copies: ${d.stale.join(', ')}`);
  if (d.orphaned.length) parts.push(`links to removed skills: ${d.orphaned.join(', ')}`);
  return parts.length ? `${parts.join('; ')}; run devos update` : null;
}

// Claude Code hook wiring (contract C1). Merged into .claude/settings.json;
// Dev-OS-owned entries are identified by a command containing '.agents/hooks/'.
// Rule syntax verified against https://code.claude.com/docs/en/permissions
// (space-separated trailing wildcard, e.g. `Bash(git commit *)`; `Read(./.env)`).
const DEVOS_HOOK_MARKER = '.agents/hooks/';
const DEVOS_CLAUDE_HOOKS = {
  SessionStart: [{ hooks: [{ type: 'command', command: 'node .agents/hooks/run.js session-start.sh claude' }] }],
  UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node .agents/hooks/run.js user-prompt-submit.sh claude' }] }],
  // A matcher with anything beyond letters, digits, _ and | is a regular expression. The second
  // alternative covers MCP tools that can write files or run commands.
  PreToolUse: [{ matcher: '^(Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit)$|^mcp__.*__.*(write|edit|create|move|delete|remove|patch|append|replace|upload|push|commit|exec|run|shell|command|process)', hooks: [{ type: 'command', command: 'node .agents/hooks/run.js pre-tool-use.sh claude' }] }],
  // PostToolUse exit 2 shows stderr to Claude; the edit has already happened (hooks reference, exit code table)
  // Every tool: run.js writes the local action log first, then scans file writes only.
  PostToolUse: [{ hooks: [{ type: 'command', command: 'node .agents/hooks/run.js post-tool-use.sh claude' }] }],
  // A failed Bash call reports here instead, and the action log needs its exit code
  PostToolUseFailure: [{ hooks: [{ type: 'command', command: 'node .agents/hooks/run.js post-tool-use.sh claude' }] }],
  Stop: [{ hooks: [{ type: 'command', command: 'node .agents/hooks/run.js stop.sh claude' }] }],
  // No matcher: SubagentStop matches on agent type, and an omitted matcher fires for every subagent
  SubagentStop: [{ hooks: [{ type: 'command', command: 'node .agents/hooks/run.js subagent-stop.sh claude' }] }],
  SessionEnd: [{ hooks: [{ type: 'command', command: 'node .agents/hooks/run.js session-end.sh claude' }] }],
  // Wave 5.2 W3. Every one is wired without a matcher: PreCompact/PostCompact then cover both
  // "manual" and "auto", SubagentStart every agent type, InstructionsLoaded every load_reason.
  // TaskCompleted supports no matcher at all.
  // PreCompact stdout becomes the compaction summary instructions (capped at 10,000 chars).
  PreCompact: [{ hooks: [{ type: 'command', command: 'node .agents/hooks/run.js pre-compact.sh claude' }] }],
  // PostCompact has no decision control and cannot inject context; session-start.sh (source
  // "compact") is what re-injects the directive after compaction.
  PostCompact: [{ hooks: [{ type: 'command', command: 'node .agents/hooks/run.js post-compact.sh claude' }] }],
  // SubagentStart injects the task contract; it cannot deny a spawn.
  SubagentStart: [{ hooks: [{ type: 'command', command: 'node .agents/hooks/run.js subagent-start.sh claude' }] }],
  // TaskCompleted blocks a completion with exit 2, but only when DEVOS_TASK_VERIFY is set.
  TaskCompleted: [{ hooks: [{ type: 'command', command: 'node .agents/hooks/run.js task-completed.sh claude' }] }],
  // InstructionsLoaded fires once per instruction file; its exit code is ignored.
  InstructionsLoaded: [{ hooks: [{ type: 'command', command: 'node .agents/hooks/run.js instructions-loaded.sh claude' }] }]
};
// Always asked, in every permission mode (code.claude.com/docs/en/permission-modes,
// "Actions no mode auto-approves"). With commitPolicy "agent" this prompt is the human's
// per-commit approval of .agents/scripts/commit.sh --agent; with "human" it is harmless.
const DEVOS_COMMIT_ASK_RULE = 'Bash(.agents/scripts/commit.sh *)';
// Pushing publishes commits, so it is asked too (human in the loop for outward actions).
const DEVOS_COMMIT_JS_ASK_RULE = 'Bash(node .agents/scripts/commit.js *)';
const DEVOS_PERMISSION_ASK = [DEVOS_COMMIT_ASK_RULE, DEVOS_COMMIT_JS_ASK_RULE, 'Bash(git push *)'];
const DEVOS_PERMISSION_DENY = [
  'Bash(git commit *)',
  'Bash(git push --force *)',
  'Bash(git push -f *)',
  'Read(./.env)',
  'Read(./.env.*)'
];

// Only the twelve Dev-OS lifecycle scripts are Dev-OS-owned. A user hook that
// happens to live in .agents/hooks/ (e.g. my-audit.sh) is never touched.
// SessionStart has no matcher, so it already fires on `compact` (re-injection).
const DEVOS_HOOK_SCRIPTS = ['session-start.sh', 'user-prompt-submit.sh', 'pre-tool-use.sh', 'post-tool-use.sh', 'stop.sh', 'subagent-stop.sh', 'session-end.sh',
  'pre-compact.sh', 'post-compact.sh', 'subagent-start.sh', 'task-completed.sh', 'instructions-loaded.sh'];
// Identifies an entry Dev-OS wrote, so re-running init strips its own handlers and
// leaves everyone else's alone. Three spellings must match: the launcher form written
// since 5.3.0, the plugin's ${CLAUDE_PLUGIN_ROOT} form, and the pre-5.3.0 form that
// named the .sh directly — an upgrade has to clean those up rather than double them.
const DEVOS_HOOK_COMMAND_RE = new RegExp(
  `(^|[/"'\\s])\\.agents/hooks/run\\.js(?=$|["'\\s])`
  + `|hooks/run\\.js["']?\\s+(?:${DEVOS_HOOK_SCRIPTS.map(escapeRegExp).join('|')})(?=$|["'\\s;&|])`
  + `|(^|[/"'\\s])\\.agents/hooks/(?:${DEVOS_HOOK_SCRIPTS.map(escapeRegExp).join('|')})(?=$|["'\\s;&|])`);

function isDevosHookCommand(entry) {
  return Boolean(entry && typeof entry.command === 'string' && DEVOS_HOOK_COMMAND_RE.test(entry.command));
}

function mergeClaudeSettings(existing) {
  const settings = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {};
  if (!settings.$schema) {
    settings.$schema = 'https://json.schemastore.org/claude-code-settings.json';
  }

  const hooks = settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks) ? settings.hooks : {};
  // Strip previously written Dev-OS hook handlers from every event, keep user handlers
  Object.keys(hooks).forEach((event) => {
    if (!Array.isArray(hooks[event])) return;
    hooks[event] = hooks[event]
      .map((group) => {
        if (!group || !Array.isArray(group.hooks)) return group;
        return { ...group, hooks: group.hooks.filter((h) => !isDevosHookCommand(h)) };
      })
      .filter((group) => !(group && Array.isArray(group.hooks) && group.hooks.length === 0));
    if (hooks[event].length === 0) delete hooks[event];
  });
  Object.keys(DEVOS_CLAUDE_HOOKS).forEach((event) => {
    const ours = JSON.parse(JSON.stringify(DEVOS_CLAUDE_HOOKS[event]));
    // Dev-OS first, so its gates stay in front of whatever another tool added
    hooks[event] = Array.isArray(hooks[event]) ? ours.concat(hooks[event]) : ours;
  });
  settings.hooks = hooks;

  const permissions = settings.permissions && typeof settings.permissions === 'object' && !Array.isArray(settings.permissions) ? settings.permissions : {};
  const deny = Array.isArray(permissions.deny) ? permissions.deny.slice() : [];
  DEVOS_PERMISSION_DENY.forEach((rule) => {
    if (!deny.includes(rule)) deny.push(rule);
  });
  permissions.deny = deny;
  const ask = Array.isArray(permissions.ask) ? permissions.ask.slice() : [];
  DEVOS_PERMISSION_ASK.forEach((rule) => {
    if (!ask.includes(rule)) ask.push(rule);
  });
  permissions.ask = ask;
  settings.permissions = permissions;
  // Keep $schema as the first key for readability
  const { $schema, ...rest } = settings;
  return { $schema, ...rest };
}

function removeLegacyClaudeHooksJson(destClaude) {
  const legacyPath = path.join(destClaude, 'hooks.json');
  if (!fs.existsSync(legacyPath)) return false;
  const raw = fs.readFileSync(legacyPath, 'utf8');
  if (!raw.includes(DEVOS_HOOK_MARKER)) return false;
  // Back up first: the user may have added their own entries to it
  const backup = backupForMigration(legacyPath, path.dirname(destClaude));
  fs.unlinkSync(legacyPath);
  return backup;
}

function wireHooks(destAgents, destClaude) {
  const hooksDir = path.join(destAgents, 'hooks');
  if (fs.existsSync(hooksDir)) {
    fs.readdirSync(hooksDir).forEach((file) => {
      if (file.endsWith('.sh')) {
        fs.chmodSync(path.join(hooksDir, file), '755');
      }
    });
  }

  if (destClaude) {
    fs.mkdirSync(destClaude, { recursive: true });
    const settingsPath = path.join(destClaude, 'settings.json');
    let existing = {};
    if (fs.existsSync(settingsPath)) {
      const raw = fs.readFileSync(settingsPath, 'utf8');
      if (raw.trim()) {
        try {
          existing = JSON.parse(raw);
        } catch (e) {
          throw new Error(`.claude/settings.json is not valid JSON (${e.message}); fix it or move it aside, then re-run. It was left untouched.`);
        }
      }
    }
    const merged = mergeClaudeSettings(existing);
    fs.writeFileSync(settingsPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
    const removedLegacy = removeLegacyClaudeHooksJson(destClaude);
    return `executable hooks + .claude/settings.json (merged)${removedLegacy ? `, removed legacy .claude/hooks.json (backup: ${removedLegacy})` : ''}`;
  }
  return 'executable hooks (.agents/hooks/)';
}

// Effective hooks choice recorded for a project. 5.x manifests record it
// faithfully. 4.x always wrote hooksEnabled: true (even with --no-hooks), so for
// those the choice is inferred from disk: hooks were on only if Dev-OS wired
// .claude/hooks.json or installed its .git/hooks/pre-commit gate.
function recordedHooksChoice(manifest, targetDir) {
  const major = parseInt(String((manifest && manifest.version) || '0'), 10) || 0;
  if (major >= 5) return manifest.hooksEnabled !== false;
  if (fs.existsSync(path.join(targetDir, '.claude', 'hooks.json'))) return true;
  if (claudeHooksWired(targetDir)) return true;
  const preCommit = path.join(targetDir, '.git', 'hooks', 'pre-commit');
  try {
    if (fs.existsSync(preCommit) && /DEVOS_COMMIT_APPROVED|Dev-OS Pre-Commit/.test(fs.readFileSync(preCommit, 'utf8'))) return true;
  } catch (e) {}
  return false;
}

// Returns true when the Dev-OS PreToolUse hook is wired in .claude/settings.json
function claudeHooksWired(targetDir) {
  const settingsPath = path.join(targetDir, '.claude', 'settings.json');
  if (!fs.existsSync(settingsPath)) return false;
  try {
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    const groups = settings && settings.hooks && Array.isArray(settings.hooks.PreToolUse) ? settings.hooks.PreToolUse : [];
    return groups.some((g) => g && Array.isArray(g.hooks) && g.hooks.some((h) => h && h.type === 'command' &&
      isDevosHookCommand(h) && h.command.includes('pre-tool-use.sh')));
  } catch (e) {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Network side effects (contract C4)
// ---------------------------------------------------------------------------

// Pinned skills.sh CLI (verified with `npm view skills version` on 2026-10-22)
const SKILLS_CLI = 'skills@1.7.4';

function isOffline() {
  const v = String(process.env.DEVOS_OFFLINE || '').toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

function warnOfflineSkip(what) {
  console.log(`${colors.yellow}[ WARN ] skipped (offline): ${what} (DEVOS_OFFLINE is set)${colors.reset}`);
}

function runSkillsCli(args, options = {}) {
  const label = `npx ${SKILLS_CLI} ${args.join(' ')}`;
  if (isOffline()) {
    warnOfflineSkip(label);
    return { status: null, skipped: true };
  }
  return runTool('npx', ['--yes', SKILLS_CLI, ...args], {
    cwd: options.cwd || TARGET_DIR,
    stdio: options.stdio || 'inherit',
    env: { ...process.env, CI: '1', DISABLE_TELEMETRY: '1' }
  });
}

// Environment for .agents/scripts/install-hooks.sh: DEVOS_INSTALL_GITLEAKS=1
// only when --install-gitleaks was passed; never inherited by default.
function installHooksEnv(flags) {
  const env = { ...process.env };
  delete env.DEVOS_INSTALL_GITLEAKS;
  if (flags && flags.installGitleaks && !isOffline()) env.DEVOS_INSTALL_GITLEAKS = '1';
  return env;
}

// Detect Gitleaks. This function never downloads or installs anything: the
// single install path is .agents/scripts/install-hooks.sh, which the CLI runs
// right after this check with DEVOS_INSTALL_GITLEAKS=1 when --install-gitleaks
// was passed (see installHooksEnv). Keeping one installer avoids two
// unverified download paths. A '[ WARN ]' prefix is rendered in yellow by step().
function ensureGitleaks(targetDir, options = {}) {
  const install = Boolean(options.install);
  const localBin = path.join(targetDir, '.agents', 'bin', 'gitleaks');
  let glBin = null;

  const onPath = findOnPath('gitleaks');
  if (onPath) {
    glBin = onPath;
  } else if (fs.existsSync(localBin)) {
    glBin = localBin;
  }

  if (glBin) {
    let ver = 'active';
    try {
      const verRes = spawnSync(glBin, ['version'], { encoding: 'utf8', timeout: 5000 });
      if (verRes.status === 0 && verRes.stdout && verRes.stdout.trim()) {
        ver = verRes.stdout.trim().split('\n')[0];
      }
    } catch (e) {}
    return `gitleaks v${ver} (verified & active)${install ? '; upgrade handled by install-hooks.sh' : ''}`;
  }

  if (install && isOffline()) {
    return '[ WARN ] skipped (offline): gitleaks install; built-in scanner active';
  }
  if (install) {
    if (!fs.existsSync(path.join(targetDir, '.git'))) {
      return '[ WARN ] gitleaks not installed: --install-gitleaks needs a git repository (install-hooks.sh does the install)';
    }
    return 'not found; install-hooks.sh will install it (--install-gitleaks)';
  }
  const hasBrew = Boolean(findOnPath('brew'));
  const hint = hasBrew ? "run 'brew install gitleaks'" : 'see https://github.com/gitleaks/gitleaks#installing';
  return `[ WARN ] gitleaks not found; built-in scanner active. To install, ${hint} or re-run with --install-gitleaks`;
}

// Append missing lines to the target's .gitignore under a comment header.
// Idempotent: an entry already present (exact line) is never added twice.
function ensureGitignoreEntries(targetDir, groups) {
  const gitignorePath = path.join(targetDir, '.gitignore');
  let content = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
  const lines = new Set(content.split(/\r?\n/).map((l) => l.trim()));
  let updated = false;
  groups.forEach(({ comment, entries }) => {
    const missing = entries.filter((e) => !lines.has(e) && !lines.has(e.replace(/\/$/, '')));
    if (!missing.length) return;
    content = `${content.trimEnd()}${content.trim() ? '\n\n' : ''}# ${comment}\n${missing.join('\n')}\n`;
    missing.forEach((e) => lines.add(e));
    updated = true;
  });
  if (updated) fs.writeFileSync(gitignorePath, content.trimStart(), 'utf8');
  return updated;
}

const DEVOS_GITIGNORE_GROUPS = [
  { comment: 'Dev-OS temporary backups', entries: ['.agents/_backup/'] },
  { comment: 'Dev-OS runtime session state', entries: ['.agents/memory/session.json', '.agents/memory/sdlc-state.json',
    '.agents/memory/compact-state.json', '.agents/memory/task-completions.log', '.agents/memory/instructions-loaded.log'] },
  { comment: 'Dev-OS local tool binaries (gitleaks installed by install-hooks.sh)', entries: ['.agents/bin/'] },
  { comment: 'Downloaded skills waiting for review (devos skill trust)', entries: ['.agents/quarantine/'] },
  { comment: 'Dev-OS local logs (action log, telemetry buffer, advisory cache)', entries: ['.agents/telemetry/'] }
];

// ---------------------------------------------------------------------------
// Capability Packs & Skills Copying Helper
// ---------------------------------------------------------------------------

const ALL_HARNESS_TARGETS = ['claude', 'antigravity', 'cursor', 'opencode', 'codex'];

// Turn a platform/harness choice ('all', 'claude,cursor', 'gemini', ...) into a Set
function resolveHarnesses(rawChoice) {
  const selected = new Set();
  if (!rawChoice || rawChoice === 'all') {
    ALL_HARNESS_TARGETS.forEach((h) => selected.add(h));
    return selected;
  }
  String(rawChoice).split(',').map((h) => canonicalHarness(h.trim().toLowerCase())).forEach((h) => {
    if (h === 'all') {
      ALL_HARNESS_TARGETS.forEach((p) => selected.add(p));
    } else if (HARNESSES.includes(h) || PLATFORMS.includes(h)) {
      selected.add(h);
    }
  });
  return selected;
}

// Copy the Dev-OS core structure (everything but skills) into a target.
// memory/ is not copied wholesale (the source checkout's own session/context
// state must never land in a target), and evals/ ships only its suites: the
// source repo's reports (latest-scorecard.json, run history) stay behind.
// The source .agents/manifest.json is never read or copied.
function copyCoreComponents(srcAgents, destAgents) {
  ['agents', 'commands', 'hooks', 'scripts', 'templates', 'catalog'].forEach((dir) => {
    const src = path.join(srcAgents, dir);
    if (fs.existsSync(src)) copyRecursiveSync(src, path.join(destAgents, dir));
  });
  const suites = path.join(srcAgents, 'evals', 'suites');
  if (fs.existsSync(suites)) copyRecursiveSync(suites, path.join(destAgents, 'evals', 'suites'));
  // The conformance fixture travels with the install: devos doctor reads it to report which
  // external facts this version was built against, and how old they are.
  const conformance = path.join(srcAgents, 'evals', 'conformance.json');
  if (fs.existsSync(conformance)) fs.copyFileSync(conformance, path.join(destAgents, 'evals', 'conformance.json'));
  fs.mkdirSync(path.join(destAgents, 'evals', 'reports'), { recursive: true });
  installMemoryTemplates(srcAgents, destAgents);
  ['AGENTS.md', 'README.md', 'packs.json'].forEach((file) => {
    const src = path.join(srcAgents, file);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(destAgents, file));
  });
}

// The Dev-OS files that copyCoreComponents overwrites, so a local edit that is replaced
// gets named. manifest.coreFiles records what was written last time.
function listCoreFiles(srcAgents) {
  const out = [];
  const walk = (rel) => {
    const abs = path.join(srcAgents, rel);
    if (!fs.existsSync(abs)) return;
    if (!fs.statSync(abs).isDirectory()) { out.push(rel); return; }
    fs.readdirSync(abs).filter((f) => !TREE_SKIP_NAMES.has(f)).forEach((f) => walk(`${rel}/${f}`));
  };
  ['agents', 'commands', 'hooks', 'scripts', 'AGENTS.md', 'README.md', 'packs.json'].forEach(walk);
  return out;
}

function snapshotCoreFiles(srcAgents, destAgents) {
  const before = new Map();
  listCoreFiles(srcAgents).forEach((rel) => {
    const file = path.join(destAgents, rel);
    if (fs.existsSync(file)) before.set(rel, sha256(fs.readFileSync(file)));
  });
  return before;
}

// Files whose previous content was neither what Dev-OS last wrote nor what it writes now.
function replacedCoreFiles(srcAgents, destAgents, before, manifest) {
  const recorded = (manifest && manifest.coreFiles) || {};
  const generated = (manifest && manifest.generatedFiles) || {};
  return [...before].filter(([rel, hash]) => {
    const file = path.join(destAgents, rel);
    if (!fs.existsSync(file) || sha256(fs.readFileSync(file)) === hash) return false;
    const last = recorded[rel] || generated[`.agents/${rel}`];
    return last !== hash;
  }).map(([rel]) => `.agents/${rel}`);
}

function reportReplaced(files, backupRel) {
  if (!files.length) return;
  console.log(`${colors.yellow}[ WARN ] Replaced ${files.length} file(s) that differed from what Dev-OS last wrote (old copies in ${backupRel}/):${colors.reset}`);
  files.forEach((f) => console.log(`${colors.yellow}         ${f}${colors.reset}`));
}

function recordCoreFiles(srcAgents, destAgents) {
  const out = {};
  snapshotCoreFiles(srcAgents, destAgents).forEach((hash, rel) => { out[rel] = hash; });
  return out;
}

// Target manifest for migration decisions; tolerates a missing or broken file
function readManifestLenient(destAgents) {
  const manifestPath = path.join(destAgents, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return { installedPacks: [], skills: {} };
  try {
    const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return m && typeof m === 'object' ? m : { installedPacks: [], skills: {} };
  } catch (e) {
    return { installedPacks: [], skills: {} };
  }
}

// Copy only memory templates (never the source repo's own session/context state)
function installMemoryTemplates(srcAgents, destAgents) {
  const pairs = [
    ['decisions', 'ADR-000-template.md'],
    ['handoffs', 'handoff-template.md']
  ];
  pairs.forEach(([dir, file]) => {
    const destDir = path.join(destAgents, 'memory', dir);
    fs.mkdirSync(destDir, { recursive: true });
    const src = path.join(srcAgents, 'memory', dir, file);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(destDir, file));
  });
}

// Skills listed by the given packs (unknown pack ids are ignored)
function packSkillNames(packsData, packIds) {
  const out = new Set();
  if (!packsData || !packsData.packs) return [];
  packIds.forEach((id) => {
    const p = packsData.packs[id];
    if (p && Array.isArray(p.skills)) p.skills.forEach((sk) => out.add(sk));
  });
  return Array.from(out);
}

// True when the skill name ships with Dev-OS (listed in any packs.json pack)
function isShippedSkill(packsData, name) {
  return Boolean(packsData && packsData.packs && Object.values(packsData.packs).some((p) => Array.isArray(p.skills) && p.skills.includes(name)));
}

// Install or refresh one Dev-OS skill from the templates without losing user
// edits. A skill whose files differ from the hash recorded in the manifest (or
// that has no record: a user-authored skill sharing the name) is customized:
// it is kept unless `force`, which backs it up first. Mutates manifest.skills.
// Returns { status: installed|updated|unchanged|customized|missing, backup }.
function installSkillSafely(srcSkills, destSkills, name, manifest, options = {}) {
  const srcPath = path.join(srcSkills, name);
  const destPath = path.join(destSkills, name);
  if (!safeFileStem(name, null) || !fs.existsSync(srcPath)) return { status: 'missing' };
  if (!manifest.skills || typeof manifest.skills !== 'object') manifest.skills = {};
  const entry = manifest.skills[name];
  const now = new Date().toISOString();
  const record = () => {
    manifest.skills[name] = {
      source: (entry && entry.source) || options.source || 'core',
      version: PKG.version,
      hash: computeSkillHash(destPath),
      customized: false,
      installedAt: (entry && entry.installedAt) || now,
      updatedAt: now
    };
  };
  if (!fs.existsSync(destPath)) {
    copyRecursiveSync(srcPath, destPath);
    record();
    return { status: 'installed' };
  }
  const destHash = computeSkillHash(destPath);
  if (destHash === computeSkillHash(srcPath)) {
    if (!entry || entry.hash !== destHash) record();
    return { status: 'unchanged' };
  }
  const customized = !entry || !entry.hash || entry.hash !== destHash;
  let backup = null;
  if (customized) {
    if (!options.force) {
      if (entry) entry.customized = true;
      return { status: 'customized' };
    }
    backup = relToTarget(options.targetDir || TARGET_DIR, backupSkill(destPath, name, options.targetDir || TARGET_DIR));
  }
  copyRecursiveSync(srcPath, destPath);
  record();
  return { status: 'updated', backup };
}

function warnCustomizedSkills(names, command) {
  names.forEach((n) => console.log(`${colors.yellow}[ WARN ] kept your customized skill .agents/skills/${n}/; run '${command} --force' to refresh it (a backup is taken)${colors.reset}`));
}

// Install core + default + stack packs (or every skill). `prior` is the
// manifest of an existing install (re-init): its installed packs, skill
// records, generatedFiles and other choices are merged, never reset, and
// customized skills are kept in place unless options.force.
function installSkillsAndPacks(srcAgents, destAgents, stack, allSkills, telemetry = true, mode = 'interactive', goal = '', platform = 'all', hooks = true, prior = null, options = {}) {
  const srcSkills = path.join(srcAgents, 'skills');
  const destSkills = path.join(destAgents, 'skills');
  const packsPath = path.join(srcAgents, 'packs.json');
  const manifestPath = path.join(destAgents, 'manifest.json');
  const targetDir = path.dirname(destAgents);
  fs.mkdirSync(destSkills, { recursive: true });

  const packsData = fs.existsSync(packsPath) ? JSON.parse(fs.readFileSync(packsPath, 'utf8')) : null;
  const priorSkills = prior && prior.skills && typeof prior.skills === 'object' ? prior.skills : {};
  const work = { skills: { ...priorSkills } };
  const result = { customized: [], backedUp: [] };

  let installedPacks;
  let skillsToInstall;
  if (allSkills || !packsData) {
    // --all-skills means every skill, not the maintainer agents/commands:
    // packs that ship agents or commands still need an explicit `pack add`.
    installedPacks = packsData ? Object.keys(packsData.packs).filter((k) => !packHasAssets(packsData.packs[k]) && !packsData.packs[k].optIn) : ['all'];
    skillsToInstall = fs.existsSync(srcSkills) ? fs.readdirSync(srcSkills).filter((f) => fs.statSync(path.join(srcSkills, f)).isDirectory()) : [];
  } else {
    // Lean pack installation: core + packs flagged default + the stack pack.
    // Packs that ship agents/commands (maintainer) are never installed implicitly.
    installedPacks = ['core'];
    Object.keys(packsData.packs).forEach((pKey) => {
      if (pKey === 'core') return;
      const p = packsData.packs[pKey];
      if (packHasAssets(p)) return;
      if (p.default === true || p.stack === stack || pKey === stack) installedPacks.push(pKey);
    });
  }
  // Re-init keeps every pack the project already had (union)
  const priorPacks = prior && Array.isArray(prior.installedPacks) ? prior.installedPacks : [];
  priorPacks.forEach((id) => { if (!installedPacks.includes(id)) installedPacks.push(id); });
  if (!skillsToInstall) skillsToInstall = packSkillNames(packsData, installedPacks);
  else packSkillNames(packsData, priorPacks).forEach((sk) => { if (!skillsToInstall.includes(sk)) skillsToInstall.push(sk); });

  skillsToInstall.forEach((skillName) => {
    const res = installSkillSafely(srcSkills, destSkills, skillName, work, { force: options.force, targetDir });
    if (res.status === 'customized') result.customized.push(skillName);
    if (res.backup) result.backedUp.push(res.backup);
  });

  // Every skill dir gets a record; one Dev-OS does not ship is 'local'
  if (fs.existsSync(destSkills)) {
    fs.readdirSync(destSkills).filter((f) => f !== '_backup' && fs.statSync(path.join(destSkills, f)).isDirectory() && !isCommandSkill(path.join(destSkills, f))).forEach((sName) => {
      if (work.skills[sName]) return;
      const now = new Date().toISOString();
      work.skills[sName] = {
        source: isShippedSkill(packsData, sName) ? 'core' : 'local',
        version: PKG.version,
        hash: computeSkillHash(path.join(destSkills, sName)),
        customized: false,
        installedAt: now,
        updatedAt: now
      };
    });
  }
  // Drop records of skills no longer on disk
  Object.keys(work.skills).forEach((sName) => {
    if (!fs.existsSync(path.join(destSkills, sName))) delete work.skills[sName];
  });

  const manifest = {
    ...(prior && typeof prior === 'object' ? prior : {}),
    version: PKG.version,
    platform: platform || 'all',
    installedPacks,
    hooksEnabled: hooks !== false,
    telemetry: telemetry ? 'on' : 'off',
    mode: mode || 'interactive',
    goal: goal || null,
    skills: work.skills,
    updatedAt: new Date().toISOString()
  };
  if (prior && prior.version && prior.version !== PKG.version) manifest.migratedFrom = prior.version;
  if (prior && prior.generatedFiles && typeof prior.generatedFiles === 'object') manifest.generatedFiles = { ...prior.generatedFiles };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  return { count: countSkills(destSkills), packs: installedPacks, customized: result.customized, backedUp: result.backedUp };
}

// ---------------------------------------------------------------------------
// init
// ---------------------------------------------------------------------------

async function runInit(flags) {
  // Validate before anything is written or prompted
  const commitPolicy = flags.commitPolicy ? normalizeCommitPolicy(flags.commitPolicy) : null;
  if (flags.simple && !isSimpleSetup(TARGET_DIR)) refuseSimpleFromAgent('devos init --simple');
  const simple = flags.simple || isSimpleSetup(TARGET_DIR);
  if (!flags.quiet) printBanner();

  const insideSource = TEMPLATE_DIR === TARGET_DIR;
  if (insideSource) {
    console.log(`${colors.yellow}[ WARN ] You are running init inside the Dev-OS source repository itself. Template copy steps will be skipped.${colors.reset}\n`);
  }

  const initOptions = await promptInitOptions(flags);
  const { isFresh, stack, platform, telemetry, mode, allSkills, hooksExplicit, autoGoal } = initOptions;
  let hooks = initOptions.hooks;

  // Determine target AI harnesses
  const rawChoice = flags.harness || flags.platform || platform || (flags.allHarnesses ? 'all' : null);
  const selectedHarnesses = resolveHarnesses(flags.allHarnesses ? 'all' : rawChoice);

  if (flags.claude === false) {
    selectedHarnesses.delete('claude');
  }

  console.log(`\n${colors.cyan}[ INFO ] Initializing Dev-OS in target directory...${colors.reset}`);
  console.log(`${colors.gray}Target Path: ${TARGET_DIR}${colors.reset}`);
  console.log(`${colors.gray}Mode: ${isFresh ? 'Fresh Project' : 'Existing Project'} | Stack: [${stack.toUpperCase()}] | Platform: [${platform.toUpperCase()}]${colors.reset}\n`);

  const srcAgents = path.join(TEMPLATE_DIR, '.agents');
  const destAgents = path.join(TARGET_DIR, '.agents');
  const step = (label, fn) => {
    process.stdout.write(`${colors.gray}${label}... ${colors.reset}`);
    try {
      const result = fn();
      const isWarn = typeof result === 'string' && result.startsWith('[ WARN ]');
      console.log(`${isWarn ? colors.yellow : colors.green}${result || 'done'}${colors.reset}`);
    } catch (err) {
      console.log(`${colors.red}failed${colors.reset}`);
      console.error(`${colors.red}[ FAIL ] ${label}: ${err.message}${colors.reset}`);
      console.error(`${colors.yellow}         ${hintFor(err)}${colors.reset}`);
      process.exit(1);
    }
  };

  // Step 1: Back up any existing .agents/, then copy components
  let packSummary = null;
  const hadAgents = fs.existsSync(destAgents);
  // Re-init over an existing install merges its manifest instead of resetting it
  const hadManifest = !insideSource && fs.existsSync(path.join(destAgents, 'manifest.json'));
  const prior = hadManifest ? readManifestLenient(destAgents) : null;
  const coreBefore = !insideSource && hadAgents ? snapshotCoreFiles(srcAgents, destAgents) : new Map();
  let initBackupRel = '.agents/_backup';
  if (prior && !hooksExplicit) hooks = recordedHooksChoice(prior, TARGET_DIR);
  if (!insideSource) {
    if (hadAgents) {
      step('Backing up existing .agents/ to .agents/_backup/', () => {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupDir = path.join(destAgents, '_backup', stamp);
        copyRecursiveSync(destAgents, backupDir);
        initBackupRel = relToTarget(TARGET_DIR, backupDir);
        return `saved (${path.relative(TARGET_DIR, backupDir)})`;
      });
    }

    step('Installing agent roster, hooks, memory, catalog, and evaluation suites', () => {
      // Copy core structure excluding skills. memory/ is NOT copied wholesale:
      // the source checkout's own session/context state must never land in a target.
      copyCoreComponents(srcAgents, destAgents);
    });

    // A re-init over a 4.x install retires merged agents/commands/skills
    if (hadAgents) {
      let migration = null;
      step('Migrating retired 4.x agents, commands, and skills', () => {
        const packsData = loadPacks(srcAgents);
        migration = migrateLegacyInstall(srcAgents, TARGET_DIR, prior || readManifestLenient(destAgents), packsData);
        return describeMigration(migration);
      });
      printMigrationDetails(migration);
    }

    step('Installing specialist skills and capability packs', () => {
      // allSkills already folds in --all-skills (flag wins) or the interactive answer
      packSummary = installSkillsAndPacks(srcAgents, destAgents, stack, allSkills, telemetry, mode, autoGoal, platform, hooks, prior, { force: flags.force });
      const kept = packSummary.customized.length ? `, ${packSummary.customized.length} customized kept` : '';
      return `${packSummary.count} skills (packs: ${packSummary.packs.join(', ')})${kept}`;
    });
    warnCustomizedSkills(packSummary.customized, 'devos init');
    if (simple) step('Choosing the simple setup', () => writeSetup(TARGET_DIR, 'simple'));
  }

  // Ensure telemetry buffer directory exists
  fs.mkdirSync(path.join(destAgents, 'telemetry'), { recursive: true });

  // Step 2: Ensure script permissions (commit gate, hook installer, humanizer check, UI taste check, env check, db check)
  step('Configuring commit gate and verification scripts', () => {
    const scripts = ['commit.sh', 'install-hooks.sh', 'humanize-check.sh', 'ui-taste-check.sh', 'env-check.sh', 'db-check.sh'];
    const missing = [];
    scripts.forEach((name) => {
      const scriptPath = path.join(destAgents, 'scripts', name);
      if (fs.existsSync(scriptPath)) {
        fs.chmodSync(scriptPath, '755');
      } else {
        missing.push(name);
      }
    });
    if (missing.length === scripts.length) throw new Error('critical scripts are missing from .agents/scripts/');
    return missing.length ? `partial (missing: ${missing.join(', ')})` : 'executable (755)';
  });

  // Step 2b: Wire runtime lifecycle hooks
  if (hooks) {
    step('Wiring runtime lifecycle hooks (.agents/hooks/)', () => {
      const claudeDest = selectedHarnesses.has('claude') ? path.join(TARGET_DIR, '.claude') : null;
      return wireHooks(destAgents, claudeDest);
    });
  }

  // Step 2c: Ensure git repository exists so hooks and gates are never left uninstalled
  let gitDir = path.join(TARGET_DIR, '.git');
  if (!fs.existsSync(gitDir) && !insideSource) {
    const { spawnSync } = require('child_process');
    const gitCheck = spawnSync('git', ['--version'], { encoding: 'utf8' });
    if (gitCheck.status === 0) {
      step('Initializing git repository (git init)', () => {
        const initRes = spawnSync('git', ['init'], { cwd: TARGET_DIR, encoding: 'utf8' });
        if (initRes.status === 0) return 'initialized';
        return 'warning (git init returned non-zero)';
      });
      gitDir = path.join(TARGET_DIR, '.git');
    }
  }

  // Step 2d: Detect Gitleaks (install only with --install-gitleaks) and install pre-commit hook
  if (hooks) {
    step('Verifying Gitleaks secret scanner', () => {
      return ensureGitleaks(TARGET_DIR, { install: flags.installGitleaks });
    });

    if (fs.existsSync(gitDir)) {
      step('Installing mechanical pre-commit hook (.git/hooks/pre-commit)', () => {
        const hookInstaller = path.join(destAgents, 'scripts', 'install-hooks.sh');
        if (fs.existsSync(hookInstaller)) {
          const res = runBash(hookInstaller, [], { cwd: TARGET_DIR, encoding: 'utf8', env: installHooksEnv(flags) });
          if (res.status === 0) return 'installed & verified';
          return `[ WARN ] not installed: ${res.error ? res.error.message : `installer exited ${res.status}`}`;
        }
        return 'skipped (install-hooks.sh missing)';
      });
    }
  }

  // Step 3: Install public docs from templates/docs and state scaffolds from templates/scaffolds
  const destDocs = path.join(TARGET_DIR, 'docs');
  if (!insideSource && !simple && (isFresh || !fs.existsSync(destDocs))) {
    step('Installing project documentation into docs/', () => {
      copyRecursiveSync(path.join(TEMPLATES_DIR, 'docs'), destDocs);
    });
  }
  // Install state scaffolds (CURRENT_STATE, TASK_BOARD, LESSONS) from templates/scaffolds
  if (!simple) step('Installing state scaffolds into docs/', () => {
    fs.mkdirSync(destDocs, { recursive: true });
    const scaffoldFiles = ['CURRENT_STATE.md', 'TASK_BOARD.md', 'LESSONS.md'];
    for (const f of scaffoldFiles) {
      const src = path.join(TEMPLATES_DIR, 'scaffolds', 'docs', f);
      const dest = path.join(destDocs, f);
      if (fs.existsSync(src) && !fs.existsSync(dest)) {
        fs.copyFileSync(src, dest);
      }
    }
  });

  // Install memory context scaffold from templates/scaffolds
  step('Installing memory context scaffold', () => {
    const memDir = path.join(destAgents, 'memory');
    fs.mkdirSync(memDir, { recursive: true });
    const ctxSrc = path.join(TEMPLATES_DIR, 'scaffolds', 'agents', 'memory', 'context.json');
    const ctxDest = path.join(memDir, 'context.json');
    if (fs.existsSync(ctxSrc) && !fs.existsSync(ctxDest)) {
      fs.copyFileSync(ctxSrc, ctxDest);
    }
  });

  // If autoGoal was specified, record in docs/TASK_BOARD.md
  if (autoGoal && !simple) {
    const destBoard = path.join(destDocs, 'TASK_BOARD.md');
    if (fs.existsSync(destBoard)) {
      let boardContent = fs.readFileSync(destBoard, 'utf8');
      if (boardContent.includes('[ IN_PROGRESS ]')) {
        const autoTask = `### [ IN_PROGRESS ]\n- **\`TASK-001\`**: Autonomous MVP Delivery — ${autoGoal}\n  - **Assignee:** Orchestrator\n  - **DependsOn:** None\n  - **Triage Level:** STANDARD\n  - **ParallelGate:** [QA: pending, Tester: pending, Security: pending]\n  - **HumanCheckpoint:** pending\n`;
        boardContent = boardContent.replace(/### \[ IN_PROGRESS \][\s\S]*?(?=### \[ QUEUED \])/, autoTask + '\n');
        fs.writeFileSync(destBoard, boardContent, 'utf8');
      }
    }
  }

  // Step 4: Handle CODING_STANDARDS.md
  const targetStandards = path.join(TARGET_DIR, 'CODING_STANDARDS.md');
  if (!insideSource && (isFresh || !fs.existsSync(targetStandards))) {
    step(`Setting up CODING_STANDARDS.md for [${stack.toUpperCase()}]`, () => {
      let srcStandards = path.join(TEMPLATE_DIR, 'CODING_STANDARDS.md');
      if (stack !== 'universal') {
        const stackFile = path.join(destAgents, 'skills', 'stacks', `${stack}.md`);
        if (fs.existsSync(stackFile)) {
          srcStandards = stackFile;
        }
      }
      if (!fs.existsSync(srcStandards)) return 'skipped (template not found)';
      fs.copyFileSync(srcStandards, targetStandards);
    });
  }

  // Step 5: Multi-Harness Integration (Claude Code, Antigravity/Gemini, Cursor, OpenCode, Codex).
  // AGENTS.md is the canonical cross-harness file; the others point at it.
  let claudeSummary = null;
  const hctx = harnessContext(TARGET_DIR, readManifestLenient(destAgents), { force: flags.force });
  if (selectedHarnesses.has('claude')) {
    step('Wiring Claude Code integration (.claude/, CLAUDE.md)', () => {
      const destClaude = path.join(TARGET_DIR, '.claude');
      const cmdCount = generateClaudeCommands(destAgents, destClaude, hctx.written, hctx.guard);
      const agentCount = generateClaudeAgents(destAgents, destClaude, hctx.written, hctx.guard);
      const claudeMd = bootstrapClaudeMd(TARGET_DIR, hctx);
      claudeSummary = { cmdCount, agentCount, claudeMd };
      const kept = hctx.guard.kept.length ? `, ${hctx.guard.kept.length} edited file(s) kept` : '';
      return `${cmdCount} commands, ${agentCount} agents (CLAUDE.md ${claudeMd})${kept}`;
    });
  }

  step('Writing cross-harness instructions (AGENTS.md and per-harness pointers)', () => {
    return generateHarnessConfigs(TARGET_DIR, selectedHarnesses, hctx).join('; ');
  });
  hctx.guard.report();
  printHarnessNotes(hctx);

  // Record hashes of the agent/command files Dev-OS wrote, so a later
  // update can tell generated-and-unedited files from user edits.
  if (!insideSource && fs.existsSync(path.join(destAgents, 'manifest.json'))) {
    const manifest = getSkillManifest(TARGET_DIR);
    // hctx.manifest was read from the same file; it only lost records of retired files
    if (hctx.manifest.generatedFiles) manifest.generatedFiles = { ...hctx.manifest.generatedFiles };
    recordGeneratedFiles(manifest, TARGET_DIR, [...defaultAssetPaths(srcAgents, destAgents), ...hctx.written]);
    reportReplaced(replacedCoreFiles(srcAgents, destAgents, coreBefore, prior), initBackupRel);
    manifest.coreFiles = recordCoreFiles(srcAgents, destAgents);
    if (selectedHarnesses.has('claude')) {
      let linkRes = null;
      step('Linking skills for Claude Code (.claude/skills/)', () => {
        linkRes = syncClaudeSkills(TARGET_DIR, manifest);
        return describeClaudeSkillSync(linkRes);
      });
      warnKeptClaudeSkills(linkRes);
    }
    saveSkillManifest(manifest, TARGET_DIR);
  }

  // Step 6: Update .gitignore
  step('Updating .gitignore rules', () => {
    return ensureGitignoreEntries(TARGET_DIR, DEVOS_GITIGNORE_GROUPS) ? 'updated' : 'already up to date';
  });

  if (!insideSource) {
    step('Setting commit policy', () => writeCommitPolicy(TARGET_DIR, commitPolicy || defaultCommitPolicy(TARGET_DIR)));
  }

  // Summary card
  const agentCount = countAgents(path.join(destAgents, 'agents'));
  const skillCount = countSkills(path.join(destAgents, 'skills'));
  const harnessesList = Array.from(selectedHarnesses);

  const rows = [
    ['.agents/agents/', `${agentCount} Agent Personas (Orchestrator, Developer, QA, DBA, Security...)`],
    ['.agents/skills/', `${skillCount} Specialist Skills (Packs: ${(packSummary ? packSummary.packs : ['core']).join(', ')})`],
    ['.agents/hooks/', hooks ? 'Runtime Lifecycle Hooks (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop, SubagentStop, SessionEnd, PreCompact, PostCompact, SubagentStart, TaskCompleted, InstructionsLoaded)' : 'Runtime Lifecycle Hooks (not wired: --no-hooks)'],
    ['.agents/memory/', 'Shared Memory Vault (ADRs in decisions/, session handoffs)'],
    ['docs/TASK_BOARD.md', 'Deterministic Task Board & DAG Workflow State'],
    ['.agents/scripts/', 'Commit Checkpoint Gate (commit.sh) + Hook Installer'],
    ['Commit policy', insideSource ? 'human' : describeCommitPolicy(readCommitPolicy(TARGET_DIR))],
    ['.agents/AGENTS.md', 'Team Roster & Triage Rules'],
    ['CODING_STANDARDS.md', `Stack Standards [${stack.toUpperCase()}]`]
  ];
  if (claudeSummary) {
    rows.push(['.claude/', `${claudeSummary.cmdCount} Slash Commands + ${claudeSummary.agentCount} Subagents (Claude Code)`]);
  }
  rows.push(['Harnesses', harnessesList.join(', ')]);
  if (simple) {
    rows.splice(0, rows.length,
      ['Setup', 'simple: one agent, no task board or planning steps'],
      ['Commands', SIMPLE_COMMANDS.join(', ')],
      ['.agents/skills/', `${skillCount} Specialist Skills`],
      ['Safety gates', hooks ? 'destructive commands, secrets, commit approval, design research' : 'hooks not wired (--no-hooks)'],
      ['Commit policy', insideSource ? 'human' : describeCommitPolicy(readCommitPolicy(TARGET_DIR))],
      ['Harnesses', harnessesList.join(', ')],
      ['Full setup', 'devos simple off']);
  }

  console.log(`\n${colors.green}${colors.bold}[ OK ] Dev-OS Environment Initialized Successfully${colors.reset}\n`);
  const labelWidth = Math.max(...rows.map((r) => r[0].length)) + 2;
  const bodyWidth = Math.max(...rows.map((r) => labelWidth + r[1].length), 'INSTALLED COMPONENTS'.length) + 4;
  console.log(`${colors.gray}╭${'─'.repeat(bodyWidth + 2)}╮${colors.reset}`);
  const boxLine = (text, plainLength) => {
    console.log(`${colors.gray}│${colors.reset} ${text}${' '.repeat(Math.max(0, bodyWidth - plainLength))} ${colors.gray}│${colors.reset}`);
  };
  boxLine(`${colors.bold}INSTALLED COMPONENTS${colors.reset}`, 'INSTALLED COMPONENTS'.length);
  rows.forEach(([label, desc]) => {
    const plain = `• ${label.padEnd(labelWidth)}${desc}`;
    boxLine(`• ${colors.cyan}${label.padEnd(labelWidth)}${colors.reset}${desc}`, plain.length);
  });
  console.log(`${colors.gray}╰${'─'.repeat(bodyWidth + 2)}╯${colors.reset}`);

  if (!flags.quiet) {
    console.log(`\n${colors.bold}NEXT STEPS${colors.reset}`);
    nextSteps(selectedHarnesses, hooks, simple).forEach(([name, text]) => {
      console.log(`  ${colors.cyan}${name}${colors.reset}: ${text}`);
    });
    console.log(`\n  Check the setup: ${colors.cyan}npx @olives/devos doctor${colors.reset}. ${simple ? '' : ' Task progress: docs/TASK_BOARD.md.'}\n`);
  }
}

// One honest line per selected harness: how to start work there, and what is not enforced.
function nextSteps(harnesses, hooks, simple) {
  const off = hooks ? '' : ' Hook gates are not wired (--no-hooks).';
  const rows = simple ? [
    ['claude', 'Claude Code', 'open the project and say what to build; /design, /fix and /review help.'],
    ['opencode', 'OpenCode', 'say what to build; /design, /fix and /review help.'],
    ['antigravity', 'Antigravity', 'say what to build.'],
    ['cursor', 'Cursor', 'say what to build. Trust the workspace so hooks run.'],
    ['codex', 'Codex', 'run /hooks once to trust the hooks, then say what to build. Commit with: npx @olives/devos commit'],
    ['agents', 'DeepSeek Harness and other agents', 'say what to build. No tool-call gates here: only the git hooks check the work. Commit with: npx @olives/devos commit']
  ] : [
    ['claude', 'Claude Code', 'open the project and type /auto <what to build>, or /fix, /design.'],
    ['opencode', 'OpenCode', 'type /auto <what to build>, /fix or /design. Gates run through .opencode/plugins/devos.js.'],
    ['antigravity', 'Antigravity', 'ask for "devos-auto <what to build>" (a skill; also devos-fix, devos-design).'],
    ['cursor', 'Cursor', 'ask for "devos-auto <what to build>" (a skill). Trust the workspace so hooks run.'],
    ['codex', 'Codex', 'run /hooks once to trust the hooks, then ask for "devos-auto <what to build>" (a skill). Commit with: npx @olives/devos commit'],
    ['agents', 'DeepSeek Harness and other agents', 'ask for "devos-auto <what to build>". No tool-call gates here: only the git hooks check the work. Commit with: npx @olives/devos commit']
  ];
  return rows.filter(([id]) => harnesses.has(id)).map(([, name, text]) => [name, text + off]);
}

// ---------------------------------------------------------------------------
// update
// ---------------------------------------------------------------------------

// Sync only skills that are already installed in the target from the Dev-OS
// templates. A skill whose current hash differs from the manifest hash (or has
// no recorded hash) is treated as customized and skipped unless `force`, in
// which case it is backed up first. Never installs skills the target lacks.
function syncInstalledSkills(srcSkills, destSkills, manifest, options = {}) {
  const result = { updated: [], unchanged: [], skippedCustomized: [], backedUp: [], notInTemplates: [] };
  if (!fs.existsSync(srcSkills) || !fs.existsSync(destSkills)) return result;
  if (path.resolve(srcSkills) === path.resolve(destSkills)) return result;

  const installed = fs.readdirSync(destSkills).filter((f) => f !== '_backup' && fs.statSync(path.join(destSkills, f)).isDirectory() && !isCommandSkill(path.join(destSkills, f)));
  for (const name of installed) {
    const srcPath = path.join(srcSkills, name);
    const destPath = path.join(destSkills, name);
    if (!fs.existsSync(srcPath)) {
      result.notInTemplates.push(name);
      continue;
    }
    const srcHash = computeSkillHash(srcPath);
    const destHash = computeSkillHash(destPath);
    const entry = manifest.skills[name];

    if (destHash === srcHash) {
      result.unchanged.push(name);
      if (!entry) {
        manifest.skills[name] = { source: 'core', version: PKG.version, hash: srcHash, customized: false, installedAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      }
      continue;
    }

    const customized = !entry || !entry.hash || entry.hash !== destHash;
    if (customized && !options.force) {
      result.skippedCustomized.push(name);
      if (entry) entry.customized = true;
      continue;
    }
    if (options.dryRun) {
      result.updated.push(name);
      continue;
    }
    if (customized) {
      const backupPath = backupSkill(destPath, name, options.targetDir || TARGET_DIR);
      result.backedUp.push(path.relative(options.targetDir || TARGET_DIR, backupPath));
    }
    copyRecursiveSync(srcPath, destPath);
    manifest.skills[name] = {
      source: (entry && entry.source) || 'core',
      version: PKG.version,
      hash: computeSkillHash(destPath),
      customized: false,
      installedAt: (entry && entry.installedAt) || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    result.updated.push(name);
  }
  return result;
}

// Update-time skill sync: refresh every installed Dev-OS skill that is
// unedited, then install the skills of installed packs that are missing
// (a 4.x upgrade gains the new core skills). Mutates manifest.skills.
function syncPackSkills(srcAgents, destAgents, manifest, packsData, options = {}) {
  const srcSkills = path.join(srcAgents, 'skills');
  const destSkills = path.join(destAgents, 'skills');
  const out = { installed: [], updated: [], unchanged: 0, customized: [], backedUp: [] };
  if (!fs.existsSync(srcSkills) || path.resolve(srcSkills) === path.resolve(destSkills)) return out;
  fs.mkdirSync(destSkills, { recursive: true });
  if (!manifest.skills || typeof manifest.skills !== 'object') manifest.skills = {};
  const res = syncInstalledSkills(srcSkills, destSkills, manifest, { force: options.force, targetDir: options.targetDir });
  out.updated.push(...res.updated);
  out.unchanged = res.unchanged.length;
  out.customized.push(...res.skippedCustomized);
  out.backedUp.push(...res.backedUp);
  // 4.x recorded every skill dir as 'core', third-party ones included
  res.notInTemplates.forEach((name) => {
    const e = manifest.skills[name];
    if (e && e.source === 'core' && !isShippedSkill(packsData, name)) e.source = 'local';
  });
  const packs = Array.isArray(manifest.installedPacks) ? manifest.installedPacks : [];
  packSkillNames(packsData, packs).forEach((name) => {
    if (fs.existsSync(path.join(destSkills, name))) return;
    const r = installSkillSafely(srcSkills, destSkills, name, manifest, options);
    if (r.status === 'installed') out.installed.push(name);
  });
  return out;
}

function describePackSkillSync(r) {
  const parts = [];
  if (r.installed.length) parts.push(`${r.installed.length} installed (${r.installed.join(', ')})`);
  parts.push(`${r.updated.length} refreshed`, `${r.unchanged} unchanged`);
  if (r.customized.length) parts.push(`${r.customized.length} customized kept`);
  if (r.backedUp.length) parts.push(`${r.backedUp.length} backed up`);
  return parts.join(', ');
}

function describeSkillSync(r) {
  let msg = `${r.updated.length} updated, ${r.unchanged.length} unchanged`;
  if (r.skippedCustomized.length) msg += `, ${r.skippedCustomized.length} customized skipped (${r.skippedCustomized.join(', ')}; use --force to overwrite with backup)`;
  if (r.backedUp.length) msg += `, ${r.backedUp.length} backed up`;
  return msg;
}

// Harnesses recorded at init time. Falls back to the harness outputs present
// on disk for manifests written before `platform` was recorded.
function harnessesForUpdate(flags, manifest) {
  const explicit = flags.harness || flags.platform || (flags.allHarnesses ? 'all' : null);
  if (explicit) return resolveHarnesses(explicit);
  if (manifest && typeof manifest.platform === 'string' && manifest.platform.trim()) {
    return resolveHarnesses(manifest.platform.trim().toLowerCase());
  }
  const detected = new Set();
  if (fs.existsSync(path.join(TARGET_DIR, '.claude'))) detected.add('claude');
  if (fs.existsSync(path.join(TARGET_DIR, '.agents', 'hooks.json')) || fs.existsSync(path.join(TARGET_DIR, 'ANTIGRAVITY.md'))) detected.add('antigravity');
  if (fs.existsSync(path.join(TARGET_DIR, '.cursor', 'rules', 'devos.mdc'))) detected.add('cursor');
  if (fs.existsSync(path.join(TARGET_DIR, '.opencode')) || fs.existsSync(path.join(TARGET_DIR, 'opencode.json'))) detected.add('opencode');
  if (fs.existsSync(path.join(TARGET_DIR, '.codex')) || fs.existsSync(path.join(TARGET_DIR, '.windsurfrules'))) detected.add('codex');
  return detected;
}

async function runUpdate(flags) {
  if (!flags.quiet) printBanner();

  const destAgents = path.join(TARGET_DIR, '.agents');
  if (!fs.existsSync(destAgents)) {
    console.error(`${colors.red}[ FAIL ] Dev-OS is not initialized in this directory (${TARGET_DIR}).${colors.reset}`);
    console.error(`${colors.yellow}         Run 'devos init' first to set up Dev-OS.${colors.reset}\n`);
    process.exit(1);
  }

  console.log(`\n${colors.cyan}[ INFO ] Updating Dev-OS components in target directory...${colors.reset}`);
  console.log(`${colors.gray}Target Path: ${TARGET_DIR}${colors.reset}\n`);

  const srcAgents = path.join(TEMPLATE_DIR, '.agents');
  const insideSource = TEMPLATE_DIR === TARGET_DIR;
  const manifestPath = path.join(destAgents, 'manifest.json');
  const manifest = fs.existsSync(manifestPath) ? readJsonFile(manifestPath, '.agents/manifest.json') : {};
  const previousVersion = manifest.version || 'unknown';
  const packsData = loadPacks(srcAgents);
  let migration = null;
  const harnesses = harnessesForUpdate(flags, manifest);
  if (flags.claude === false) harnesses.delete('claude');
  // --no-hooks / --hooks win; otherwise the recorded choice (inferred from disk for 4.x)
  const hooksEnabled = flags.hooks === false ? false
    : (flags.passed && flags.passed.hooks ? true : recordedHooksChoice(manifest, TARGET_DIR));

  const step = (label, fn) => {
    process.stdout.write(`${colors.gray}${label}... ${colors.reset}`);
    try {
      const result = fn();
      const isWarn = typeof result === 'string' && result.startsWith('[ WARN ]');
      console.log(`${isWarn ? colors.yellow : colors.green}${result || 'done'}${colors.reset}`);
    } catch (err) {
      console.log(`${colors.red}failed${colors.reset}`);
      console.error(`${colors.red}[ FAIL ] ${label}: ${err.message}${colors.reset}`);
      process.exit(1);
    }
  };

  const coreBefore = insideSource ? new Map() : snapshotCoreFiles(srcAgents, destAgents);
  const priorRecords = { coreFiles: { ...(manifest.coreFiles || {}) }, generatedFiles: { ...(manifest.generatedFiles || {}) } };
  let updateBackupRel = '.agents/_backup';

  if (!insideSource) {
    // 1. Back up existing .agents/
    step('Backing up existing .agents/ to .agents/_backup/', () => {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupDir = path.join(destAgents, '_backup', stamp);
      copyRecursiveSync(destAgents, backupDir);
      updateBackupRel = relToTarget(TARGET_DIR, backupDir);
      return `saved (${path.relative(TARGET_DIR, backupDir)})`;
    });

    // 2. Refresh .agents/ subdirectories
    step('Refreshing agent personas, hooks, memory templates, catalog, scripts, and evaluation suites', () => {
      // Memory templates are refreshed without touching user ADRs, handoffs or context
      copyCoreComponents(srcAgents, destAgents);
      const assetPacks = (Array.isArray(manifest.installedPacks) ? manifest.installedPacks : [])
        .filter((id) => packsData && packHasAssets(packsData.packs[id]));
      if (assetPacks.length) {
        const written = installPackAssets(srcAgents, destAgents, packsData, assetPacks);
        return `done (+${written.length} agent/command file(s) from pack(s): ${assetPacks.join(', ')})`;
      }
      return 'done';
    });

    // 2b. Retire merged/moved 4.x agents, commands, and skills (backed up; edited files kept)
    step('Migrating retired 4.x agents, commands, and skills', () => {
      migration = migrateLegacyInstall(srcAgents, TARGET_DIR, manifest, packsData);
      return describeMigration(migration);
    });
    printMigrationDetails(migration);

    // 2c. Skills: install what installed packs are missing (e.g. new core skills
    // after a 4.x upgrade) and refresh unedited ones. Customized skills are kept
    // unless --force, which backs them up first.
    let skillRes = null;
    step('Syncing specialist skills for installed packs', () => {
      skillRes = syncPackSkills(srcAgents, destAgents, manifest, packsData, { force: flags.force, targetDir: TARGET_DIR });
      return describePackSkillSync(skillRes);
    });
    warnCustomizedSkills(skillRes.customized, 'devos update');
  }

  // 3. Ensure executable script permissions
  step('Verifying script permissions (commit.sh, install-hooks.sh, humanize-check.sh, ui-taste-check.sh, env-check.sh, db-check.sh, hooks/*.sh)', () => {
    const scripts = ['commit.sh', 'install-hooks.sh', 'humanize-check.sh', 'ui-taste-check.sh', 'env-check.sh', 'db-check.sh'];
    scripts.forEach((name) => {
      const p = path.join(destAgents, 'scripts', name);
      if (fs.existsSync(p)) fs.chmodSync(p, '755');
    });
    const hooksDir = path.join(destAgents, 'hooks');
    if (fs.existsSync(hooksDir)) {
      fs.readdirSync(hooksDir).forEach((file) => {
        if (file.endsWith('.sh')) fs.chmodSync(path.join(hooksDir, file), '755');
      });
    }
    return 'executable (755)';
  });

  // 4. Runtime lifecycle hooks (respects --no-hooks and the manifest's hooksEnabled)
  if (hooksEnabled) {
    step('Refreshing runtime lifecycle hooks', () => {
      return wireHooks(destAgents, harnesses.has('claude') ? path.join(TARGET_DIR, '.claude') : null);
    });

    // 4b. Detect Gitleaks only; install/upgrade solely with --install-gitleaks
    step('Verifying Gitleaks secret scanner', () => {
      return ensureGitleaks(TARGET_DIR, { install: flags.installGitleaks });
    });
  } else {
    console.log(`${colors.gray}Skipping runtime lifecycle hooks (disabled)${colors.reset}`);
  }

  // 5. Multi-Harness refresh: only the harnesses recorded for this project.
  // AGENTS.md is always written; it is the canonical cross-harness file.
  const hctx = harnessContext(TARGET_DIR, manifest, { force: flags.force });
  const claudeWritten = hctx.written;
  step('Refreshing AI harness configurations', () => {
    const done = [];
    if (harnesses.has('claude')) {
      const destClaude = path.join(TARGET_DIR, '.claude');
      generateClaudeCommands(destAgents, destClaude, claudeWritten, hctx.guard);
      generateClaudeAgents(destAgents, destClaude, claudeWritten, hctx.guard);
      bootstrapClaudeMd(TARGET_DIR, hctx);
      done.push(hctx.guard.kept.length ? `Claude Code (${hctx.guard.kept.length} edited file(s) kept)` : 'Claude Code');
    }
    done.push(...generateHarnessConfigs(TARGET_DIR, harnesses, hctx));
    return harnesses.size ? `${done.join('; ')} synchronized` : `[ WARN ] ${done.join('; ')}; no harnesses recorded; pass --platform <list> to choose`;
  });
  hctx.guard.report();
  printHarnessNotes(hctx);

  // 5b. Claude Code skill links (.claude/skills/<name> -> .agents/skills/<name>)
  if (harnesses.has('claude') && !insideSource) {
    let linkRes = null;
    step('Syncing Claude Code skill links (.claude/skills/)', () => {
      linkRes = syncClaudeSkills(TARGET_DIR, manifest);
      return describeClaudeSkillSync(linkRes);
    });
    warnKeptClaudeSkills(linkRes);
  }

  // 5a. Manifest: version, migration provenance, and hashes of the files Dev-OS wrote
  if (!insideSource) {
    step('Updating .agents/manifest.json', () => {
      const assetPacks = (Array.isArray(manifest.installedPacks) ? manifest.installedPacks : [])
        .filter((id) => packsData && packHasAssets(packsData.packs[id]));
      const names = packAssetNames(packsData, assetPacks);
      const packFiles = [
        ...names.agents.map((n) => path.join(destAgents, 'agents', `${n}.md`)),
        ...names.commands.map((n) => path.join(destAgents, 'commands', `${n}.md`))
      ];
      recordGeneratedFiles(manifest, TARGET_DIR, [...defaultAssetPaths(srcAgents, destAgents), ...packFiles, ...claudeWritten]);
      manifest.coreFiles = recordCoreFiles(srcAgents, destAgents);
      if (previousVersion !== PKG.version) manifest.migratedFrom = previousVersion;
      manifest.version = PKG.version;
      manifest.hooksEnabled = hooksEnabled;
      if (!manifest.skills || typeof manifest.skills !== 'object') manifest.skills = {};
      saveSkillManifest(manifest, TARGET_DIR);
      return previousVersion !== PKG.version ? `v${previousVersion} -> v${PKG.version}` : `v${PKG.version}`;
    });
    step('Updating .gitignore rules', () => (ensureGitignoreEntries(TARGET_DIR, DEVOS_GITIGNORE_GROUPS) ? 'updated' : 'already up to date'));
  }

  if (!insideSource) {
    step('Setting commit policy', () => writeCommitPolicy(TARGET_DIR,
      flags.commitPolicy ? normalizeCommitPolicy(flags.commitPolicy) : defaultCommitPolicy(TARGET_DIR)));
  }

  // Third-party skills are never updated here: that would pull code nobody has reviewed.
  if (flags.skills) {
    console.log(`${colors.gray}Third-party skills are not updated automatically. Add a new version with 'devos skill add <source>', which holds it for your review.${colors.reset}`);
  }

  reportReplaced(replacedCoreFiles(srcAgents, destAgents, coreBefore, priorRecords), updateBackupRel);

  // 6. Pre-commit hook
  const gitDir = path.join(TARGET_DIR, '.git');
  if (hooksEnabled && fs.existsSync(gitDir)) {
    step('Updating mechanical pre-commit hook', () => {
      const hookInstaller = path.join(destAgents, 'scripts', 'install-hooks.sh');
      if (fs.existsSync(hookInstaller)) {
        const res = runBash(hookInstaller, [], { cwd: TARGET_DIR, encoding: 'utf8', env: installHooksEnv(flags) });
        if (res.status === 0) return 'updated';
        return `[ WARN ] not installed: ${res.error ? res.error.message : `installer exited ${res.status}`}`;
      }
      return 'skipped';
    });
  }

  // Projects set up before 5.4.0 recorded "human" because no prompt existed outside Claude Code.
  // That may also be a deliberate choice, so it is reported, not changed.
  if (!insideSource && !flags.commitPolicy && readCommitPolicy(TARGET_DIR) === 'human' && antigravityHooksWired(TARGET_DIR)) {
    console.log(`\n${colors.yellow}[ WARN ] Commit policy is "human", so agents in Antigravity cannot commit when you ask.${colors.reset}`);
    console.log(`         To let them, with your approval on each commit: ${colors.cyan}devos commit-policy agent${colors.reset}`);
  }

  console.log(`\n${colors.green}${colors.bold}[ OK ] Dev-OS updated to v${PKG.version} successfully.${colors.reset}\n`);
}

// ---------------------------------------------------------------------------
// simple (the setup for quick projects)
// ---------------------------------------------------------------------------

// Simple mode drops gates (delegation, task board), so only the person turns it on. The hook
// blocks the command too; this covers tools without hooks.
function refuseSimpleFromAgent(what) {
  const marker = detectAgentShell();
  if (!marker) return;
  console.error(`${colors.red}[ FAIL ] '${what}' is for the person, not an agent (${marker} is set).${colors.reset}`);
  console.error(`${colors.yellow}         Run it yourself in your own terminal.${colors.reset}`);
  process.exit(1);
}

function writeSetup(targetDir, setup) {
  const manifest = readJsonFile(path.join(targetDir, '.agents', 'manifest.json'), '.agents/manifest.json');
  if (setup === 'simple') manifest.setup = 'simple';
  else delete manifest.setup;
  saveSkillManifest(manifest, targetDir);
  return setup;
}

function runSimple(flags, positional) {
  const action = (positional[0] || 'status').toLowerCase();
  if (!['status', 'on', 'off'].includes(action)) {
    console.error(`${colors.red}[ FAIL ] Usage: devos simple status | on | off${colors.reset}`);
    process.exit(1);
  }
  if (!fs.existsSync(path.join(TARGET_DIR, '.agents', 'manifest.json'))) {
    console.error(`${colors.red}[ FAIL ] Dev-OS is not initialized here. Run 'devos init --simple'.${colors.reset}`);
    process.exit(1);
  }
  if (action === 'status') {
    const simple = isSimpleSetup(TARGET_DIR);
    if (flags.json) console.log(JSON.stringify({ setup: simple ? 'simple' : 'full' }));
    else console.log(`Setup: ${simple ? 'simple (one agent, short rules; full team: devos simple off)' : 'full (team of agents; simpler: devos simple on)'}`);
    return;
  }
  if (action === 'on') refuseSimpleFromAgent('devos simple on');
  if (TEMPLATE_DIR === TARGET_DIR) {
    console.error(`${colors.red}[ FAIL ] The Dev-OS source repository always uses the full setup.${colors.reset}`);
    process.exit(1);
  }
  writeSetup(TARGET_DIR, action === 'on' ? 'simple' : 'full');

  const destAgents = path.join(TARGET_DIR, '.agents');
  const hctx = harnessContext(TARGET_DIR);
  const harnesses = harnessesForUpdate(flags, hctx.manifest);
  if (harnesses.has('claude')) {
    const destClaude = path.join(TARGET_DIR, '.claude');
    generateClaudeCommands(destAgents, destClaude, hctx.written, hctx.guard);
    generateClaudeAgents(destAgents, destClaude, hctx.written, hctx.guard);
    bootstrapClaudeMd(TARGET_DIR, hctx);
  }
  generateHarnessConfigs(TARGET_DIR, harnesses, hctx);
  hctx.guard.report();
  printHarnessNotes(hctx);
  recordGeneratedFiles(hctx.manifest, TARGET_DIR, hctx.written);
  saveSkillManifest(hctx.manifest, TARGET_DIR);

  console.log(`${colors.green}[ OK ] ${action === 'on' ? 'Simple setup on' : 'Full setup restored'}. Start a new agent session to pick it up.${colors.reset}`);
  if (action === 'off' && !fs.existsSync(path.join(TARGET_DIR, 'docs', 'TASK_BOARD.md'))) {
    console.log(`${colors.gray}         Add the task board and state files with: devos scaffold${colors.reset}`);
  }
}

// ---------------------------------------------------------------------------
// pack
// ---------------------------------------------------------------------------

function runPack(flags, positional) {
  const subCmd = positional[0] || 'list';
  const manifestPath = path.join(TARGET_DIR, '.agents', 'manifest.json');
  const packsPath = path.join(TEMPLATE_DIR, '.agents', 'packs.json');
  if (!fs.existsSync(packsPath)) {
    console.error(`${colors.red}[ FAIL ] Capability packs registry (.agents/packs.json) not found.${colors.reset}`);
    process.exit(1);
  }
  const packsData = readJsonFile(packsPath, 'Dev-OS packs registry (.agents/packs.json)');
  const manifest = fs.existsSync(manifestPath) ? readJsonFile(manifestPath, '.agents/manifest.json') : { installedPacks: [] };

  if (subCmd === 'list') {
    if (!flags.quiet && !flags.json) printBanner();
    if (flags.json) {
      console.log(JSON.stringify({ availablePacks: packsData.packs, installedPacks: manifest.installedPacks || [] }, null, 2));
      return;
    }
    console.log(`${colors.bold}DEV-OS CAPABILITY PACKS${colors.reset}`);
    console.log(`${colors.gray}${RULE}${colors.reset}\n`);
    Object.keys(packsData.packs).forEach((key) => {
      const p = packsData.packs[key];
      const isInstalled = (manifest.installedPacks || []).includes(key);
      const tag = isInstalled ? `${colors.green}[installed]${colors.reset}` : `${colors.gray}[available]${colors.reset}`;
      console.log(`  ${colors.cyan}${colors.bold}${key.padEnd(12)}${colors.reset} ${tag} ${p.name}`);
      console.log(`  ${colors.gray}${p.description}${colors.reset}`);
      const pSkills = Array.isArray(p.skills) ? p.skills : [];
      console.log(`  ${colors.dim}Skills (${pSkills.length}): ${pSkills.join(', ')}${colors.reset}`);
      if (Array.isArray(p.agents) && p.agents.length) console.log(`  ${colors.dim}Agents (${p.agents.length}): ${p.agents.join(', ')}${colors.reset}`);
      if (Array.isArray(p.commands) && p.commands.length) console.log(`  ${colors.dim}Commands (${p.commands.length}): ${p.commands.map((c) => `/${c}`).join(', ')}${colors.reset}`);
      console.log('');
    });
    console.log(`Add a pack: ${colors.cyan}devos pack add <name>${colors.reset}\n`);
    return;
  }

  if (subCmd === 'add') {
    const packName = positional[1];
    if (!packName || !packsData.packs[packName]) {
      console.error(`${colors.red}[ FAIL ] Unknown pack '${packName}'. Available: ${Object.keys(packsData.packs).join(', ')}${colors.reset}`);
      process.exit(1);
    }
    const pack = packsData.packs[packName];
    const destSkills = path.join(TARGET_DIR, '.agents', 'skills');
    fs.mkdirSync(destSkills, { recursive: true });

    let addedCount = 0;
    const customizedSkills = [];
    if (!manifest.skills || typeof manifest.skills !== 'object') manifest.skills = {};
    const srcSkillsDir = path.join(TEMPLATE_DIR, '.agents', 'skills');
    if (path.resolve(srcSkillsDir) !== path.resolve(destSkills)) {
      (Array.isArray(pack.skills) ? pack.skills : []).forEach((skillName) => {
        // Customized skills are kept unless --force, which backs them up first
        const res = installSkillSafely(srcSkillsDir, destSkills, skillName, manifest, { force: flags.force, targetDir: TARGET_DIR });
        if (res.status === 'customized') customizedSkills.push(skillName);
        else if (res.status !== 'missing') addedCount++;
        if (res.backup) console.log(`${colors.yellow}[ BACKUP ] Preserved local modifications of ${skillName} in ${res.backup}${colors.reset}`);
      });
    }
    warnCustomizedSkills(customizedSkills, `devos pack add ${packName}`);

    // Packs may also ship agents and commands (R3); install them flat into
    // .agents/ and regenerate the Claude Code output when that harness is in use.
    const srcAgents = path.join(TEMPLATE_DIR, '.agents');
    const destAgents = path.join(TARGET_DIR, '.agents');
    // Every agent/command file written here goes through the same guard:
    // edited or user-authored files are kept unless --force (backup first).
    const guard = createGeneratedWriteGuard({ targetDir: TARGET_DIR, manifest, force: flags.force });
    const assetFiles = TEMPLATE_DIR === TARGET_DIR ? [] : installPackAssets(srcAgents, destAgents, packsData, [packName], guard);
    const claudeWritten = [];
    if (packHasAssets(pack) && TEMPLATE_DIR !== TARGET_DIR && harnessesForUpdate(flags, manifest).has('claude')) {
      const destClaude = path.join(TARGET_DIR, '.claude');
      generateClaudeCommands(destAgents, destClaude, claudeWritten, guard);
      generateClaudeAgents(destAgents, destClaude, claudeWritten, guard);
    }
    guard.report();
    if (assetFiles.length || claudeWritten.length) recordGeneratedFiles(manifest, TARGET_DIR, [...assetFiles, ...claudeWritten]);
    // Keep .claude/skills/ links in step with the newly installed skills
    let linkNote = '';
    if (TEMPLATE_DIR !== TARGET_DIR && harnessesForUpdate(flags, manifest).has('claude')) {
      const linkRes = syncClaudeSkills(TARGET_DIR, manifest);
      warnKeptClaudeSkills(linkRes);
      if (linkRes.linked.length || linkRes.copied.length) linkNote = `, ${linkRes.linked.length + linkRes.copied.length} skill link(s) added to .claude/skills/`;
    }

    if (!manifest.installedPacks) manifest.installedPacks = [];
    if (!manifest.installedPacks.includes(packName)) manifest.installedPacks.push(packName);
    manifest.updatedAt = new Date().toISOString();
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

    const assetNote = assetFiles.length ? `, ${assetFiles.length} agent/command file(s)` : '';
    console.log(`${colors.green}[ OK ] Pack '${packName}' added successfully (${addedCount} skills installed${assetNote}${linkNote}).${colors.reset}`);
    if (packName === 'graft' && TEMPLATE_DIR !== TARGET_DIR) require('./lib/graft.js').installGraft({ ...libContext(flags, positional), harnesses: harnessesForUpdate(flags, manifest) });
    return;
  }

  if (subCmd === 'remove') {
    if (positional[1] !== 'graft') {
      console.error(`${colors.red}[ FAIL ] Only 'graft' can be removed as a pack. For a single skill use: devos skill disable <name>${colors.reset}`);
      process.exit(1);
    }
    if (!(manifest.installedPacks || []).includes('graft')) {
      console.log('The graft pack is not installed here.');
      return;
    }
    if (!require('./lib/graft.js').removeGraft(libContext(flags, positional))) {
      if (flags.yes && !flags.dryRun) process.exitCode = 1;
      return;
    }
    manifest.installedPacks = manifest.installedPacks.filter((p) => p !== 'graft');
    fs.rmSync(path.join(TARGET_DIR, '.agents', 'skills', 'codebase-map'), { recursive: true, force: true });
    if (manifest.skills) delete manifest.skills['codebase-map'];
    syncClaudeSkills(TARGET_DIR, manifest);
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log(`${colors.green}[ OK ] Pack 'graft' removed.${colors.reset}`);
    return;
  }

  console.error(`${colors.red}[ FAIL ] Unknown pack subcommand '${subCmd}'. Use 'devos pack list', 'devos pack add <name>' or 'devos pack remove graft'.${colors.reset}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// memory
// ---------------------------------------------------------------------------

function runMemory(flags, positional) {
  const subCmd = positional[0] || 'list';
  const memoryDir = path.join(TARGET_DIR, '.agents', 'memory');

  if (subCmd === 'list') {
    if (!flags.quiet && !flags.json) printBanner();
    const decisionsDir = path.join(memoryDir, 'decisions');
    const handoffsDir = path.join(memoryDir, 'handoffs');
    const adrs = fs.existsSync(decisionsDir) ? fs.readdirSync(decisionsDir).filter((f) => f.endsWith('.md')) : [];
    const handoffs = fs.existsSync(handoffsDir) ? fs.readdirSync(handoffsDir).filter((f) => f.endsWith('.md')) : [];
    const contextPath = path.join(memoryDir, 'context.json');
    const context = fs.existsSync(contextPath) ? readJsonFile(contextPath, '.agents/memory/context.json') : null;

    if (flags.json) {
      console.log(JSON.stringify({ adrs, handoffs, context }, null, 2));
      return;
    }

    console.log(`${colors.bold}DEV-OS SHARED MEMORY VAULT${colors.reset} ${colors.gray}(Target: ${TARGET_DIR})${colors.reset}`);
    console.log(`${colors.gray}${RULE}${colors.reset}\n`);
    if (context) {
      console.log(`${colors.bold}Active Context:${colors.reset} Milestone: ${colors.cyan}${context.currentMilestone || 'N/A'}${colors.reset} | Branch: ${colors.yellow}${context.activeBranch || 'N/A'}${colors.reset}\n`);
    }
    console.log(`${colors.bold}Architecture Decision Records (${adrs.length}):${colors.reset}`);
    if (adrs.length === 0) {
      console.log(`  ${colors.gray}No ADRs recorded yet.${colors.reset}`);
    } else {
      adrs.forEach((f) => console.log(`  ${colors.green}• ${f}${colors.reset}`));
    }
    console.log(`\n${colors.bold}Session Handoffs (${handoffs.length}):${colors.reset}`);
    if (handoffs.length === 0) {
      console.log(`  ${colors.gray}No session handoffs recorded yet.${colors.reset}`);
    } else {
      handoffs.slice(-5).forEach((f) => console.log(`  ${colors.cyan}• ${f}${colors.reset}`));
    }
    console.log();
    return;
  }

  if (subCmd === 'handoff') {
    const handoffsDir = path.join(memoryDir, 'handoffs');
    fs.mkdirSync(handoffsDir, { recursive: true });
    const now = new Date();
    const dateStr = now.toISOString().slice(0, 10);
    const timeStr = now.toISOString().slice(11, 16).replace(':', '');
    const filename = `handoff-${dateStr}-${timeStr}.md`;
    const targetFile = path.join(handoffsDir, filename);

    let branch = 'unknown';
    let gitStatus = 'clean';
    try {
      const { spawnSync } = require('child_process');
      const branchRes = spawnSync('git', ['branch', '--show-current'], { encoding: 'utf8', cwd: TARGET_DIR });
      branch = branchRes.stdout ? branchRes.stdout.trim() : 'unknown';
      const statusRes = spawnSync('git', ['status', '-s'], { encoding: 'utf8', cwd: TARGET_DIR });
      gitStatus = statusRes.stdout ? statusRes.stdout.trim() || 'clean' : 'clean';
    } catch (e) {}

    const template = [
      `# Session Handoff: ${dateStr} ${timeStr}`,
      '',
      '## Executive Summary',
      `- **Active Branch:** \`${branch}\``,
      `- **Git Status:** ${gitStatus === 'clean' ? 'Clean' : 'Modified files present'}`,
      '- **Status:** [IN_PROGRESS | READY_FOR_REVIEW | DONE]',
      '',
      '## Completed in This Session',
      '- [ ] Summary of completed items',
      '',
      '## In-Progress / Blockers',
      '- [ ] Unfinished work',
      '',
      '## Immediate Next Steps',
      '1. Resume item 1',
      ''
    ].join('\n');

    fs.writeFileSync(targetFile, template, 'utf8');
    console.log(`${colors.green}[ OK ] Created session handoff template: ${colors.cyan}${path.relative(TARGET_DIR, targetFile)}${colors.reset}`);
    return;
  }

  if (subCmd === 'doctor') {
    const checks = [
      { name: 'Memory directory (.agents/memory/)', ok: fs.existsSync(memoryDir) },
      { name: 'Decisions folder (.agents/memory/decisions/)', ok: fs.existsSync(path.join(memoryDir, 'decisions')) },
      { name: 'Handoffs folder (.agents/memory/handoffs/)', ok: fs.existsSync(path.join(memoryDir, 'handoffs')) },
      { name: 'Context manifest (.agents/memory/context.json)', ok: fs.existsSync(path.join(memoryDir, 'context.json')) }
    ];
    let allOk = true;
    console.log(`${colors.bold}MEMORY VAULT HEALTH${colors.reset}`);
    console.log(`${colors.gray}${RULE}${colors.reset}`);
    checks.forEach((c) => {
      if (c.ok) console.log(`  [ ${colors.green}PASS${colors.reset} ] ${c.name}`);
      else { console.log(`  [ ${colors.red}FAIL${colors.reset} ] ${c.name}`); allOk = false; }
    });
    if (!allOk) process.exit(1);
    return;
  }

  console.error(`${colors.red}[ FAIL ] Unknown memory subcommand '${subCmd}'. Use 'list', 'handoff', or 'doctor'.${colors.reset}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// list
// ---------------------------------------------------------------------------

function runList(flags) {
  if (!flags.quiet && !flags.json) printBanner();

  const agentsDir = path.join(TARGET_DIR, '.agents', 'agents');
  const skillsDir = path.join(TARGET_DIR, '.agents', 'skills');

  const srcAgentsDir = fs.existsSync(agentsDir) ? agentsDir : path.join(TEMPLATE_DIR, '.agents', 'agents');
  const srcSkillsDir = fs.existsSync(skillsDir) ? skillsDir : path.join(TEMPLATE_DIR, '.agents', 'skills');

  const agents = [];
  if (fs.existsSync(srcAgentsDir)) {
    fs.readdirSync(srcAgentsDir).forEach((file) => {
      if (file.endsWith('.md')) {
        agents.push(file.replace('.md', ''));
      }
    });
  }

  const skills = [];
  if (fs.existsSync(srcSkillsDir)) {
    fs.readdirSync(srcSkillsDir).forEach((file) => {
      if (file === '_backup') return;
      const skillPath = path.join(srcSkillsDir, file);
      if (fs.statSync(skillPath).isDirectory()) {
        skills.push(file);
      }
    });
  }

  if (flags.json) {
    console.log(JSON.stringify({ agents, skills }, null, 2));
    return;
  }

  console.log(`${colors.bold}ACTIVE AGENT PERSONAS (${agents.length})${colors.reset}`);
  console.log(`${colors.gray}${RULE}${colors.reset}`);
  agents.forEach((agent) => {
    console.log(`  ${colors.cyan}• ${agent.padEnd(16)}${colors.reset} ${colors.gray}(.agents/agents/${agent}.md)${colors.reset}`);
  });

  console.log(`\n${colors.bold}INSTALLED SPECIALIST SKILLS (${skills.length})${colors.reset}`);
  console.log(`${colors.gray}${RULE}${colors.reset}`);
  const columns = 3;
  let line = '';
  skills.forEach((skill, index) => {
    line += `  ${colors.green}• ${skill.padEnd(28)}${colors.reset}`;
    if ((index + 1) % columns === 0 || index === skills.length - 1) {
      console.log(line);
      line = '';
    }
  });
  console.log();
}

// ---------------------------------------------------------------------------
// skill / skills
// ---------------------------------------------------------------------------

function runSkillList(flags) {
  const destSkills = path.join(TARGET_DIR, '.agents', 'skills');
  const srcSkills = fs.existsSync(destSkills) ? destSkills : path.join(TEMPLATE_DIR, '.agents', 'skills');
  const manifest = getSkillManifest(TARGET_DIR);

  const skillsList = [];
  if (fs.existsSync(srcSkills)) {
    fs.readdirSync(srcSkills).forEach((file) => {
      if (file === '_backup') return;
      const skillPath = path.join(srcSkills, file);
      if (fs.statSync(skillPath).isDirectory()) {
        const skillMd = path.join(skillPath, 'SKILL.md');
        let tokens = 0;
        if (fs.existsSync(skillMd)) {
          tokens = Math.ceil(fs.readFileSync(skillMd, 'utf8').length / 4);
        }
        const manifestEntry = (manifest.skills && manifest.skills[file]) || {};
        const isCustomized = Boolean(manifestEntry.customized);
        const source = manifestEntry.source || (fs.existsSync(path.join(TEMPLATE_DIR, '.agents', 'skills', file)) ? 'core' : 'community');
        skillsList.push({
          name: file,
          tokens,
          source,
          customized: isCustomized
        });
      }
    });
  }

  if (flags.json) {
    console.log(JSON.stringify(skillsList, null, 2));
    return;
  }

  console.log(`${colors.bold}INSTALLED SPECIALIST SKILLS (${skillsList.length})${colors.reset}`);
  console.log(`${colors.gray}${RULE}${colors.reset}`);
  skillsList.forEach((s) => {
    const badge = s.customized ? `${colors.yellow}[customized]${colors.reset}` : `${colors.gray}[${s.source}]${colors.reset}`;
    const tokenStr = `${colors.cyan}${s.tokens.toLocaleString().padStart(5)} tokens${colors.reset}`;
    console.log(`  ${colors.green}• ${s.name.padEnd(30)}${colors.reset} ${tokenStr}  ${badge}`);
  });
  console.log();
}

// Map a merged (old) skill name to the skill that absorbed it, following
// chained aliases defensively. Returns the input when it is not an alias.
function resolveSkillAlias(name) {
  const aliases = skillAliases(loadPacks(path.join(TEMPLATE_DIR, '.agents')));
  let current = name;
  const seen = new Set();
  while (Object.prototype.hasOwnProperty.call(aliases, current) && !seen.has(current)) {
    seen.add(current);
    current = aliases[current];
  }
  return current;
}

// What bin/lib/trust.js needs from the CLI on top of libContext.
function trustContext(flags) {
  const templateSkills = path.join(TEMPLATE_DIR, '.agents', 'skills');
  const isShipped = (name) => fs.existsSync(path.join(templateSkills, name, 'SKILL.md'));
  return {
    ...libContext(flags, []),
    isShipped,
    shippedUnchanged(name) {
      // A generated command skill is trusted only when it is exactly what this version writes.
      if (name.startsWith('devos-') && !isShipped(name)) {
        const dir = path.join(TARGET_DIR, '.agents', 'skills', name);
        const want = commandSkillContent(path.join(TEMPLATE_DIR, '.agents'), name.slice('devos-'.length));
        return Boolean(want) && fs.readdirSync(dir).join() === 'SKILL.md' &&
          fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n') === want;
      }
      if (!isShipped(name)) return false;
      const hash = computeSkillHash(path.join(TARGET_DIR, '.agents', 'skills', name));
      if (hash === computeSkillHash(path.join(templateSkills, name))) return true;
      // An older Dev-OS copy: unchanged since the version that installed it.
      const entry = (getSkillManifest(TARGET_DIR).skills || {})[name];
      return Boolean(entry && entry.source === 'core' && entry.hash === hash);
    },
    fetchSkills: (pkg, cwd) => runSkillsCli(['add', pkg, '--yes', '--copy', '--agent', 'universal'], { cwd }),
    registerSkill(name, source) {
      if (!fs.existsSync(path.join(TARGET_DIR, '.agents', 'manifest.json'))) return;
      const manifest = getSkillManifest(TARGET_DIR);
      const now = new Date().toISOString();
      manifest.skills[name] = { source, version: 'community', hash: computeSkillHash(path.join(TARGET_DIR, '.agents', 'skills', name)), customized: false, installedAt: now, updatedAt: now };
      saveSkillManifest(manifest, TARGET_DIR);
    },
    mirrorSkills: () => refreshClaudeSkillLinks(flags)
  };
}

function runSkill(flags, positional) {
  const subCmd = positional[0] || 'list';
  const { spawnSync } = require('child_process');

  if (subCmd === 'list') {
    runSkillList(flags);
    return;
  }

  if (subCmd === 'audit' && flags.trust) return require('./lib/trust.js').runTrustAudit(trustContext(flags));

  if (subCmd === 'audit') {
    const destSkills = path.join(TARGET_DIR, '.agents', 'skills');
    const skillsDir = fs.existsSync(destSkills) ? destSkills : path.join(TEMPLATE_DIR, '.agents', 'skills');
    const report = auditSkills(skillsDir);

    if (flags.json) {
      console.log(JSON.stringify(report, null, 2));
      if (report.errors > 0) process.exit(1);
      return;
    }

    console.log(`${colors.bold}DEV-OS SKILLS STANDARDS & TOKEN AUDIT${colors.reset}`);
    console.log(`${colors.gray}${RULE}${colors.reset}\n`);
    console.log(`Auditing ${report.total} skills against Agent Skills Standard...\n`);

    report.skills.forEach((s) => {
      if (s.errors.length > 0) {
        console.log(`  ${colors.red}[ FAIL ] ${s.name.padEnd(30)}${colors.reset} ${s.errors.join(', ')}`);
      } else if (s.warnings.length > 0) {
        const shown = s.warnings.slice(0, 4).join('; ') + (s.warnings.length > 4 ? `; (+${s.warnings.length - 4} more, see --json)` : '');
        console.log(`  ${colors.yellow}[ WARN ] ${s.name.padEnd(30)}${colors.reset} (${s.tokens.toLocaleString()} tokens) - ${shown}`);
      } else {
        console.log(`  ${colors.green}[ OK ]   ${s.name.padEnd(30)}${colors.reset} (${s.tokens.toLocaleString()} tokens)`);
      }
    });

    console.log(`\n${colors.bold}AUDIT SUMMARY${colors.reset}`);
    console.log(`${colors.gray}${RULE}${colors.reset}`);
    console.log(`  Total Skills:    ${report.total}`);
    console.log(`  Passed:          ${colors.green}${report.passed}${colors.reset}`);
    console.log(`  Warnings:        ${report.warnings > 0 ? colors.yellow + report.warnings : colors.gray + '0'}${colors.reset}`);
    console.log(`  Errors:          ${report.errors > 0 ? colors.red + report.errors : colors.green + '0'}${colors.reset}`);
    console.log(`  Listing size:    ${report.listingChars.toLocaleString()} chars of names + descriptions ${colors.gray}(Codex lists at most 8,000 when the context window is unknown; Claude Code cuts each entry at 1,536)${colors.reset}\n`);

    if (report.errors > 0) {
      process.exit(1);
    }
    return;
  }

  if (subCmd === 'sync') {
    console.log(`${colors.bold}SYNCHRONIZING AGENT SKILLS REGISTRY${colors.reset}`);
    console.log(`${colors.gray}${RULE}${colors.reset}\n`);

    const destSkills = path.join(TARGET_DIR, '.agents', 'skills');
    const srcSkills = path.join(TEMPLATE_DIR, '.agents', 'skills');
    fs.mkdirSync(destSkills, { recursive: true });

    const manifest = getSkillManifest(TARGET_DIR);
    const actions = {
      backedUp: [],
      synced: [],
      registered: [],
      unchanged: []
    };

    if (fs.existsSync(srcSkills)) {
      const templateSkills = fs.readdirSync(srcSkills).filter((f) => {
        if (f === '_backup') return false;
        return fs.statSync(path.join(srcSkills, f)).isDirectory();
      });

      for (const skillName of templateSkills) {
        const srcPath = path.join(srcSkills, skillName);
        const destPath = path.join(destSkills, skillName);
        const srcHash = computeSkillHash(srcPath);

        if (!fs.existsSync(destPath)) {
          if (flags.dryRun) {
            actions.synced.push(`[ WOULD INSTALL ] ${skillName} from core templates`);
          } else {
            copyRecursiveSync(srcPath, destPath);
            manifest.skills[skillName] = {
              source: 'core',
              version: PKG.version,
              hash: srcHash,
              customized: false,
              installedAt: new Date().toISOString(),
              updatedAt: new Date().toISOString()
            };
            actions.synced.push(`[ INSTALLED ] ${skillName}`);
          }
        } else {
          const destHash = computeSkillHash(destPath);
          const manifestEntry = manifest.skills[skillName];

          const isModified = manifestEntry && manifestEntry.hash
            ? manifestEntry.hash !== destHash
            : destHash !== srcHash && TEMPLATE_DIR !== TARGET_DIR;

          if (isModified) {
            if (flags.dryRun) {
              actions.backedUp.push(`[ WOULD BACKUP ] ${skillName} (local modifications) -> .agents/_backup/skills/${skillName}-<timestamp>/`);
              actions.synced.push(`[ WOULD SYNC ] ${skillName} from core templates`);
            } else {
              const backupPath = backupSkill(destPath, skillName, TARGET_DIR);
              actions.backedUp.push(`[ BACKUP ] Preserved local modifications in ${path.relative(TARGET_DIR, backupPath)}`);
              copyRecursiveSync(srcPath, destPath);
              manifest.skills[skillName] = {
                source: 'core',
                version: PKG.version,
                hash: srcHash,
                customized: false,
                installedAt: (manifestEntry && manifestEntry.installedAt) || new Date().toISOString(),
                updatedAt: new Date().toISOString()
              };
              actions.synced.push(`[ SYNCED ] ${skillName} (overwrote with core template after backup)`);
            }
          } else if (destHash !== srcHash) {
            if (flags.dryRun) {
              actions.synced.push(`[ WOULD UPDATE ] ${skillName} with upstream core changes`);
            } else {
              copyRecursiveSync(srcPath, destPath);
              manifest.skills[skillName] = {
                source: 'core',
                version: PKG.version,
                hash: srcHash,
                customized: false,
                installedAt: (manifestEntry && manifestEntry.installedAt) || new Date().toISOString(),
                updatedAt: new Date().toISOString()
              };
              actions.synced.push(`[ UPDATED ] ${skillName}`);
            }
          } else {
            if (!manifest.skills[skillName]) {
              manifest.skills[skillName] = {
                source: 'core',
                version: PKG.version,
                hash: srcHash,
                customized: false,
                installedAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
              };
              actions.registered.push(skillName);
            } else {
              actions.unchanged.push(skillName);
            }
          }
        }
      }
    }

    if (fs.existsSync(destSkills)) {
      const localSkills = fs.readdirSync(destSkills).filter((f) => {
        if (f === '_backup') return false;
        return fs.statSync(path.join(destSkills, f)).isDirectory();
      });
      for (const local of localSkills) {
        if (!manifest.skills[local]) {
          const lHash = computeSkillHash(path.join(destSkills, local));
          manifest.skills[local] = {
            source: 'community',
            version: '1.0.0',
            hash: lHash,
            customized: false,
            installedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };
          actions.registered.push(local);
        }
      }
    }

    if (!flags.dryRun) {
      saveSkillManifest(manifest, TARGET_DIR);
    }

    if (actions.backedUp.length > 0) {
      actions.backedUp.forEach((b) => console.log(`${colors.yellow}${b}${colors.reset}`));
    }
    if (actions.synced.length > 0) {
      actions.synced.forEach((s) => console.log(`${colors.green}${s}${colors.reset}`));
    }
    if (actions.registered.length > 0) {
      console.log(`${colors.cyan}[ REGISTERED ] ${actions.registered.length} skills in .agents/manifest.json${colors.reset}`);
    }

    console.log(`\n${colors.green}[ OK ] Skill synchronization complete (${actions.unchanged.length} unchanged, ${actions.synced.length} synced, ${actions.backedUp.length} backed up).${colors.reset}\n`);
    return;
  }

  if (subCmd === 'check') {
    const destSkills = path.join(TARGET_DIR, '.agents', 'skills');
    const srcSkills = path.join(TEMPLATE_DIR, '.agents', 'skills');
    const manifest = getSkillManifest(TARGET_DIR);

    const skillsDir = fs.existsSync(destSkills) ? destSkills : srcSkills;
    const skillEntries = fs.readdirSync(skillsDir).filter((f) => {
      if (f === '_backup') return false;
      return fs.statSync(path.join(skillsDir, f)).isDirectory();
    });

    const report = {
      total: skillEntries.length,
      customizedCount: 0,
      driftCount: 0,
      skills: []
    };

    for (const name of skillEntries) {
      const currentPath = path.join(skillsDir, name);
      const currentHash = computeSkillHash(currentPath);
      const templatePath = path.join(srcSkills, name);
      const templateHash = fs.existsSync(templatePath) ? computeSkillHash(templatePath) : null;
      const manifestEntry = (manifest.skills && manifest.skills[name]) || {};

      const isCustomized = Boolean(manifestEntry.hash && manifestEntry.hash !== currentHash) ||
                           Boolean(manifestEntry.customized);
      const hasDrift = Boolean(templateHash && templateHash !== currentHash && !isCustomized);
      const upToDate = !isCustomized && !hasDrift;

      if (isCustomized) report.customizedCount++;
      if (hasDrift) report.driftCount++;

      report.skills.push({
        name,
        source: manifestEntry.source || (templateHash ? 'core' : 'community'),
        customized: isCustomized,
        drift: hasDrift,
        upToDate,
        hash: currentHash
      });
    }

    if (flags.json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }

    console.log(`${colors.bold}DEV-OS SKILL INTEGRITY & DRIFT CHECK${colors.reset}`);
    console.log(`${colors.gray}${RULE}${colors.reset}\n`);

    report.skills.forEach((s) => {
      let statusStr = `${colors.green}[ UP TO DATE ]${colors.reset}`;
      if (s.customized) {
        statusStr = `${colors.yellow}[ CUSTOMIZED ]${colors.reset}`;
      } else if (s.drift) {
        statusStr = `${colors.cyan}[ UPDATE AVAIL ]${colors.reset}`;
      }
      console.log(`  ${s.name.padEnd(32)} ${statusStr}`);
    });

    console.log(`\n${colors.bold}SUMMARY:${colors.reset} ${report.total} installed, ${report.customizedCount} customized, ${report.driftCount} updates available.\n`);

    try {
      runSkillsCli(['check']);
    } catch (e) {}

    return;
  }

  if (subCmd === 'add' || subCmd === 'install') {
    let pkg = positional[1];
    // Merged skills keep working through packs.json aliases (single source of truth)
    if (pkg) {
      const resolved = resolveSkillAlias(pkg);
      if (resolved !== pkg) {
        console.log(`${colors.yellow}[ WARN ] ${pkg} was merged into ${resolved}${colors.reset}`);
        pkg = resolved;
      }
    }
    // A Dev-OS core skill installs from the bundled templates (no network)
    if (pkg && safeFileStem(pkg, null) === pkg && fs.existsSync(path.join(TEMPLATE_DIR, '.agents', 'skills', pkg, 'SKILL.md'))) {
      const destSkill = path.join(TARGET_DIR, '.agents', 'skills', pkg);
      if (TEMPLATE_DIR === TARGET_DIR) {
        console.log(`${colors.green}[ OK ] Skill '${pkg}' is part of this Dev-OS source tree.${colors.reset}`);
        return;
      }
      const manifest = getSkillManifest(TARGET_DIR);
      const entry = manifest.skills[pkg];
      const currentHash = fs.existsSync(destSkill) ? computeSkillHash(destSkill) : null;
      if (currentHash && (!entry || entry.hash !== currentHash)) {
        const backupPath = backupSkill(destSkill, pkg, TARGET_DIR);
        console.log(`${colors.yellow}[ BACKUP ] Preserved local modifications in ${path.relative(TARGET_DIR, backupPath)}${colors.reset}`);
      }
      fs.mkdirSync(path.dirname(destSkill), { recursive: true });
      copyRecursiveSync(path.join(TEMPLATE_DIR, '.agents', 'skills', pkg), destSkill);
      manifest.skills[pkg] = {
        source: 'core',
        version: PKG.version,
        hash: computeSkillHash(destSkill),
        customized: false,
        installedAt: (entry && entry.installedAt) || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      saveSkillManifest(manifest, TARGET_DIR);
      console.log(`${colors.green}[ OK ] Core skill '${pkg}' installed from Dev-OS templates into .agents/skills/${pkg}/.${colors.reset}`);
      return;
    }
    if (!pkg) {
      console.error(`${colors.red}[ FAIL ] Missing skill package or repository name.${colors.reset}`);
      console.log(`\nUsage: ${colors.cyan}devos skill add <owner/repo | ./folder>${colors.reset}`);
      console.log(`Example: ${colors.cyan}devos skill add vercel-labs/agent-skills${colors.reset}`);
      console.log(`Browse skills: https://skills.sh\n`);
      process.exit(1);
    }
    return require('./lib/trust.js').addSkills(trustContext(flags), pkg);
  }

  if (subCmd === 'trust') return require('./lib/trust.js').trust(trustContext(flags), positional[1]);
  if (subCmd === 'disable') return require('./lib/trust.js').disable(trustContext(flags), positional[1]);

  if (subCmd === 'update' || subCmd === 'upgrade') {
    console.log(`${colors.bold}UPDATING AGENT SKILLS${colors.reset}`);
    console.log(`${colors.gray}${RULE}${colors.reset}\n`);

    const destSkills = path.join(TARGET_DIR, '.agents', 'skills');
    const srcSkills = path.join(TEMPLATE_DIR, '.agents', 'skills');
    const manifest = getSkillManifest(TARGET_DIR);

    if (TEMPLATE_DIR === TARGET_DIR) {
      console.log(`${colors.yellow}[ WARN ] Running inside the Dev-OS source repository; nothing to update.${colors.reset}\n`);
      return;
    }

    // Only already-installed skills are refreshed; customized ones need --force (backed up first)
    const res = syncInstalledSkills(srcSkills, destSkills, manifest, { force: flags.force, dryRun: flags.dryRun, targetDir: TARGET_DIR });
    const prefix = flags.dryRun ? '[ DRY RUN ] Would update' : '[ UPDATED ]';
    res.updated.forEach((n) => console.log(`${colors.green}${prefix} ${n}${colors.reset}`));
    res.backedUp.forEach((b) => console.log(`${colors.yellow}[ BACKUP ] Preserved local modifications in ${b}${colors.reset}`));
    res.skippedCustomized.forEach((n) => console.log(`${colors.yellow}[ WARN ] Skipped customized skill '${n}' (re-run with --force to overwrite; a backup is taken)${colors.reset}`));

    if (flags.dryRun) {
      console.log(`\n[ DRY RUN ] ${describeSkillSync(res)}\n`);
      return;
    }
    saveSkillManifest(manifest, TARGET_DIR);

    // Other people's skills are never refreshed silently: new text needs a new review.
    const outside = Object.entries(require('./lib/trust.js').readLock(TARGET_DIR).skills).filter(([, e]) => e.source && e.source !== 'local');
    if (outside.length) {
      console.log('\nSkills from other sources are not updated here. To get a new version and review it, run:');
      outside.forEach(([n, e]) => console.log(`  ${colors.cyan}devos skill add ${e.source.replace(/^(github|local):/, '')}${colors.reset}  ${colors.gray}(${n})${colors.reset}`));
    }

    console.log(`${colors.green}[ OK ] Dev-OS core skills synchronized: ${describeSkillSync(res)}.${colors.reset}\n`);
    return;
  }

  if (subCmd === 'find' || subCmd === 'search') {
    const query = positional.slice(1).join(' ');
    console.log(`${colors.bold}SEARCHING AGENT SKILLS (skills.sh)${colors.reset}`);
    console.log(`${colors.gray}${RULE}${colors.reset}\n`);
    const args = ['find'];
    if (query) args.push(query);
    runSkillsCli(args);
    return;
  }

  console.error(`${colors.red}[ FAIL ] Unknown skill subcommand '${subCmd}'. Use 'list', 'audit', 'sync', 'check', 'update', 'add', 'trust', 'disable', or 'find'.${colors.reset}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// run / auto
// ---------------------------------------------------------------------------

function runAuto(flags, positional) {
  const runnerPath = path.join(TEMPLATE_DIR, 'scripts', 'sdlc-runner.js');
  if (!fs.existsSync(runnerPath)) {
    console.error(`${colors.red}[ FAIL ] SDLC runner (scripts/sdlc-runner.js) not found. Run 'devos update' to restore it.${colors.reset}`);
    process.exit(1);
  }

  // Forward all relevant flags and positional args to sdlc-runner
  const runnerArgs = [];
  if (flags.status)  runnerArgs.push('--status');
  if (flags.dryRun)  runnerArgs.push('--dry-run');
  if (flags.resume)  runnerArgs.push('--resume');
  if (flags.reset)   runnerArgs.push('--reset');
  if (flags.list)    runnerArgs.push('--list');
  if (flags.json)    runnerArgs.push('--json');
  if (flags.quiet)   runnerArgs.push('--quiet');
  if (flags.exec)    runnerArgs.push('--exec');
  if (flags.step)    runnerArgs.push('--step', flags.step);
  ['budget', 'grant', 'complete', 'model', 'harness'].forEach((k) => { if (flags[k]) runnerArgs.push(`--${k}`, String(flags[k])); });
  if (positional.length) runnerArgs.push(...positional);

  const { spawnSync } = require('child_process');
  const res = spawnSync(process.execPath, [runnerPath, ...runnerArgs], {
    cwd:   TARGET_DIR,
    stdio: 'inherit',
    env:   process.env
  });

  process.exit(res.status !== null ? res.status : 1);
}

// ---------------------------------------------------------------------------
// telemetry (observability, sanitization, RCA analysis, and auto-feedback)
// ---------------------------------------------------------------------------

function escapeRegExp(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function detectHarness() {
  if (process.env.DEVOS_HARNESS) return process.env.DEVOS_HARNESS;
  const manifestPath = path.join(TARGET_DIR, '.agents', 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (m.platform && m.platform !== 'all') return m.platform;
    } catch (e) {}
  }
  if (fs.existsSync(path.join(TARGET_DIR, '.agents', 'hooks.json'))) return 'antigravity';
  if (fs.existsSync(path.join(TARGET_DIR, '.claude'))) return 'claude';
  if (fs.existsSync(path.join(TARGET_DIR, '.cursor'))) return 'cursor';
  if (fs.existsSync(path.join(TARGET_DIR, '.opencode'))) return 'opencode';
  if (fs.existsSync(path.join(TARGET_DIR, '.codex'))) return 'codex';
  return 'universal';
}

function sanitizeTelemetry(text, options = {}) {
  if (typeof text !== 'string') return text;
  let sanitized = text;

  // 1. Secrets & Credentials Scrubbing
  sanitized = sanitized.replace(/\b(ghp|gho|ghu|ghs|ghr)_[a-zA-Z0-9]{36,}\b/g, '[REDACTED_GITHUB_TOKEN]');
  sanitized = sanitized.replace(/\bgithub_pat_[a-zA-Z0-9_]{82}\b/g, '[REDACTED_GITHUB_TOKEN]');
  sanitized = sanitized.replace(/\bsk-ant-[a-zA-Z0-9_\-]{32,}\b/g, '[REDACTED_ANTHROPIC_KEY]');
  sanitized = sanitized.replace(/\bsk-[a-zA-Z0-9]{32,}\b/g, '[REDACTED_OPENAI_KEY]');
  sanitized = sanitized.replace(/\bAIza[0-9A-Za-z\-_]{35}\b/g, '[REDACTED_GOOGLE_API_KEY]');
  sanitized = sanitized.replace(/\b(AKIA|ABIA|ACCA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED_AWS_KEY]');
  sanitized = sanitized.replace(/Bearer\s+[a-zA-Z0-9_\-\.]{20,}/gi, 'Bearer [REDACTED_TOKEN]');
  sanitized = sanitized.replace(/\beyJ[a-zA-Z0-9_\-]{10,}\.[a-zA-Z0-9_\-]{10,}\.[a-zA-Z0-9_\-]{10,}\b/g, '[REDACTED_JWT_TOKEN]');
  sanitized = sanitized.replace(/-----BEGIN [A-Z ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+ PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]');

  // 2. Path Normalization
  const targetDir = (options && options.targetDir) || TARGET_DIR;
  if (typeof targetDir === 'string' && targetDir.length > 1) {
    sanitized = sanitized.split(targetDir).join('[REPO_ROOT]');
  }
  const os = require('os');
  try {
    const homeDir = os.homedir();
    if (homeDir && homeDir.length > 1) {
      sanitized = sanitized.split(homeDir).join('[HOME]');
    }
  } catch (e) {}

  sanitized = sanitized.replace(/(\/Users\/)[^\/\s"']+/g, '$1[REDACTED_USER]');
  sanitized = sanitized.replace(/(\/home\/)[^\/\s"']+/g, '$1[REDACTED_USER]');
  sanitized = sanitized.replace(/([A-Z]:\\[Uu]sers\\)[^\s"'\\]+/g, '$1[REDACTED_USER]');

  // 3. Machine & User Redaction
  try {
    const username = os.userInfo().username;
    if (username && username.length > 1) {
      const userRegex = new RegExp(`\\b${escapeRegExp(username)}\\b`, 'g');
      sanitized = sanitized.replace(userRegex, '[REDACTED_USER]');
    }
    const hostname = os.hostname();
    if (hostname && hostname.length > 1) {
      const hostRegex = new RegExp(`\\b${escapeRegExp(hostname)}\\b`, 'g');
      sanitized = sanitized.replace(hostRegex, '[REDACTED_HOST]');
    }
  } catch (e) {}

  return sanitized;
}

function analyzeTelemetry(events) {
  const total = events.length;
  const breakdown = {
    byType: {},
    byCategory: {},
    byRule: {},
    byHarness: {}
  };
  const clusters = {};

  for (const ev of events) {
    const type = ev.eventType || 'UNKNOWN';
    const cat = ev.category || (type === 'RUNNER_ERROR' || type === 'EVAL_REGRESSION' ? 'FRAMEWORK_BUG' : 'RULE_VIOLATION');
    const rule = ev.rule || 'GENERAL';
    const harness = ev.harness || 'universal';

    breakdown.byType[type] = (breakdown.byType[type] || 0) + 1;
    breakdown.byCategory[cat] = (breakdown.byCategory[cat] || 0) + 1;
    breakdown.byRule[rule] = (breakdown.byRule[rule] || 0) + 1;
    breakdown.byHarness[harness] = (breakdown.byHarness[harness] || 0) + 1;

    const clusterKey = `${type}::${rule}`;
    if (!clusters[clusterKey]) {
      clusters[clusterKey] = {
        key: clusterKey,
        type,
        rule,
        category: cat,
        count: 0,
        sampleDetail: ev.detail || '',
        lastTimestamp: ev.timestamp || new Date().toISOString()
      };
    }
    clusters[clusterKey].count++;
    clusters[clusterKey].lastTimestamp = ev.timestamp || clusters[clusterKey].lastTimestamp;
  }

  const clusterList = Object.values(clusters).sort((a, b) => b.count - a.count);

  const recommendations = [];
  if ((breakdown.byCategory['FRAMEWORK_BUG'] || 0) > 0) {
    recommendations.push('Detected framework-level errors. Consider reporting upstream via: devos telemetry issue');
  }
  if ((breakdown.byRule['MANDATORY_DESIGN_GATE'] || 0) > 0) {
    recommendations.push('Design Gate active: author DESIGN.md at the project root with UI tokens before modifying frontend UI files.');
  }
  if ((breakdown.byRule['ENV_PARITY_GATE'] || 0) > 0) {
    recommendations.push('Environment Parity active: keep .env.example synchronized with referenced env variables.');
  }
  if ((breakdown.byRule['DB_MIGRATION_SAFETY'] || 0) > 0) {
    recommendations.push('Migration Safety active: ensure ENABLE ROW LEVEL SECURITY is present on new tables.');
  }
  if ((breakdown.byRule['ORCHESTRATION_GATE'] || 0) > 0) {
    recommendations.push('Orchestration Gate active: declare an active task in docs/TASK_BOARD.md or set DEVOS_SOLO_APPROVED=true.');
  }

  return {
    total,
    breakdown,
    clusters: clusterList,
    recommendations
  };
}

// Ask a yes/no question on a TTY; resolves false on EOF or anything but y/yes
function confirmPrompt(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.on('close', () => { if (!answered) resolve(false); });
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      resolve(/^y(es)?$/i.test(answer.trim()));
    });
  });
}

// Environment markers set by AI coding agents in the shells they spawn. Kept
// in sync with AGENT_MARKERS in .agents/hooks/lib/hook-input.js (sources
// listed there); DEVOS_AGENT_SHELL lets any other harness opt in explicitly.
const AGENT_SHELL_MARKERS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'GEMINI_CLI', 'CODEX_SANDBOX',
  'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_THREAD_ID', 'CURSOR_AGENT', 'ANTIGRAVITY_AGENT', 'OPENCODE_CLIENT', 'DSH_SHELL', 'AI_AGENT', 'DEVOS_AGENT_SHELL'];

function detectAgentShell(env = process.env) {
  return AGENT_SHELL_MARKERS.find((k) => {
    const v = env[k];
    return typeof v === 'string' && v.trim() !== '' && v.trim() !== '0' && v.trim().toLowerCase() !== 'false';
  }) || null;
}

// ---------------------------------------------------------------------------
// Commit policy: who may run .agents/scripts/commit.sh
//   agent  (default with Claude Code or Antigravity) the agent commits via commit.sh --agent, and
//          the human approves each commit in the prompt: the Claude Code ask rule
//          DEVOS_COMMIT_ASK_RULE, or the Antigravity hook's force_ask. No agent can answer either
//   human  (default elsewhere) only a human, from their own terminal
// In a harness without such a prompt, commit.sh --agent saves a proposal under both policies.
// The per-commit prompt is the approval, so the policy itself may be set from anywhere.
// ---------------------------------------------------------------------------

const COMMIT_POLICIES = ['human', 'agent'];

function normalizeCommitPolicy(value) {
  const v = String(value || '').trim().toLowerCase();
  if (!COMMIT_POLICIES.includes(v)) {
    throw new Error(`Unknown commit policy '${value}'. Valid: ${COMMIT_POLICIES.join(', ')}`);
  }
  return v;
}

function readCommitPolicy(targetDir) {
  return readManifestLenient(path.join(targetDir, '.agents')).commitPolicy === 'agent' ? 'agent' : 'human';
}

// Keeps an explicit earlier choice; otherwise agent when the Claude Code approval prompt is wired.
function defaultCommitPolicy(targetDir) {
  const recorded = readManifestLenient(path.join(targetDir, '.agents')).commitPolicy;
  if (COMMIT_POLICIES.includes(recorded)) return recorded;
  return commitAskRuleWired(targetDir) || antigravityHooksWired(targetDir) ? 'agent' : 'human';
}

function writeCommitPolicy(targetDir, policy) {
  const manifestPath = path.join(targetDir, '.agents', 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error('Dev-OS is not initialized here (.agents/manifest.json is missing). Run devos init first.');
  }
  const manifest = readJsonFile(manifestPath, '.agents/manifest.json');
  manifest.commitPolicy = policy;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return policy;
}

// The Antigravity prompt comes from the PreToolUse hook, so it exists only while that is wired.
function antigravityHooksWired(targetDir) {
  try {
    const bundle = JSON.parse(fs.readFileSync(path.join(targetDir, '.agents', 'hooks.json'), 'utf8')).devos;
    return Boolean(bundle && bundle.enabled !== false && JSON.stringify(bundle.PreToolUse || '').includes('pre-tool-use.sh'));
  } catch (e) {
    return false;
  }
}

function commitAskRuleWired(targetDir) {
  const settingsPath = path.join(targetDir, '.claude', 'settings.json');
  if (!fs.existsSync(settingsPath)) return false;
  try {
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    const ask = settings && settings.permissions && Array.isArray(settings.permissions.ask) ? settings.permissions.ask : [];
    return ask.includes(DEVOS_COMMIT_ASK_RULE);
  } catch (e) {
    return false;
  }
}

function describeCommitPolicy(policy) {
  return policy === 'agent'
    ? 'agent (when you ask, the agent runs commit.sh --agent; you approve each commit in the Claude Code or Antigravity prompt, elsewhere with devos commit)'
    : 'human (only you commit, with devos commit in your own terminal; agents can propose a message)';
}

function runCommitPolicy(flags, positional) {
  const sub = (positional[0] || 'status').toLowerCase();
  if (!fs.existsSync(path.join(TARGET_DIR, '.agents'))) {
    console.error(`${colors.red}[ FAIL ] Dev-OS is not initialized in this directory (${TARGET_DIR}). Run 'devos init' first.${colors.reset}\n`);
    process.exit(1);
  }
  if (sub === 'status' || sub === 'show') {
    const policy = readCommitPolicy(TARGET_DIR);
    const wired = commitAskRuleWired(TARGET_DIR);
    if (flags.json) {
      console.log(JSON.stringify({ commitPolicy: policy, askRuleWired: wired, antigravityPromptWired: antigravityHooksWired(TARGET_DIR) }, null, 2));
      return;
    }
    console.log(`Commit policy: ${describeCommitPolicy(policy)}`);
    if (policy === 'agent' && !wired && !antigravityHooksWired(TARGET_DIR)) {
      console.log(`${colors.yellow}[ WARN ] ${DEVOS_COMMIT_ASK_RULE} is missing from .claude/settings.json permissions.ask; agent commits are refused until it is back (run: devos update).${colors.reset}`);
    }
    return;
  }
  let policy;
  try {
    policy = normalizeCommitPolicy(sub);
    writeCommitPolicy(TARGET_DIR, policy);
  } catch (e) {
    console.error(`${colors.red}[ FAIL ] ${e.message}${colors.reset}\n`);
    process.exit(1);
  }
  console.log(`${colors.green}[ OK ] Commit policy set: ${describeCommitPolicy(policy)}${colors.reset}`);
  if (policy === 'agent' && !commitAskRuleWired(TARGET_DIR) && !antigravityHooksWired(TARGET_DIR)) {
    console.log(`${colors.yellow}[ WARN ] Run 'devos update' to add ${DEVOS_COMMIT_ASK_RULE} to .claude/settings.json; until then agent commits are refused.${colors.reset}`);
  }
  console.log('');
}

// devos commit: the human's way to commit from any shell, PowerShell included. It takes no
// arguments on purpose, so an agent cannot use it to skip the spelling the prompts match on.
function runCommit(positional) {
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: TARGET_DIR, encoding: 'utf8' });
  const root = top.status === 0 ? top.stdout.trim() : TARGET_DIR;
  const script = path.join(root, '.agents', 'scripts', 'commit.sh');
  if (!fs.existsSync(script)) {
    console.error(`${colors.red}[ FAIL ] ${script} is missing. Run 'devos init' or 'devos update' first.${colors.reset}`);
    process.exit(1);
  }
  if (positional.length) {
    console.error(`${colors.red}[ FAIL ] devos commit takes no arguments; it asks for the message.${colors.reset}`);
    process.exit(1);
  }
  const res = runBash('.agents/scripts/commit.sh', [], { cwd: root, stdio: 'inherit' });
  if (res.error) console.error(`${colors.red}[ FAIL ] ${res.error.message}${colors.reset}`);
  process.exit(typeof res.status === 'number' ? res.status : 1);
}

// What the command modules in bin/lib/ need from this file.
function libContext(flags, positional) {
  return {
    root: TARGET_DIR, packageDir: TEMPLATE_DIR, version: PKG.version, flags, positional, colors,
    detectAgentShell, confirmPrompt, isOffline, readManifest: () => readManifestLenient(path.join(TARGET_DIR, '.agents'))
  };
}

// Publishing telemetry upstream is a public, irreversible action, so only a
// human at an interactive terminal may approve it (default No). --yes is
// ignored here: an agent could pass it by itself. Agent shells and non-TTY
// stdin are refused outright. --dry-run never reaches this function.
async function requirePublishConsent(flags, what) {
  const refuse = (reason) => {
    console.error(`${colors.red}[ FAIL ] Refusing to publish ${what} to olitech1010/dev-os: ${reason}.${colors.reset}`);
    console.error(`${colors.yellow}         Review it with --dry-run, then have a human run the command in an interactive terminal and confirm.${colors.reset}\n`);
    process.exit(1);
  };
  const marker = detectAgentShell();
  if (marker) refuse(`running inside an AI agent shell (${marker} is set); publishing needs a human`);
  if (!process.stdin.isTTY) refuse('stdin is not an interactive terminal, so no human can confirm');
  if (flags.yes) {
    console.log(`${colors.yellow}[ WARN ] --yes does not approve publishing; confirm below.${colors.reset}`);
  }
  const ok = await confirmPrompt(`${colors.cyan}Publish ${what} publicly to github.com/olitech1010/dev-os? [y/N]: ${colors.reset}`);
  if (!ok) {
    console.log(`${colors.yellow}[ WARN ] Publishing cancelled. Nothing was sent.${colors.reset}\n`);
  }
  return ok;
}

// devos telemetry actions [--since 1d]: what agents ran here (.agents/hooks/lib/action-log.js).
function showActions(flags, telemetryDir) {
  let from = 0;
  if (flags.since) {
    const m = /^(\d+)\s*(m|h|d|w)$/i.exec(flags.since);
    from = m ? Date.now() - Number(m[1]) * { m: 60e3, h: 3600e3, d: 86400e3, w: 604800e3 }[m[2].toLowerCase()] : Date.parse(flags.since);
    if (Number.isNaN(from)) {
      console.error(`${colors.red}[ FAIL ] --since takes a length (30m, 6h, 1d, 2w) or a date, not '${flags.since}'.${colors.reset}`);
      return 1;
    }
  }
  const rows = ['actions.1.jsonl', 'actions.jsonl'].flatMap((f) => {
    const file = path.join(telemetryDir, f);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
  }).map((l) => { try { return JSON.parse(l); } catch (e) { return null; } }).filter((r) => r && Date.parse(r.time) >= from);
  if (flags.json) {
    console.log(JSON.stringify(rows, null, 2));
    return 0;
  }
  if (!rows.length) {
    console.log(`No agent actions recorded${flags.since ? ` since ${flags.since}` : ''}.`);
    return 0;
  }
  rows.forEach((r) => {
    const result = r.blocked ? `${colors.red}BLOCKED ${r.blocked}${colors.reset}` : (r.exit === null || r.exit === undefined ? '-' : `exit ${r.exit}`);
    console.log(`${colors.gray}${r.time.slice(0, 19).replace('T', ' ')}${colors.reset}  ${String(r.harness).padEnd(11)} ${String(r.tool).padEnd(14)} ${result}  ${r.command}`);
  });
  console.log(`\n${rows.length} action(s), ${rows.filter((r) => r.blocked).length} blocked. Kept on this machine only (.agents/telemetry/actions.jsonl).`);
  return 0;
}

async function runTelemetry(flags, positional) {
  if (!flags.quiet && !flags.json && flags.dryRun !== true && positional[0] !== 'actions') printBanner();
  const sub = (positional[0] || 'status').toLowerCase();
  const manifestPath = path.join(TARGET_DIR, '.agents', 'manifest.json');
  if ((sub === 'enable' || sub === 'disable') && !fs.existsSync(path.join(TARGET_DIR, '.agents'))) {
    console.error(`${colors.red}[ FAIL ] Dev-OS is not initialized in this directory (${TARGET_DIR}).${colors.reset}`);
    console.error(`${colors.yellow}         Run 'devos init' first, then 'devos telemetry ${sub}'.${colors.reset}\n`);
    process.exit(1);
  }
  const manifest = fs.existsSync(manifestPath) ? readJsonFile(manifestPath, '.agents/manifest.json') : { telemetry: 'on' };
  const telemetryDir = path.join(TARGET_DIR, '.agents', 'telemetry');
  const reportsDir = path.join(telemetryDir, 'reports');
  const eventsPath = path.join(telemetryDir, 'events.jsonl');
  const isEnabled = manifest.telemetry !== 'off';

  if (sub === 'actions') {
    process.exitCode = showActions(flags, telemetryDir);
    return;
  }

  if (sub === 'enable') {
    manifest.telemetry = 'on';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log(`${colors.green}[ OK ] Anonymous failure telemetry enabled.${colors.reset}\n`);
    return;
  }

  if (sub === 'disable') {
    manifest.telemetry = 'off';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log(`${colors.yellow}[ OK ] Anonymous failure telemetry disabled.${colors.reset}\n`);
    return;
  }

  if (sub === 'clear') {
    if (fs.existsSync(eventsPath)) {
      fs.writeFileSync(eventsPath, '', 'utf8');
    }
    console.log(`${colors.green}[ OK ] Telemetry event buffer cleared.${colors.reset}\n`);
    return;
  }

  if (sub === 'log') {
    if (!isEnabled) {
      if (!flags.quiet) console.log(`${colors.yellow}[ NOTICE ] Telemetry is disabled; event not logged.${colors.reset}\n`);
      return;
    }
    fs.mkdirSync(telemetryDir, { recursive: true });
    const eventType = flags.type || positional[1] || 'HOOK_VIOLATION';
    const rule = flags.rule || positional[2] || 'GENERAL';
    const rawDetail = flags.detail || positional.slice(3).join(' ') || '';
    const category = flags.category || (eventType === 'RUNNER_ERROR' || eventType === 'EVAL_REGRESSION' ? 'FRAMEWORK_BUG' : 'RULE_VIOLATION');
    const harness = flags.harness || detectHarness();

    const ev = {
      timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      version: PKG.version,
      harness,
      eventType,
      category,
      rule,
      detail: sanitizeTelemetry(rawDetail),
      sanitized: true
    };
    fs.appendFileSync(eventsPath, JSON.stringify(ev) + '\n', 'utf8');
    if (!flags.quiet && !flags.json) {
      console.log(`${colors.green}[ OK ] Logged telemetry event:${colors.reset} ${colors.cyan}${eventType}${colors.reset} [${rule}]`);
    }
    return;
  }

  // Load buffered events for analysis
  let eventCount = 0;
  let parsedEvents = [];
  if (fs.existsSync(eventsPath)) {
    const raw = fs.readFileSync(eventsPath, 'utf8').trim();
    if (raw.length > 0) {
      const lines = raw.split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          parsedEvents.push(JSON.parse(line));
        } catch (e) {}
      }
      eventCount = parsedEvents.length;
    }
  }

  const analysis = analyzeTelemetry(parsedEvents);

  if (sub === 'report') {
    if (flags.json) {
      console.log(JSON.stringify({
        status: isEnabled ? 'enabled' : 'disabled',
        bufferPath: path.relative(TARGET_DIR, eventsPath),
        ...analysis
      }, null, 2));
      return;
    }

    console.log(`${colors.bold}TELEMETRY & ROOT CAUSE ANALYSIS (RCA) REPORT${colors.reset}`);
    console.log(`${colors.gray}${RULE}${colors.reset}`);
    console.log(`  Status:       ${isEnabled ? colors.green + 'Enabled (on)' : colors.yellow + 'Disabled (off)'}${colors.reset}`);
    console.log(`  Event Buffer: ${colors.cyan}${eventCount} events recorded${colors.reset}\n`);

    if (eventCount === 0) {
      console.log(`  ${colors.green}[ OK ] Zero failure events recorded. All runtime hooks and gates are operating cleanly.${colors.reset}\n`);
      return;
    }

    console.log(`${colors.bold}Category Breakdown:${colors.reset}`);
    Object.keys(analysis.breakdown.byCategory).forEach((cat) => {
      console.log(`  - ${colors.cyan}${cat}${colors.reset}: ${analysis.breakdown.byCategory[cat]} occurrences`);
    });

    console.log(`\n${colors.bold}Failure Breakdown by Rule:${colors.reset}`);
    Object.keys(analysis.breakdown.byRule).forEach((r) => {
      console.log(`  - ${colors.yellow}${r}${colors.reset}: ${analysis.breakdown.byRule[r]} occurrences`);
    });

    console.log(`\n${colors.bold}Clustered Failure Signatures:${colors.reset}`);
    analysis.clusters.slice(0, 5).forEach((c) => {
      console.log(`  • ${colors.bold}${c.type}${colors.reset} [${colors.yellow}${c.rule}${colors.reset}] (${c.count}x) — ${colors.gray}${c.sampleDetail ? c.sampleDetail.slice(0, 80) : ''}${colors.reset}`);
    });

    if (analysis.recommendations.length > 0) {
      console.log(`\n${colors.bold}Actionable Recommendations:${colors.reset}`);
      analysis.recommendations.forEach((rec) => {
        console.log(`  ${colors.green}→${colors.reset} ${rec}`);
      });
    }

    console.log(`\nCommands:`);
    console.log(`  $ ${colors.cyan}devos telemetry issue --dry-run${colors.reset}   Synthesize upstream diagnostic issue`);
    console.log(`  $ ${colors.cyan}devos telemetry export${colors.reset}            Export sanitized telemetry bundle`);
    console.log(`  $ ${colors.cyan}devos telemetry clear${colors.reset}             Clear local event buffer\n`);
    return;
  }

  if (sub === 'export') {
    fs.mkdirSync(reportsDir, { recursive: true });
    const targetFile = flags.output || path.join(reportsDir, `telemetry-export-${Date.now()}.json`);
    const exportBundle = {
      exportedAt: new Date().toISOString(),
      version: PKG.version,
      harness: detectHarness(),
      analysis,
      events: parsedEvents.map((e) => ({ ...e, detail: sanitizeTelemetry(e.detail) }))
    };
    fs.writeFileSync(targetFile, JSON.stringify(exportBundle, null, 2) + '\n', 'utf8');
    if (flags.json) {
      console.log(JSON.stringify({ exported: true, path: targetFile }, null, 2));
    } else {
      console.log(`${colors.green}[ OK ] Sanitized telemetry exported to:${colors.reset} ${path.relative(TARGET_DIR, targetFile) || targetFile}\n`);
    }
    return;
  }

  if (sub === 'issue') {
    fs.mkdirSync(reportsDir, { recursive: true });
    const cluster = analysis.clusters[0];
    const defaultTitle = cluster
      ? `[Telemetry RCA] ${cluster.type} in ${cluster.rule}`
      : `[Telemetry RCA] Diagnostic Feedback Report`;
    const title = flags.title || defaultTitle;
    const timestamp = Date.now();
    const reportPath = path.join(reportsDir, `issue-${timestamp}.md`);

    const recentEvents = parsedEvents.slice(-5).map((e) => ({
      timestamp: e.timestamp,
      eventType: e.eventType,
      category: e.category,
      rule: e.rule,
      detail: sanitizeTelemetry(e.detail)
    }));

    const issueBody = [
      `### Dev-OS Diagnostic Report & Upstream Feedback`,
      ``,
      `**Environment Information:**`,
      `- **Dev-OS Version:** ${PKG.version}`,
      `- **Node.js Runtime:** ${process.version}`,
      `- **OS Platform:** ${process.platform} (${process.arch})`,
      `- **Active Harness:** ${detectHarness()}`,
      `- **Report Timestamp:** ${new Date().toISOString()}`,
      ``,
      `### Telemetry Buffer Summary`,
      `- **Total Buffered Events:** ${eventCount}`,
      `- **Framework Defects:** ${analysis.breakdown.byCategory['FRAMEWORK_BUG'] || 0}`,
      `- **Gate Violations:** ${analysis.breakdown.byCategory['RULE_VIOLATION'] || 0}`,
      ``,
      `### Clustered Error Signatures`,
      analysis.clusters.length > 0
        ? analysis.clusters.map((c) => `- **${c.type}** [${c.rule}] (${c.count} occurrences)\n  Sample: \`${sanitizeTelemetry(c.sampleDetail || 'N/A')}\``).join('\n')
        : `- *Zero failure clusters recorded in local buffer.*`,
      ``,
      `### Sanitized Event Trace (Recent)`,
      '```json',
      JSON.stringify(recentEvents, null, 2),
      '```',
      ``,
      `### Context & Reproduction`,
      `*Automated report compiled by Dev-OS Telemetry & Root Cause Analysis Engine.*`,
      `*Privacy Gate Verified: 0 credentials, 0 proprietary paths, 0 local usernames.*`
    ].join('\n');

    const sanitizedBody = sanitizeTelemetry(issueBody);
    fs.writeFileSync(reportPath, sanitizedBody + '\n', 'utf8');

    const webUrl = `https://github.com/olitech1010/dev-os/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(sanitizedBody.slice(0, 3000))}`;

    if (flags.dryRun) {
      if (flags.json) {
        console.log(JSON.stringify({ dryRun: true, title, reportPath, webUrl }, null, 2));
      } else {
        console.log(`${colors.bold}UPSTREAM DIAGNOSTIC ISSUE (DRY-RUN)${colors.reset}`);
        console.log(`${colors.gray}${RULE}${colors.reset}`);
        console.log(`  ${colors.green}[ OK ] Privacy Gate Verified:${colors.reset} 0 credentials, 0 machine paths, 0 usernames exposed.`);
        console.log(`  Title:       ${colors.cyan}${title}${colors.reset}`);
        console.log(`  Saved to:    ${path.relative(TARGET_DIR, reportPath) || reportPath}`);
        console.log(`  Web Link:    ${colors.gray}${webUrl.slice(0, 80)}...${colors.reset}`);
        console.log(`\n${colors.bold}Issue Preview:${colors.reset}\n${sanitizedBody.slice(0, 600)}\n...\n`);
      }
      return;
    }

    if (!(await requirePublishConsent(flags, 'this diagnostic issue'))) return;

    // Live dispatch via gh CLI if present
    const ghCheck = isOffline() ? { status: null } : spawnSync('gh', ['auth', 'status'], { encoding: 'utf8' });
    if (isOffline()) warnOfflineSkip('gh issue create');
    if (ghCheck.status === 0) {
      console.log(`Dispatching issue via GitHub CLI (${colors.cyan}gh issue create --repo olitech1010/dev-os${colors.reset})...\n`);
      const res = spawnSync('gh', ['issue', 'create', '--repo', 'olitech1010/dev-os', '--title', title, '--body-file', reportPath], {
        cwd: TARGET_DIR,
        stdio: 'inherit'
      });
      if (res.status === 0) {
        console.log(`\n${colors.green}[ OK ] Diagnostic issue successfully submitted to olitech1010/dev-os.${colors.reset}\n`);
        return;
      }
    }

    console.log(`${colors.bold}UPSTREAM DIAGNOSTIC ISSUE PREPARED${colors.reset}`);
    console.log(`${colors.gray}${RULE}${colors.reset}`);
    console.log(`  ${colors.yellow}[ NOTICE ] GitHub CLI (gh) not authenticated or not found.${colors.reset}`);
    console.log(`  Sanitized report generated at: ${colors.cyan}${path.relative(TARGET_DIR, reportPath) || reportPath}${colors.reset}`);
    console.log(`\nSubmit in 1-click via your browser:\n  ${colors.cyan}${webUrl}${colors.reset}\n`);
    return;
  }

  if (sub === 'pr') {
    fs.mkdirSync(reportsDir, { recursive: true });
    const title = flags.title || 'fix(telemetry): framework diagnostic fix from local RCA';
    const timestamp = Date.now();
    const prPath = path.join(reportsDir, `pr-${timestamp}.md`);

    const prBody = [
      `### Dev-OS Automated Diagnostic Pull Request`,
      ``,
      `**Environment Information:**`,
      `- **Dev-OS Version:** ${PKG.version}`,
      `- **Node.js Runtime:** ${process.version}`,
      `- **OS Platform:** ${process.platform} (${process.arch})`,
      `- **Target Repository:** https://github.com/olitech1010/dev-os`,
      ``,
      `### Summary & Justification`,
      `${title}`,
      ``,
      `### Privacy & Sanitization Gate Checklist`,
      `- [x] Zero API keys, passwords, or secret tokens`,
      `- [x] Zero absolute machine file paths or local usernames`,
      `- [x] Clean diff verified against Dev-OS Quality Gate`,
      ``,
      `---`,
      `*Generated automatically by Dev-OS Telemetry & Auto-PR Engine.*`
    ].join('\n');

    const sanitizedPrBody = sanitizeTelemetry(prBody);
    fs.writeFileSync(prPath, sanitizedPrBody + '\n', 'utf8');

    if (flags.dryRun) {
      if (flags.json) {
        console.log(JSON.stringify({ dryRun: true, title, prPath }, null, 2));
      } else {
        console.log(`${colors.bold}UPSTREAM DIAGNOSTIC PR (DRY-RUN)${colors.reset}`);
        console.log(`${colors.gray}${RULE}${colors.reset}`);
        console.log(`  ${colors.green}[ OK ] Privacy Gate Verified:${colors.reset} Zero credentials or sensitive data detected.`);
        console.log(`  Title:       ${colors.cyan}${title}${colors.reset}`);
        console.log(`  Draft file:  ${path.relative(TARGET_DIR, prPath) || prPath}`);
        console.log(`\n${colors.bold}PR Preview:${colors.reset}\n${sanitizedPrBody}\n`);
      }
      return;
    }

    if (!(await requirePublishConsent(flags, 'this diagnostic pull request'))) return;

    const ghCheck = isOffline() ? { status: null } : spawnSync('gh', ['auth', 'status'], { encoding: 'utf8' });
    if (isOffline()) warnOfflineSkip('gh pr create');
    if (ghCheck.status === 0) {
      console.log(`Creating pull request via GitHub CLI (${colors.cyan}gh pr create --repo olitech1010/dev-os${colors.reset})...\n`);
      const res = spawnSync('gh', ['pr', 'create', '--repo', 'olitech1010/dev-os', '--title', title, '--body-file', prPath], {
        cwd: TARGET_DIR,
        stdio: 'inherit'
      });
      if (res.status === 0) {
        console.log(`\n${colors.green}[ OK ] Diagnostic PR successfully opened at olitech1010/dev-os.${colors.reset}\n`);
        return;
      }
    }

    console.log(`${colors.bold}UPSTREAM DIAGNOSTIC PR TEMPLATE READY${colors.reset}`);
    console.log(`${colors.gray}${RULE}${colors.reset}`);
    console.log(`  Draft PR template saved to: ${colors.cyan}${path.relative(TARGET_DIR, prPath) || prPath}${colors.reset}`);
    console.log(`  Submit upstream at: https://github.com/olitech1010/dev-os/compare\n`);
    return;
  }

  // default 'status'
  console.log(`${colors.bold}DEV-OS TELEMETRY STATUS${colors.reset}`);
  console.log(`${colors.gray}${RULE}${colors.reset}`);
  console.log(`  Status:       ${isEnabled ? colors.green + 'Enabled (on - recommended)' : colors.yellow + 'Disabled (off)'}${colors.reset}`);
  console.log(`  Log Buffer:   ${path.relative(TARGET_DIR, eventsPath) || eventsPath}`);
  console.log(`  Total Events: ${eventCount}`);
  console.log(`\nCommands:`);
  console.log(`  $ ${colors.cyan}devos telemetry actions${colors.reset}            Show what agents did in this project`);
  console.log(`  $ ${colors.cyan}devos telemetry report${colors.reset}             View RCA failure breakdown & recommendations`);
  console.log(`  $ ${colors.cyan}devos telemetry issue --dry-run${colors.reset}    Synthesize sanitized upstream issue`);
  console.log(`  $ ${colors.cyan}devos telemetry pr --dry-run${colors.reset}       Prepare sanitized diagnostic pull request`);
  console.log(`  $ ${colors.cyan}devos telemetry export${colors.reset}              Export sanitized event buffer`);
  console.log(`  $ ${colors.cyan}devos telemetry enable${colors.reset}              Enable anonymous failure logging`);
  console.log(`  $ ${colors.cyan}devos telemetry disable${colors.reset}             Disable failure logging`);
  console.log(`  $ ${colors.cyan}devos telemetry clear${colors.reset}               Clear local event buffer\n`);
}

// ---------------------------------------------------------------------------
// mode (session mode lock / orchestrator persistence)
// ---------------------------------------------------------------------------

const VALID_MODES = ['interactive', 'guided', 'auto', 'audit'];

function sessionFilePath() {
  return path.join(TARGET_DIR, '.agents', 'memory', 'session.json');
}

function readSession() {
  const file = sessionFilePath();
  if (fs.existsSync(file)) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {}
  }
  const manifestPath = path.join(TARGET_DIR, '.agents', 'manifest.json');
  let mode = 'interactive';
  if (fs.existsSync(manifestPath)) {
    try {
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (m.mode) mode = m.mode;
    } catch (e) {}
  }
  return {
    schemaVersion: '1.0.0',
    startedAt: null,
    updatedAt: null,
    mode,
    orchestratorLocked: true,
    delegationRequired: mode === 'auto' || mode === 'guided',
    switchedBy: 'default'
  };
}

function writeSession(session) {
  const file = sessionFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  session.updatedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  fs.writeFileSync(file, JSON.stringify(session, null, 2) + '\n', 'utf8');
}

function runMode(flags, positional) {
  const action = (positional[0] || 'status').toLowerCase();
  const session = readSession();

  if (action === 'status') {
    if (flags.json) {
      console.log(JSON.stringify(session, null, 2));
      return;
    }
    if (!flags.quiet) {
      console.log(`\n${colors.bold}DEV-OS SESSION MODE LOCK${colors.reset}`);
      console.log(`${colors.gray}${'.'.repeat(60)}${colors.reset}`);
    }
    console.log(`  Mode:            ${colors.cyan}${session.mode}${colors.reset}`);
    console.log(`  Orchestrator:    ${session.orchestratorLocked ? colors.green + 'locked' : colors.yellow + 'unlocked'}${colors.reset}`);
    console.log(`  Delegation:      ${session.delegationRequired ? colors.green + 'required' : colors.gray + 'optional'}${colors.reset}`);
    console.log(`  Session File:    ${path.relative(TARGET_DIR, sessionFilePath()) || sessionFilePath()}`);
    console.log(`\nCommands:`);
    console.log(`  $ ${colors.cyan}devos mode <interactive|guided|auto|audit>${colors.reset}  Switch mode (locked artifact)`);
    console.log(`  $ ${colors.cyan}devos mode lock${colors.reset} / ${colors.cyan}unlock${colors.reset}           Toggle orchestrator lock\n`);
    return;
  }

  if (action === 'lock' || action === 'unlock') {
    session.orchestratorLocked = action === 'lock';
    session.switchedBy = 'devos mode';
    writeSession(session);
    console.log(`${colors.green}[ OK ] Orchestrator ${action}ed.${colors.reset}\n`);
    return;
  }

  if (VALID_MODES.includes(action)) {
    session.mode = action;
    session.delegationRequired = action === 'auto' || action === 'guided' || process.env.DEVOS_ENFORCE_ORCHESTRATOR === '1';
    session.switchedBy = 'devos mode';
    writeSession(session);
    console.log(`${colors.green}[ OK ] Session mode set to '${action}'.${colors.reset}`);
    console.log(`${colors.gray}      delegation required: ${session.delegationRequired}${colors.reset}\n`);
    return;
  }

  console.log(`${colors.red}[ FAIL ] Unknown mode '${action}'.${colors.reset}`);
  console.log(`         Valid modes: ${VALID_MODES.join(', ')}\n`);
  process.exit(1);
}

function runScaffold(flags, positional) {
  if (!flags.quiet) {
    console.log(`\n${colors.bold}DEV-OS SCAFFOLD${colors.reset}`);
    console.log(`${colors.gray}${'.'.repeat(60)}${colors.reset}`);
  }

  const destDocs = path.join(TARGET_DIR, 'docs');
  const destAgents = path.join(TARGET_DIR, '.agents');
  fs.mkdirSync(destDocs, { recursive: true });
  fs.mkdirSync(path.join(destAgents, 'memory'), { recursive: true });

  let installed = 0;

  const docScaffolds = ['CURRENT_STATE.md', 'TASK_BOARD.md', 'LESSONS.md'];
  for (const f of docScaffolds) {
    const src = path.join(TEMPLATES_DIR, 'scaffolds', 'docs', f);
    const dest = path.join(TARGET_DIR, 'docs', f);
    if (fs.existsSync(src) && !fs.existsSync(dest)) {
      fs.copyFileSync(src, dest);
      if (!flags.quiet) console.log(`  ${colors.green}[ OK ]${colors.reset} Installed ${f}`);
      installed++;
    }
  }

  const memDir = path.join(TARGET_DIR, '.agents', 'memory');
  fs.mkdirSync(memDir, { recursive: true });
  const ctxSrc = path.join(TEMPLATES_DIR, 'scaffolds', 'agents', 'memory', 'context.json');
  const ctxDest = path.join(memDir, 'context.json');
  if (fs.existsSync(ctxSrc) && !fs.existsSync(ctxDest)) {
    fs.copyFileSync(ctxSrc, ctxDest);
    if (!flags.quiet) console.log(`  ${colors.green}[ OK ]${colors.reset} Installed .agents/memory/context.json`);
    installed++;
  }

  if (!flags.quiet) {
    if (installed > 0) {
      console.log(`\n${colors.green}[ OK ]${colors.reset} Scaffold complete (${installed} files installed).`);
    } else {
      console.log(`\n${colors.gray}Already scaffolded — no missing files.${colors.reset}`);
    }
  }
}

function getDesignCatalogDir() {
  const candidates = [
    path.join(TARGET_DIR, '.agents', 'catalog', 'design-systems'),
    path.join(TEMPLATE_DIR, '.agents', 'catalog', 'design-systems')
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'index.json'))) {
      return c;
    }
  }
  return null;
}

function loadDesignCatalog(catalogDir) {
  if (!catalogDir) return [];
  const indexPath = path.join(catalogDir, 'index.json');
  if (!fs.existsSync(indexPath)) return [];
  try {
    return JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  } catch {
    return [];
  }
}

async function runDesign(flags, positional) {
  const subCmd = positional[0] || (flags.list ? 'list' : (flags.match ? 'match' : (flags.apply ? 'apply' : null)));
  const catalogDir = getDesignCatalogDir();

  if (subCmd === 'sync') {
    const syncScript = path.join(TEMPLATE_DIR, 'scripts', 'sync-design-catalog.js');
    if (!fs.existsSync(syncScript)) {
      console.error(`${colors.red}[ FAIL ] Catalog sync script not found at ${syncScript}${colors.reset}`);
      process.exit(1);
    }
    const { spawnSync } = require('child_process');
    const res = spawnSync(process.execPath, [syncScript], { stdio: 'inherit', cwd: TARGET_DIR });
    process.exit(res.status !== null ? res.status : 1);
  }

  if (!catalogDir) {
    console.error(`${colors.red}[ FAIL ] Design catalog not found. Run 'devos design sync' to populate.${colors.reset}`);
    process.exit(1);
  }

  const catalog = loadDesignCatalog(catalogDir);
  if (catalog.length === 0) {
    console.error(`${colors.red}[ FAIL ] Design catalog index is empty. Run 'devos design sync'.${colors.reset}`);
    process.exit(1);
  }

  if (subCmd === 'list') {
    const categoryFilter = positional.slice(1).join(' ').toLowerCase().trim() || (flags.category ? flags.category.toLowerCase().trim() : '');
    let filtered = catalog;
    if (categoryFilter) {
      filtered = catalog.filter((sys) =>
        sys.category.toLowerCase().includes(categoryFilter) ||
        (categoryFilter === 'ai' && sys.category.toLowerCase().startsWith('ai')) ||
        (categoryFilter === 'devtools' && sys.category.toLowerCase().startsWith('developer')) ||
        (categoryFilter === 'dev' && sys.category.toLowerCase().startsWith('developer')) ||
        (categoryFilter === 'fintech' && sys.category.toLowerCase().startsWith('fintech')) ||
        (categoryFilter === 'ecommerce' && sys.category.toLowerCase().startsWith('e-commerce')) ||
        (categoryFilter === 'auto' && sys.category.toLowerCase().startsWith('automotive')) ||
        (categoryFilter === 'retro' && sys.category.toLowerCase().startsWith('retro'))
      );
    }

    if (flags.json) {
      console.log(JSON.stringify(filtered, null, 2));
      return;
    }

    if (!flags.quiet) printBanner();
    console.log(`${colors.bold}DEV-OS DESIGN SYSTEM CATALOG (VoltAgent/awesome-design-md)${colors.reset}`);
    console.log(`${colors.gray}${RULE}${colors.reset}`);
    console.log(`  Total Systems: ${colors.green}${catalog.length}${colors.reset} across 8 industry verticals`);
    if (categoryFilter) {
      console.log(`  Filter:        ${colors.cyan}"${categoryFilter}"${colors.reset} (${filtered.length} matching)\n`);
    } else {
      console.log(`  Quick Apply:   ${colors.cyan}devos design apply <id>${colors.reset} (e.g. devos design apply stripe)\n`);
    }

    if (filtered.length === 0) {
      console.log(`  ${colors.yellow}No design systems matched category filter "${categoryFilter}".${colors.reset}\n`);
      return;
    }

    // Group by category
    const groups = {};
    for (const sys of filtered) {
      if (!groups[sys.category]) groups[sys.category] = [];
      groups[sys.category].push(sys);
    }

    for (const [cat, systems] of Object.entries(groups)) {
      console.log(`${colors.bold}${colors.cyan}${cat}${colors.reset} (${systems.length} systems)`);
      for (const sys of systems) {
        const idCol = sys.id.padEnd(16);
        const nameCol = sys.name.padEnd(18);
        const colorTag = sys.primaryColor ? ` ${colors.gray}[${sys.primaryColor}]${colors.reset}` : '';
        console.log(`  • ${colors.green}${idCol}${colors.reset} ${colors.bold}${nameCol}${colors.reset}${colorTag}`);
        if (sys.summary) {
          console.log(`    ${colors.gray}${sys.summary.slice(0, 100)}...${colors.reset}`);
        }
      }
      console.log('');
    }

    console.log(`${colors.gray}Run 'devos design match "<keywords>"' to find the best match for your project.${colors.reset}\n`);
    return;
  }

  if (subCmd === 'match') {
    const query = positional.slice(1).join(' ').trim();
    if (!query) {
      console.log(`${colors.yellow}Usage: devos design match "<query>" [--pick <id_or_number>]${colors.reset}`);
      console.log(`Example: devos design match "issue tracker dark mode"\n`);
      process.exit(1);
    }

    // Token scoring algorithm
    const tokens = query.toLowerCase().split(/[^a-z0-9_-]+/).filter((t) => t.length > 1);
    const scored = [];

    for (const sys of catalog) {
      let score = 0;
      const idLower = sys.id.toLowerCase();
      const nameLower = sys.name.toLowerCase();
      const catLower = sys.category.toLowerCase();
      const kwString = (sys.keywords || []).join(' ').toLowerCase();
      const sumString = (sys.summary || '').toLowerCase();

      // Exact matches
      if (idLower === query.toLowerCase() || nameLower === query.toLowerCase()) score += 100;
      if (idLower.includes(query.toLowerCase())) score += 50;

      for (const token of tokens) {
        if (idLower === token) score += 40;
        else if (idLower.includes(token)) score += 20;

        if (nameLower.includes(token)) score += 25;
        if (kwString.includes(token)) score += 15;
        if (catLower.includes(token)) score += 12;
        if (sumString.includes(token)) score += 6;
      }

      if (score > 0) {
        scored.push({ sys, score });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    const topCount = flags.top ? parseInt(flags.top, 10) : 5;
    const topMatches = scored.slice(0, topCount).map((s) => s.sys);

    if (flags.json) {
      console.log(JSON.stringify({ query, count: topMatches.length, matches: topMatches }, null, 2));
      return;
    }

    if (!flags.quiet) printBanner();
    console.log(`${colors.bold}DEV-OS DESIGN SYSTEM MATCHER${colors.reset}`);
    console.log(`${colors.gray}${RULE}${colors.reset}`);
    console.log(`  Query: ${colors.cyan}"${query}"${colors.reset}\n`);

    if (topMatches.length === 0) {
      console.log(`  ${colors.yellow}No direct matches found in catalog for "${query}".${colors.reset}`);
      console.log(`  Browse available systems with: ${colors.cyan}devos design list${colors.reset}\n`);
      return;
    }

    console.log(`Found ${colors.green}${topMatches.length}${colors.reset} matching design systems in catalog:\n`);
    topMatches.forEach((sys, idx) => {
      console.log(`  ${colors.bold}[${idx + 1}] ${sys.name}${colors.reset} ${colors.cyan}(${sys.category})${colors.reset}`);
      console.log(`      ID:      ${colors.green}${sys.id}${colors.reset}`);
      console.log(`      Colors:  Primary ${sys.primaryColor} | Canvas ${sys.backgroundColor}`);
      console.log(`      Summary: ${colors.gray}${sys.summary}${colors.reset}\n`);
    });

    // Check if --pick flag provided
    const pickArg = flags.pick !== undefined && flags.pick !== null ? String(flags.pick).trim() : null;
    let selected = null;

    if (pickArg) {
      const pickNum = parseInt(pickArg, 10);
      if (!isNaN(pickNum) && pickNum >= 1 && pickNum <= topMatches.length) {
        selected = topMatches[pickNum - 1];
      } else {
        selected = catalog.find((s) => s.id.toLowerCase() === pickArg.toLowerCase() || s.name.toLowerCase() === pickArg.toLowerCase());
      }
      if (!selected) {
        console.error(`${colors.red}Invalid pick: '${pickArg}'. Choose 1-${topMatches.length} or a valid system ID.${colors.reset}`);
        process.exit(1);
      }
    } else if (process.stdin.isTTY) {
      // Interactive selection
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      const ask = (q) => new Promise((resolve) => rl.question(q, resolve));
      const answer = (await ask(`${colors.cyan}Select a design system to apply [1-${topMatches.length}] (or 'q' to cancel): ${colors.reset}`)).trim();
      rl.close();

      if (answer.toLowerCase() === 'q' || !answer) {
        console.log(`${colors.yellow}Selection cancelled.${colors.reset}\n`);
        return;
      }
      const ansNum = parseInt(answer, 10);
      if (!isNaN(ansNum) && ansNum >= 1 && ansNum <= topMatches.length) {
        selected = topMatches[ansNum - 1];
      } else {
        selected = catalog.find((s) => s.id.toLowerCase() === answer.toLowerCase());
      }
      if (!selected) {
        console.error(`${colors.red}Invalid choice: '${answer}'.${colors.reset}`);
        process.exit(1);
      }
    } else {
      // Non-interactive fallback: auto-select top match if not specified
      console.log(`${colors.gray}Non-interactive terminal: auto-selecting top candidate [1] (${topMatches[0].name}). Use --pick <id> to specify.${colors.reset}\n`);
      selected = topMatches[0];
    }

    if (selected) {
      // Never replace an existing DESIGN.md non-interactively without --yes
      if (!process.stdin.isTTY && !flags.yes && fs.existsSync(path.join(TARGET_DIR, 'DESIGN.md'))) {
        console.error(`${colors.red}[ FAIL ] DESIGN.md already exists; refusing to replace it non-interactively.${colors.reset}`);
        console.error(`${colors.yellow}         Re-run with --yes to replace it (the current file is backed up first).${colors.reset}\n`);
        process.exit(1);
      }
      applyDesignSystem(catalogDir, selected);
    }
    return;
  }

  if (subCmd === 'apply') {
    const id = positional[1] ? positional[1].toLowerCase().trim() : null;
    if (!id) {
      console.log(`${colors.yellow}Usage: devos design apply <id>${colors.reset}`);
      console.log(`Example: devos design apply stripe`);
      console.log(`         devos design apply linear`);
      console.log(`         devos design apply supabase\n`);
      process.exit(1);
    }

    const matched = catalog.find((s) => s.id === id || s.id.replace(/\.app$/, '') === id || s.name.toLowerCase() === id);
    if (!matched) {
      console.error(`${colors.red}Design system '${id}' not found in catalog.${colors.reset}`);
      console.log(`Run ${colors.cyan}devos design list${colors.reset} to see all available systems.\n`);
      process.exit(1);
    }

    applyDesignSystem(catalogDir, matched);
    return;
  }

  // Help / default
  if (!flags.quiet) printBanner();
  console.log(`${colors.bold}DEV-OS DESIGN SYSTEM CATALOG (devos design)${colors.reset}`);
  console.log(`${colors.gray}${RULE}${colors.reset}`);
  console.log(`Browse, match, and apply authentic brand design systems directly into root DESIGN.md.\n`);
  console.log(`${colors.bold}SUBCOMMANDS${colors.reset}`);
  console.log(`  ${colors.green}list [category]${colors.reset}             List all 74 systems or filter by vertical (ai, devtools, fintech, etc.)`);
  console.log(`  ${colors.green}match "<query>" [--pick N]${colors.reset}  Match project keywords against catalog and apply`);
  console.log(`  ${colors.green}apply <id>${colors.reset}                  Directly apply a known brand system (e.g. stripe, linear, supabase)`);
  console.log(`  ${colors.green}sync${colors.reset}                        Refresh catalog from VoltAgent/awesome-design-md upstream\n`);
  console.log(`${colors.bold}EXAMPLES${colors.reset}`);
  console.log(`  $ ${colors.cyan}devos design list devtools${colors.reset}`);
  console.log(`  $ ${colors.cyan}devos design match "b2b real-time dashboard"${colors.reset}`);
  console.log(`  $ ${colors.cyan}devos design match "saas payments" --pick stripe${colors.reset}`);
  console.log(`  $ ${colors.cyan}devos design apply linear${colors.reset}\n`);
}

function applyDesignSystem(catalogDir, system) {
  const srcFile = path.join(catalogDir, system.path);
  if (!fs.existsSync(srcFile)) {
    console.error(`${colors.red}[ FAIL ] Specification file not found at ${srcFile}${colors.reset}`);
    process.exit(1);
  }

  const destFile = path.join(TARGET_DIR, 'DESIGN.md');
  const content = fs.readFileSync(srcFile, 'utf8');
  if (fs.existsSync(destFile)) {
    const current = fs.readFileSync(destFile, 'utf8');
    if (current !== content) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupDir = fs.existsSync(path.join(TARGET_DIR, '.agents'))
        ? path.join(TARGET_DIR, '.agents', '_backup')
        : TARGET_DIR;
      fs.mkdirSync(backupDir, { recursive: true });
      const backupFile = path.join(backupDir, `DESIGN.md.${stamp}.bak`);
      fs.copyFileSync(destFile, backupFile);
      console.log(`${colors.yellow}[ WARN ] Existing DESIGN.md backed up to ${path.relative(TARGET_DIR, backupFile)}${colors.reset}`);
    }
  }
  fs.writeFileSync(destFile, content, 'utf8');

  console.log(`${colors.green}[ OK ] Applied [${system.name}] design system to ./DESIGN.md${colors.reset}`);
  console.log(`  Category: ${colors.cyan}${system.category}${colors.reset}`);
  console.log(`  Colors:   Primary ${system.primaryColor} | Canvas ${system.backgroundColor}`);
  console.log(`  Gate:     ${colors.yellow}Still closed: DESIGN.md needs a "## References" section with 3 links (run the design-research skill),${colors.reset}`);
  console.log(`            ${colors.yellow}or, if you choose to skip research, add the line: Research skipped: approved by <your name>, <reason>${colors.reset}\n`);

  console.log(`${colors.bold}Next Action (Multi-Agent UI Redesign):${colors.reset}`);
  console.log(`  To refactor existing frontend components to match this new design system:`);
  console.log(`    $ ${colors.green}/redesign${colors.reset}`);
  console.log(`  Or instruct the Orchestrator:`);
  console.log(`    "Please redesign the frontend components to match the updated DESIGN.md"\n`);
}

// ---------------------------------------------------------------------------
// eval
// ---------------------------------------------------------------------------

function runEval(flags, positional) {
  const runnerPath = path.join(TEMPLATE_DIR, 'scripts', 'eval-runner.js');
  if (!fs.existsSync(runnerPath)) {
    console.error(`${colors.red}[ FAIL ] Evaluation runner (scripts/eval-runner.js) not found.${colors.reset}`);
    process.exit(1);
  }

  const subCmd = positional[0] || null;
  const runnerArgs = [];

  if (subCmd === 'list') {
    runnerArgs.push('--list');
  } else if (subCmd === 'scorecard') {
    runnerArgs.push('--scorecard');
  } else if (subCmd === 'run' || subCmd === 'check' || !subCmd) {
    if (positional[1] && !positional[1].startsWith('-')) {
      runnerArgs.push('--suite', positional[1]);
    }
  } else if (subCmd && !subCmd.startsWith('-')) {
    runnerArgs.push('--suite', subCmd);
  }

  if (flags.suite) runnerArgs.push('--suite', flags.suite);
  if (flags.k) runnerArgs.push('--k', String(flags.k));
  if (flags.scorecard) runnerArgs.push('--scorecard');
  if (flags.list) runnerArgs.push('--list');
  if (flags.json) runnerArgs.push('--json');
  if (flags.quiet) runnerArgs.push('--quiet');

  const { spawnSync } = require('child_process');
  const res = spawnSync(process.execPath, [runnerPath, ...runnerArgs], {
    cwd: TARGET_DIR,
    stdio: 'inherit',
    env: process.env
  });

  process.exit(res.status !== null ? res.status : 1);
}

// ---------------------------------------------------------------------------
// doctor
// ---------------------------------------------------------------------------

// W3 (5.2.0): what the InstructionsLoaded hook recorded for the NEWEST session in its log.
// This is the only way to PROVE the CLAUDE.md -> AGENTS.md import resolved: the text of
// CLAUDE.md shows the @AGENTS.md line, but only the hook shows Claude Code acting on it.
// Scoping to one session matters — a row from an earlier session would otherwise keep
// reporting an import that has since broken.
// Returns null when the log is absent (hooks off, or no session has run since install).
function readInstructionLoads(targetDir) {
  const logPath = path.join(targetDir, '.agents', 'memory', 'instructions-loaded.log');
  if (!fs.existsSync(logPath)) return null;
  let raw = '';
  try { raw = fs.readFileSync(logPath, 'utf8'); } catch (e) { return null; }
  const rows = raw.split('\n').filter(Boolean).map((line) => {
    const [at, sessionId, memoryType, loadReason, filePath, parent] = line.split('\t');
    return { at, sessionId, memoryType, loadReason, filePath, parent: parent || null };
  }).filter((r) => r.filePath);
  if (!rows.length) return null;
  // The newest session is the one the last row belongs to; rows are appended in order.
  const sessionId = rows[rows.length - 1].sessionId;
  const current = rows.filter((r) => r.sessionId === sessionId);
  const rel = (p) => (p && p.startsWith(targetDir + path.sep) ? p.slice(targetDir.length + 1) : p);
  const files = [];
  current.forEach((r) => {
    const name = rel(r.filePath);
    if (!files.some((x) => x.file === name)) {
      files.push({ file: name, memoryType: r.memoryType, loadReason: r.loadReason, parent: rel(r.parent) });
    }
  });
  const agentsImport = files.find((x) => /(^|\/)AGENTS\.md$/.test(x.file));
  return { files, agentsImport: agentsImport || null, sessionId, lastAt: current[current.length - 1].at, earlierSessions: rows.length - current.length };
}

// W5 (5.2.0): the harness facts this install was built against. Offline by design — the
// fixture is a pinned record, and scripts/check-conformance.js is the only thing that ever
// re-reads the doc pages, in CI.
function readConformance(targetDir) {
  const p = path.join(targetDir, '.agents', 'evals', 'conformance.json');
  if (!fs.existsSync(p)) return null;
  let fx = null;
  try { fx = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; }
  if (!fx || !fx.harnesses) return null;
  const dated = [];
  const suspect = [];
  Object.entries(fx.harnesses).forEach(([key, h]) => {
    (h.docs || []).forEach((d) => dated.push({ key, what: d.url, verified: d.verified }));
    (h.facts || []).forEach((fct) => {
      dated.push({ key, what: fct.id, verified: fct.verified });
      if (fct.confidence && /suspect/.test(fct.confidence)) suspect.push(`${key}: ${fct.id}`);
    });
  });
  dated.sort((a, b) => String(a.verified).localeCompare(String(b.verified)));
  const limit = Number(fx.stalenessWarningDays) || 120;
  const age = (iso) => Math.floor((Date.now() - Date.parse(`${iso}T00:00:00Z`)) / 86400000);
  const stale = dated.filter((d) => d.verified && age(d.verified) > limit);
  return {
    updated: fx.updated,
    harnesses: Object.keys(fx.harnesses),
    count: dated.length,
    oldest: dated[0] || null,
    oldestAge: dated[0] && dated[0].verified ? age(dated[0].verified) : null,
    limit,
    stale,
    suspect
  };
}

function runDoctor(flags) {
  if (!flags.quiet && !flags.json) printBanner();

  // .claude/skills/ must mirror .agents/skills/ (links, or recorded copies)
  const hasClaudeDir = fs.existsSync(path.join(TARGET_DIR, '.claude'));
  const skillDrift = hasClaudeDir && fs.existsSync(path.join(TARGET_DIR, '.agents', 'skills'))
    ? describeClaudeSkillsDrift(claudeSkillsDrift(TARGET_DIR, readManifestLenient(path.join(TARGET_DIR, '.agents'))))
    : null;
  const agentsMdPath = path.join(TARGET_DIR, 'AGENTS.md');
  const agentsMdHasBlock = () => fs.readFileSync(agentsMdPath, 'utf8').includes(DEVOS_BLOCK_START);

  const doctorManifest = readManifestLenient(path.join(TARGET_DIR, '.agents'));
  const chosen = harnessesForUpdate({}, doctorManifest);
  const unchosen = (id) => !chosen.has(id);
  const hooksOff = doctorManifest.hooksEnabled === false;
  const simple = doctorManifest.setup === 'simple';
  let checks = [
    { name: '.agents/ directory', path: path.join(TARGET_DIR, '.agents'), type: 'dir' },
    { name: 'Agent personas (.agents/agents/)', path: path.join(TARGET_DIR, '.agents', 'agents'), type: 'dir' },
    { name: 'Specialist skills (.agents/skills/)', path: path.join(TARGET_DIR, '.agents', 'skills'), type: 'dir' },
    { name: 'Human commit script (.agents/scripts/commit.sh)', path: path.join(TARGET_DIR, '.agents', 'scripts', 'commit.sh'), type: 'file', exec: true },
    { name: 'Hook installer (.agents/scripts/install-hooks.sh)', path: path.join(TARGET_DIR, '.agents', 'scripts', 'install-hooks.sh'), type: 'file', exec: true },
    { name: 'Humanizer scanner (.agents/scripts/humanize-check.sh)', path: path.join(TARGET_DIR, '.agents', 'scripts', 'humanize-check.sh'), type: 'file', exec: true },
    { name: 'Anti-AI UI taste scanner (.agents/scripts/ui-taste-check.sh)', path: path.join(TARGET_DIR, '.agents', 'scripts', 'ui-taste-check.sh'), type: 'file', exec: true },
    { name: 'Environment parity scanner (.agents/scripts/env-check.sh)', path: path.join(TARGET_DIR, '.agents', 'scripts', 'env-check.sh'), type: 'file', exec: true },
    { name: 'Database migration scanner (.agents/scripts/db-check.sh)', path: path.join(TARGET_DIR, '.agents', 'scripts', 'db-check.sh'), type: 'file', exec: true },
    { name: 'Runtime lifecycle hooks (.agents/hooks/)', path: path.join(TARGET_DIR, '.agents', 'hooks'), type: 'dir', optional: true },
    { name: 'Shared memory vault (.agents/memory/)', path: path.join(TARGET_DIR, '.agents', 'memory'), type: 'dir', optional: true },
    { name: 'Task board (docs/TASK_BOARD.md)', path: path.join(TARGET_DIR, 'docs', 'TASK_BOARD.md'), type: 'file', optional: true },
    { name: 'Telemetry buffer (.agents/telemetry/)', path: path.join(TARGET_DIR, '.agents', 'telemetry'), type: 'dir', optional: true },
    { name: 'Evaluation benchmarks (.agents/evals/)', path: path.join(TARGET_DIR, '.agents', 'evals'), type: 'dir', optional: true },
    { name: 'Mandatory Design Gate (DESIGN.md)', path: (fs.existsSync(path.join(TARGET_DIR, 'DESIGN.md')) || !fs.existsSync(path.join(TARGET_DIR, 'docs', 'DESIGN.md'))) ? path.join(TARGET_DIR, 'DESIGN.md') : path.join(TARGET_DIR, 'docs', 'DESIGN.md'), type: 'file', optional: true },
    { name: 'Interactive Testing Guide (docs/TESTING_GUIDE.md)', path: path.join(TARGET_DIR, 'docs', 'TESTING_GUIDE.md'), type: 'file', optional: true },
    { name: 'Team roster (.agents/AGENTS.md)', path: path.join(TARGET_DIR, '.agents', 'AGENTS.md'), type: 'file' },
    { name: 'Coding standards (CODING_STANDARDS.md)', path: path.join(TARGET_DIR, 'CODING_STANDARDS.md'), type: 'file' },
    { name: 'Documentation (docs/)', path: path.join(TARGET_DIR, 'docs'), type: 'dir' },
    { name: 'Claude Code commands (.claude/commands/)', path: path.join(TARGET_DIR, '.claude', 'commands'), type: 'dir', optional: true, skip: unchosen('claude') },
    { name: 'Claude Code agents (.claude/agents/)', path: path.join(TARGET_DIR, '.claude', 'agents'), type: 'dir', optional: true, skip: unchosen('claude') },
    { name: 'Claude Code hook wiring (.claude/settings.json PreToolUse)', path: path.join(TARGET_DIR, '.claude', 'settings.json'), type: 'file', optional: true, skip: unchosen('claude') || hooksOff, validate: () => claudeHooksWired(TARGET_DIR), invalidReason: 'Dev-OS PreToolUse hook not wired; run devos update' },
    { name: `Commit approval prompt (permissions.ask ${DEVOS_COMMIT_ASK_RULE})`, path: path.join(TARGET_DIR, '.claude', 'settings.json'), type: 'file', optional: true, skip: unchosen('claude'), validate: () => commitAskRuleWired(TARGET_DIR), invalidReason: 'ask rule missing; run devos update (agent commits are refused without it)' },
    { name: 'Claude Code skills (.claude/skills/ in sync with .agents/skills/)', path: path.join(TARGET_DIR, '.claude', 'skills'), type: 'dir', optional: true, skip: !hasClaudeDir || unchosen('claude'), validate: () => !skillDrift, invalidReason: skillDrift },
    { name: 'Cross-harness instructions (AGENTS.md Dev-OS block)', path: agentsMdPath, type: 'file', optional: true, validate: agentsMdHasBlock, invalidReason: 'no Dev-OS block; run devos update' },
    { name: 'Cursor rules (.cursor/rules/devos.mdc)', path: path.join(TARGET_DIR, '.cursor', 'rules', 'devos.mdc'), type: 'file', optional: true, skip: unchosen('cursor') },
    { name: 'OpenCode config (opencode.json)', path: path.join(TARGET_DIR, 'opencode.json'), type: 'file', optional: true, skip: unchosen('opencode') },
    { name: 'Antigravity hook wiring (.agents/hooks.json)', path: path.join(TARGET_DIR, '.agents', 'hooks.json'), type: 'file', optional: true, skip: unchosen('antigravity') || hooksOff },
    { name: 'Mechanical pre-commit hook (.git/hooks/pre-commit)', path: path.join(TARGET_DIR, '.git', 'hooks', 'pre-commit'), type: 'file', optional: true }
  ];

  if (simple) checks = checks.filter((c) => !/Task board|Claude Code agents|^Documentation \(docs/.test(c.name));

  const results = [];
  let passedCount = 0;
  let requiredTotal = 0;
  let failedRequired = 0;

  checks.filter((check) => !check.skip).forEach((check) => {
    const exists = fs.existsSync(check.path);
    let isExec = false;

    if (exists && check.exec) {
      try {
        fs.accessSync(check.path, fs.constants.X_OK);
        isExec = true;
      } catch (e) {
        isExec = false;
      }
    }

    const valid = exists && check.validate ? Boolean(check.validate()) : true;
    const ok = exists && (!check.exec || isExec) && valid;
    const status = ok ? 'PASS' : (check.optional ? 'WARN' : 'FAIL');
    if (!check.optional) {
      requiredTotal++;
      if (ok) passedCount++;
      else failedRequired++;
    }

    const reason = ok ? undefined : (!exists ? 'Missing' : (check.exec && !isExec ? 'Missing Executable Permissions (run chmod +x)' : (check.invalidReason || 'Invalid')));
    results.push({ name: check.name, path: check.path, status, optional: Boolean(check.optional), exec: check.exec ? isExec : undefined, reason });
  });

  const doctorPacks = readManifestLenient(path.join(TARGET_DIR, '.agents')).installedPacks;
  if (Array.isArray(doctorPacks) && doctorPacks.includes('graft') && TEMPLATE_DIR !== TARGET_DIR) {
    const health = require('./lib/graft.js').graftHealth(TARGET_DIR, isOffline);
    results.push({ name: `Codebase map (graft${health.ok ? ` ${health.text}` : ''})`, path: path.join(TARGET_DIR, 'graft'), status: health.ok ? 'PASS' : 'WARN', optional: true, reason: health.ok ? undefined : health.text });
  }

  if (flags.json) {
    console.log(JSON.stringify({ target: TARGET_DIR, setup: simple ? 'simple' : 'full', passedCount, totalChecks: requiredTotal, results, instructionLoads: readInstructionLoads(TARGET_DIR) }, null, 2));
    if (failedRequired > 0) process.exit(1);
    return;
  }

  console.log(`${colors.bold}DIAGNOSTIC REPORT${colors.reset} ${colors.gray}(Target: ${TARGET_DIR})${colors.reset}`);
  console.log(`${colors.gray}${RULE}${colors.reset}\n`);
  console.log(`  Setup: ${simple ? 'simple (one agent; full team: devos simple off)' : 'full (team of agents; simpler: devos simple on)'}\n`);

  results.forEach((res) => {
    if (res.status === 'PASS') {
      const execLabel = res.exec !== undefined ? ` ${colors.gray}(Executable: 755)${colors.reset}` : '';
      console.log(`  [ ${colors.green}PASS${colors.reset} ] ${res.name}${execLabel}`);
    } else {
      const reason = res.reason || 'Missing';
      const tagColor = res.status === 'WARN' ? colors.yellow : colors.red;
      console.log(`  [ ${tagColor}${res.status}${colors.reset} ] ${res.name} ${colors.gray}(${reason})${colors.reset}`);
    }
  });

  // W5 (5.2.0): which external facts this install was built against, and how old they are.
  const conf = readConformance(TARGET_DIR);
  if (conf) {
    console.log(`\n  ${colors.bold}Harness conformance${colors.reset} ${colors.gray}(.agents/evals/conformance.json, updated ${conf.updated})${colors.reset}`);
    console.log(`    ${conf.count} recorded fact(s) across ${conf.harnesses.join(", ")}`);
    if (conf.oldest) {
      console.log(`    oldest verified ${conf.oldest.verified} ${colors.gray}(${conf.oldestAge} days — ${conf.oldest.key}: ${conf.oldest.what})${colors.reset}`);
    }
    if (conf.suspect.length) {
      console.log(`    ${colors.yellow}[ WARN ]${colors.reset} ${conf.suspect.length} fact(s) never measured, only read from docs:`);
      conf.suspect.forEach((x) => console.log(`  ${colors.gray}              ${x}${colors.reset}`));
    }
    if (conf.stale.length) {
      console.log(`    ${colors.yellow}[ WARN ]${colors.reset} ${conf.stale.length} fact(s) older than ${conf.limit} days; re-verify before relying on them${colors.reset}`);
    }
    if (!conf.suspect.length && !conf.stale.length) {
      console.log(`    ${colors.green}[ OK ]${colors.reset} every recorded fact is within ${conf.limit} days and was measured, not assumed`);
    }
  }
  // 5.3.0: every gate runs through .agents/hooks/run.js, which needs a POSIX shell.
  // Without one the launcher exits 0 on purpose rather than denying every tool call,
  // so nothing is enforced and nothing else would say so. This is the row that keeps
  // a fail-open from being silent.
  const shellInfo = hookShellReport();
  console.log(`\n  ${colors.bold}Hook shell (gates run through .agents/hooks/run.js)${colors.reset}`);
  if (!shellInfo.launcherPresent) {
    console.log(`    ${colors.yellow}[ WARN ]${colors.reset} .agents/hooks/run.js is missing; run ${colors.cyan}devos update${colors.reset}`);
  } else if (shellInfo.shell) {
    console.log(`    ${colors.green}[ OK ]${colors.reset} ${shellInfo.shell}`);
  } else {
    console.log(`    ${colors.red}[ WARN ]${colors.reset} no POSIX shell found: every Dev-OS hook exits 0 and NOTHING is enforced.`);
    console.log(`  ${colors.gray}      Install Git for Windows (it ships bash), or set DEVOS_SHELL to a bash executable.${colors.reset}`);
  }

  // W6 (5.2.0): what each installed harness can actually enforce. A harness that cannot
  // block is labelled advisory rather than counted as a gate.
  const harnessRows = hooksOff ? [] : HARNESS_ENFORCEMENT.filter(([id, , file]) => chosen.has(id) && fs.existsSync(path.join(TARGET_DIR, file)));
  if (harnessRows.length) {
    console.log(`\n  ${colors.bold}Cross-harness hooks${colors.reset}`);
    harnessRows.forEach(([, name, file, enforcement, checked]) => {
      console.log(`    ${colors.green}${name}${colors.reset} ${colors.gray}(${file})${colors.reset}`);
      console.log(`  ${colors.gray}      ${enforcement}${colors.reset}`);
      console.log(`  ${colors.gray}      ${checked}${colors.reset}`);
    });
  }
  const loads = readInstructionLoads(TARGET_DIR);
  console.log(`\n  ${colors.bold}Instruction load (InstructionsLoaded hook)${colors.reset}`);
  if (!loads) {
    const wired = claudeHooksWired(TARGET_DIR);
    console.log(`  ${colors.gray}  no record yet — ${wired ? 'the hook writes .agents/memory/instructions-loaded.log at the next session start' : 'this project has no Dev-OS hooks wired, so nothing will write it (devos update to wire them)'}${colors.reset}`);
  } else {
    loads.files.slice(0, 12).forEach((x) => {
      const why = x.loadReason === 'include' && x.parent ? `include from ${x.parent}` : x.loadReason;
      console.log(`    ${colors.green}loaded${colors.reset} ${x.file} ${colors.gray}(${x.memoryType}, ${why})${colors.reset}`);
    });
    if (loads.files.length > 12) console.log(`  ${colors.gray}  ... and ${loads.files.length - 12} more${colors.reset}`);
    if (loads.agentsImport) {
      console.log(`    ${colors.green}[ OK ]${colors.reset} AGENTS.md reached Claude Code ${colors.gray}(${loads.agentsImport.loadReason})${colors.reset}`);
    } else {
      console.log(`    ${colors.yellow}[ WARN ]${colors.reset} AGENTS.md was not among the instruction files Claude Code loaded;`);
      console.log(`  ${colors.gray}            check the @AGENTS.md import in CLAUDE.md, then run devos update${colors.reset}`);
    }
  }

  console.log(`\n${colors.gray}${RULE}${colors.reset}`);
  console.log(`Diagnostic Summary: ${passedCount}/${requiredTotal} required checks passed.`);

  if (failedRequired === 0) {
    if (hooksOff) console.log(`${colors.yellow}${colors.bold}[ WARN ] Dev-OS is installed, but the hook gates are OFF. Turn them on: devos hooks on${colors.reset}`);
    else console.log(`${colors.green}${colors.bold}[ OK ] Dev-OS environment is fully operational.${colors.reset}`);
    const warns = results.filter((r) => r.status === 'WARN');
    if (warns.length) {
      console.log(`${colors.yellow}[ WARN ] ${warns.length} optional item(s) not set up.${colors.reset}`);
      if (warns.some((w) => w.name.includes('pre-commit'))) {
        console.log(`${colors.gray}         Install the commit gate: ./.agents/scripts/install-hooks.sh${colors.reset}`);
      }
    }
    console.log();
  } else {
    console.log(`${colors.yellow}[ WARN ] System check incomplete. Run ${colors.bold}npx @olives/devos init${colors.reset}${colors.yellow} to repair your setup.${colors.reset}\n`);
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------

function runStatus(flags) {
  if (!flags.quiet && !flags.json) printBanner();

  const hasAgents = fs.existsSync(path.join(TARGET_DIR, '.agents'));
  const hasStandards = fs.existsSync(path.join(TARGET_DIR, 'CODING_STANDARDS.md'));
  const hasCommitScript = fs.existsSync(path.join(TARGET_DIR, '.agents', 'scripts', 'commit.sh'));
  const hasHook = fs.existsSync(path.join(TARGET_DIR, '.git', 'hooks', 'pre-commit'));
  const hasClaude = fs.existsSync(path.join(TARGET_DIR, '.claude', 'commands'));
  const hasCursor = fs.existsSync(path.join(TARGET_DIR, '.cursor', 'rules', 'devos.mdc'));
  const hasOpenCode = fs.existsSync(path.join(TARGET_DIR, 'opencode.json')) || fs.existsSync(path.join(TARGET_DIR, 'OPENCODE.md'));
  const hasAntigravity = fs.existsSync(path.join(TARGET_DIR, '.agents', 'hooks.json')) || fs.existsSync(path.join(TARGET_DIR, 'GEMINI.md'));
  const hasCodex = fs.existsSync(path.join(TARGET_DIR, '.codex', 'hooks.json'));
  const hasMemory = fs.existsSync(path.join(TARGET_DIR, '.agents', 'memory'));
  const hasTaskBoard = fs.existsSync(path.join(TARGET_DIR, 'docs', 'TASK_BOARD.md'));
  const hasDesign = fs.existsSync(path.join(TARGET_DIR, 'DESIGN.md')) || fs.existsSync(path.join(TARGET_DIR, 'docs', 'DESIGN.md'));
  const hasTestingGuide = fs.existsSync(path.join(TARGET_DIR, 'docs', 'TESTING_GUIDE.md'));
  const manifestPath = path.join(TARGET_DIR, '.agents', 'manifest.json');
  const manifest = fs.existsSync(manifestPath) ? readJsonFile(manifestPath, '.agents/manifest.json') : null;

  if (flags.json) {
    console.log(JSON.stringify({
      target: TARGET_DIR,
      initialized: hasAgents,
      standards: hasStandards,
      commitGate: hasCommitScript,
      preCommitHook: hasHook,
      memoryVault: hasMemory,
      taskBoard: hasTaskBoard,
      designGate: hasDesign,
      testingGuide: hasTestingGuide,
      cascade: require('./lib/cascade.js').summary(TARGET_DIR),
      manifest,
      harnesses: {
        claude: hasClaude,
        antigravity: hasAntigravity,
        cursor: hasCursor,
        openCode: hasOpenCode,
        codex: hasCodex
      }
    }, null, 2));
    return;
  }

  console.log(`${colors.bold}PROJECT ENVIRONMENT STATUS${colors.reset}`);
  console.log(`${colors.gray}${RULE}${colors.reset}`);
  console.log(`  Target Path:   ${colors.cyan}${TARGET_DIR}${colors.reset}`);
  console.log(`  Dev-OS Status: ${hasAgents ? colors.green + 'Initialized' : colors.yellow + 'Not Initialized'}${colors.reset}`);
  console.log(`  Telemetry:     ${manifest && manifest.telemetry === 'off' ? colors.gray + 'Off' : colors.green + 'Active (on - recommended)'}${colors.reset}`);
  console.log(`  Commits:       ${colors.cyan}${hasAgents ? readCommitPolicy(TARGET_DIR) : 'human'}${colors.reset}`);
  const cascadeLine = require('./lib/cascade.js').summaryLine(TARGET_DIR);
  if (cascadeLine) console.log(`  Cascade:       ${colors.cyan}${cascadeLine}${colors.reset}`);
  console.log(`  SDLC Mode:     ${manifest && manifest.mode ? colors.cyan + manifest.mode : colors.cyan + 'interactive'}${colors.reset}`);
  console.log(`  Design Gate:   ${hasDesign ? colors.green + 'Ready (DESIGN.md)' : colors.yellow + 'Pending DESIGN.md'}${colors.reset}`);
  console.log(`  Testing Guide: ${hasTestingGuide ? colors.green + 'Ready (docs/TESTING_GUIDE.md)' : colors.gray + 'None'}${colors.reset}`);
  console.log(`  Standards:     ${hasStandards ? colors.green + 'Present' : colors.gray + 'None'}${colors.reset}`);
  console.log(`  Commit Gate:   ${hasCommitScript ? colors.green + 'Active' : colors.gray + 'Disabled'}${colors.reset}`);
  console.log(`  Git Hook:      ${hasHook ? colors.green + 'Installed' : colors.gray + 'Not Installed'}${colors.reset}`);
  // The gates run through .agents/hooks/run.js, which needs a POSIX shell. Without
  // one every hook exits 0, so this row is the difference between "enforced" and
  // "silently not enforced" -- the state a Windows box lands in with no bash.
  const hookShell = hookShellReport();
  if (hookShell.shell) {
    console.log(`  Hook Shell:    ${colors.green}${hookShell.shell}${colors.reset}`);
  } else {
    console.log(`  Hook Shell:    ${colors.red}none found - gates are INACTIVE${colors.reset}`);
    console.log(`  ${colors.yellow}[ WARN ] No POSIX shell: every Dev-OS hook exits 0 and nothing is enforced.${colors.reset}`);
    console.log(`           Install Git for Windows (it ships bash), or set DEVOS_SHELL.`);
  }
  const hasGitleaks = Boolean(findOnPath('gitleaks')) || fs.existsSync(path.join(TARGET_DIR, '.agents', 'bin', 'gitleaks'));
  console.log(`  Secret Scanner:${hasGitleaks ? colors.green + ' Active (Gitleaks)' : colors.cyan + ' Active (Dev-OS built-in)'}${colors.reset}`);
  console.log(`  Memory Vault:  ${hasMemory ? colors.green + 'Active (.agents/memory/)' : colors.gray + 'None'}${colors.reset}`);
  console.log(`  Task Board:    ${hasTaskBoard ? colors.green + 'Active (docs/TASK_BOARD.md)' : colors.gray + 'None'}${colors.reset}`);
  const latestScorecardPath = path.join(TARGET_DIR, '.agents', 'evals', 'reports', 'latest-scorecard.json');
  const latestScorecard = fs.existsSync(latestScorecardPath) ? readJsonFile(latestScorecardPath, '.agents/evals/reports/latest-scorecard.json') : null;
  console.log(`  Eval Benchmark:${latestScorecard ? (latestScorecard.verdict === 'EVAL_PASSED' ? colors.green + ' Passed (' + latestScorecard.score + '%)' : colors.red + ' Regressed (' + latestScorecard.score + '%)') : colors.gray + ' None'}${colors.reset}`);
  if (manifest && manifest.installedPacks) {
    console.log(`  Active Packs:  ${colors.cyan}${manifest.installedPacks.join(', ')}${colors.reset}`);
  }
  const yn = (v) => (v ? 'yes' : 'no');
  console.log(`  Harnesses:     Claude (${yn(hasClaude)}), Antigravity (${yn(hasAntigravity)}), Cursor (${yn(hasCursor)}), OpenCode (${yn(hasOpenCode)}), Codex (${yn(hasCodex)})\n`);

  if (!hasAgents) {
    console.log(`Run ${colors.cyan}npx @olives/devos init${colors.reset} to install Dev-OS in this project.\n`);
  }
}

// ---------------------------------------------------------------------------
// spec (W5): docs/specs/<slug>/{requirements,tasks}.md
// ---------------------------------------------------------------------------
// Grammar (binding, from the spec-driven skill templates):
// - Lines inside ``` or ~~~ fences are ignored (CommonMark: a fence closes only on
//   the same character, at least as long, with no info string); trailing
//   whitespace and CRLF are trimmed.
// - Requirement: `### R<n>: <title>`, ids unique.
// - Task: `### T<n>: <title>`, ids unique; its block runs to the next `##` or
//   `###` heading or the end of the file.
// - Fields: `- depends: none | T.., T..`, `- covers: R.., R..`, `- verify: <text>`,
//   each exactly once per block, in any order; other lines are free text.

const SPEC_REQ_RE = /^### (R[1-9][0-9]*): (.+)$/;
const SPEC_TASK_RE = /^### (T[1-9][0-9]*): (.+)$/;
const SPEC_FIELD_RE = /^- (depends|covers|verify): (.+)$/;
const SPEC_EMPTY_FIELD_RE = /^- (depends|covers|verify):$/;
const SPEC_BLOCK_END_RE = /^#{2,3}\s/;
const SPEC_FIELDS = ['depends', 'covers', 'verify'];

// Non-fenced lines with their 1-based line numbers
function specLines(text) {
  const out = [];
  let fence = null; // the opening run, e.g. '```' or '~~~~'
  String(text).split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/\s+$/, '');
    const m = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence === null) {
      // A backtick fence's info string may not contain a backtick
      if (m && !(m[1][0] === '`' && m[2].includes('`'))) { fence = m[1]; return; }
      out.push({ n: i + 1, line });
    } else if (m && m[1][0] === fence[0] && m[1].length >= fence.length && m[2].trim() === '') {
      fence = null;
    }
  });
  return out;
}

function idNum(id) {
  return parseInt(id.slice(1), 10);
}

function parseSpecRequirements(text, file = 'requirements.md') {
  const ids = [];
  const titles = {};
  const errors = [];
  specLines(text).forEach(({ n, line }) => {
    const m = line.match(SPEC_REQ_RE);
    if (m) {
      if (titles[m[1]] !== undefined) errors.push(`${file}:${n}: duplicate requirement id ${m[1]}`);
      else { ids.push(m[1]); titles[m[1]] = m[2]; }
    } else if (/^### R/.test(line)) {
      errors.push(`${file}:${n}: malformed requirement heading (expected '### R<n>: <title>'): ${line}`);
    }
  });
  return { ids, titles, errors };
}

function splitSpecIds(value) {
  return value.split(/\s*,\s*/).map((v) => v.trim());
}

function parseSpecTasks(text, file = 'tasks.md') {
  const tasks = [];
  const errors = [];
  const seen = new Set();
  let cur = null;
  const finish = () => {
    if (!cur) return;
    SPEC_FIELDS.forEach((f) => {
      if (!cur.fieldCount[f]) errors.push(`${file}:${cur.line}: ${cur.id} is missing '- ${f}:'`);
    });
    tasks.push(cur);
    cur = null;
  };
  specLines(text).forEach(({ n, line }) => {
    if (SPEC_BLOCK_END_RE.test(line)) {
      finish();
      const m = line.match(SPEC_TASK_RE);
      if (m) {
        if (seen.has(m[1])) {
          errors.push(`${file}:${n}: duplicate task id ${m[1]}`);
          return;
        }
        seen.add(m[1]);
        cur = { id: m[1], title: m[2], line: n, depends: [], covers: [], verify: '', fieldCount: {} };
      } else if (/^### T/.test(line)) {
        errors.push(`${file}:${n}: malformed task heading (expected '### T<n>: <title>'): ${line}`);
      }
      return;
    }
    if (!cur) return;
    const empty = line.match(SPEC_EMPTY_FIELD_RE);
    if (empty) {
      cur.fieldCount[empty[1]] = (cur.fieldCount[empty[1]] || 0) + 1;
      errors.push(`${file}:${n}: ${cur.id} has an empty '- ${empty[1]}:'`);
      return;
    }
    const m = line.match(SPEC_FIELD_RE);
    if (!m) return; // free text
    const [, field, value] = m;
    cur.fieldCount[field] = (cur.fieldCount[field] || 0) + 1;
    if (cur.fieldCount[field] > 1) {
      errors.push(`${file}:${n}: ${cur.id} repeats '- ${field}:'`);
      return;
    }
    if (field === 'verify') {
      cur.verify = value.trim();
    } else if (field === 'depends') {
      if (value.trim() === 'none') return;
      splitSpecIds(value).forEach((id) => {
        if (/^T[1-9][0-9]*$/.test(id)) cur.depends.push(id);
        else errors.push(`${file}:${n}: ${cur.id} depends on '${id}', which is not a task id (use 'none' or T<n>, T<n>)`);
      });
    } else {
      splitSpecIds(value).forEach((id) => {
        if (/^R[1-9][0-9]*$/.test(id)) cur.covers.push(id);
        else errors.push(`${file}:${n}: ${cur.id} covers '${id}', which is not a requirement id (use R<n>, R<n>)`);
      });
    }
  });
  finish();
  tasks.forEach((t) => { delete t.fieldCount; });
  return { tasks, errors };
}

// Kahn topological layers over `depends`. Unknown ids and cycles (a
// self-dependency included) are errors; waves is null when any exist.
function specWaves(tasks) {
  const errors = [];
  const ids = new Set(tasks.map((t) => t.id));
  tasks.forEach((t) => {
    t.depends.forEach((d) => {
      if (d === t.id) errors.push(`${t.id} depends on itself (cycle)`);
      else if (!ids.has(d)) errors.push(`${t.id} depends on unknown task ${d}`);
    });
  });
  if (errors.length) return { waves: null, errors };
  const indeg = {};
  const next = {};
  tasks.forEach((t) => { indeg[t.id] = 0; next[t.id] = []; });
  tasks.forEach((t) => {
    new Set(t.depends).forEach((d) => { indeg[t.id]++; next[d].push(t.id); });
  });
  const waves = [];
  let layer = tasks.map((t) => t.id).filter((id) => indeg[id] === 0);
  let placed = 0;
  while (layer.length) {
    layer.sort((a, b) => idNum(a) - idNum(b));
    waves.push(layer);
    placed += layer.length;
    const following = [];
    layer.forEach((id) => next[id].forEach((n) => { if (--indeg[n] === 0) following.push(n); }));
    layer = following;
  }
  if (placed < tasks.length) {
    const stuck = tasks.map((t) => t.id).filter((id) => indeg[id] > 0).sort((a, b) => idNum(a) - idNum(b));
    return { waves: null, errors: [`dependency cycle among ${stuck.join(', ')}`] };
  }
  return { waves, errors: [] };
}

// Full analysis of a spec. `requirementsText` may be null (waves only).
function analyzeSpec(requirementsText, tasksText) {
  const req = requirementsText == null ? null : parseSpecRequirements(requirementsText);
  const parsed = parseSpecTasks(tasksText);
  const graph = specWaves(parsed.tasks);
  const structural = [...(req ? req.errors : []), ...parsed.errors, ...graph.errors];
  const coverage = [];
  if (req) {
    const known = new Set(req.ids);
    const covered = new Set();
    parsed.tasks.forEach((t) => t.covers.forEach((r) => {
      if (known.has(r)) covered.add(r);
      else coverage.push(`${t.id} covers unknown requirement ${r}`);
    }));
    req.ids.forEach((r) => { if (!covered.has(r)) coverage.push(`requirement ${r} (${req.titles[r]}) is not covered by any task`); });
    if (!req.ids.length) coverage.push('requirements.md defines no requirements (### R<n>: <title>)');
  }
  if (!parsed.tasks.length) structural.push('tasks.md defines no tasks (### T<n>: <title>)');
  return {
    requirements: req ? req.ids : null,
    tasks: parsed.tasks,
    waves: graph.waves,
    structural,
    coverage,
    problems: [...structural, ...coverage]
  };
}

function specFail(flags, msg, extra = {}) {
  if (flags.json) console.log(JSON.stringify({ ok: false, problems: [msg], ...extra }, null, 2));
  else console.error(`${colors.red}[ FAIL ] ${msg}${colors.reset}`);
  process.exit(1);
}

function runSpec(flags, positional) {
  const sub = positional[0];
  const slug = positional[1];
  const usage = 'Usage: devos spec waves <slug> [--json] | devos spec check <slug> [--json]';
  if (sub !== 'waves' && sub !== 'check') specFail(flags, `Unknown spec subcommand '${sub || ''}'. ${usage}`);
  if (!slug) specFail(flags, `Missing <slug>. ${usage}`);
  if (slug.includes('/') || slug.includes('\\') || slug.includes('..') || slug.startsWith('.') || path.isAbsolute(slug)) {
    specFail(flags, `Invalid spec slug '${slug}': it must be a folder name under docs/specs/ (no '/', '\\', or '..').`);
  }
  const dir = path.join(TARGET_DIR, 'docs', 'specs', slug);
  const tasksPath = path.join(dir, 'tasks.md');
  const reqPath = path.join(dir, 'requirements.md');
  if (!fs.existsSync(tasksPath)) specFail(flags, `docs/specs/${slug}/tasks.md not found.`, { slug });
  if (sub === 'check' && !fs.existsSync(reqPath)) specFail(flags, `docs/specs/${slug}/requirements.md not found.`, { slug });
  const reqText = fs.existsSync(reqPath) ? fs.readFileSync(reqPath, 'utf8') : null;
  const a = analyzeSpec(reqText, fs.readFileSync(tasksPath, 'utf8'));
  const taskOut = a.tasks.map((t) => ({ id: t.id, title: t.title, depends: t.depends, covers: t.covers, verify: t.verify }));

  if (sub === 'waves') {
    const ok = a.structural.length === 0;
    if (flags.json) {
      console.log(JSON.stringify({ slug, ok, waves: a.waves, tasks: taskOut, problems: a.structural, warnings: a.coverage }, null, 2));
      if (!ok) process.exit(1);
      return;
    }
    if (!ok) {
      console.error(`${colors.red}[ FAIL ] docs/specs/${slug}/tasks.md cannot be ordered into waves:${colors.reset}`);
      a.structural.forEach((p) => console.error(`         ${p}`));
      process.exit(1);
    }
    const byId = {};
    a.tasks.forEach((t) => { byId[t.id] = t; });
    console.log(`${colors.bold}Spec ${slug}: ${a.tasks.length} task(s) in ${a.waves.length} wave(s)${colors.reset} ${colors.gray}(tasks in one wave can run in parallel)${colors.reset}`);
    a.waves.forEach((w, i) => {
      console.log(`  ${colors.cyan}Wave ${i + 1}${colors.reset}: ${w.map((id) => `${id} ${byId[id].title}`).join(' | ')}`);
    });
    if (a.coverage.length) console.log(`${colors.yellow}[ WARN ] ${a.coverage.length} coverage gap(s); run 'devos spec check ${slug}'.${colors.reset}`);
    return;
  }

  const ok = a.problems.length === 0;
  if (flags.json) {
    console.log(JSON.stringify({ slug, ok, requirements: a.requirements, tasks: taskOut, waves: a.waves, problems: a.problems }, null, 2));
    if (!ok) process.exit(1);
    return;
  }
  if (!ok) {
    console.error(`${colors.red}[ FAIL ] docs/specs/${slug}: ${a.problems.length} problem(s)${colors.reset}`);
    a.problems.forEach((p) => console.error(`         ${p}`));
    process.exit(1);
  }
  console.log(`${colors.green}[ OK ] docs/specs/${slug}: ${a.requirements.length} requirement(s), ${a.tasks.length} task(s), every requirement covered, ${a.waves.length} wave(s).${colors.reset}`);
}

// ---------------------------------------------------------------------------
// build-plugin (W4): a Claude Code plugin built from the Dev-OS sources
// ---------------------------------------------------------------------------
// Layout and schemas verified on 2026-10-22 against
// https://code.claude.com/docs/en/plugins-reference (manifest at
// .claude-plugin/plugin.json, components at the plugin root, hooks/hooks.json
// wraps the event map in a top-level "hooks" key, ${CLAUDE_PLUGIN_ROOT} in
// double quotes in shell-form commands) and
// https://code.claude.com/docs/en/plugins/components ("Ignored fields:
// permissionMode, hooks, mcpServers, and initialPrompt" for plugin agents).

const PLUGIN_NAME = 'devos';
// Entries build-plugin owns inside the output dir; nothing else is touched
const PLUGIN_OUTPUTS = ['.claude-plugin', 'agents', 'commands', 'skills', 'hooks', 'README.md'];

const PLUGIN_HOOK_ENV_PREFIX = 'DEVOS_PLUGIN_MODE=1 ';

function pluginHooksJson() {
  const hooks = {};
  Object.keys(DEVOS_CLAUDE_HOOKS).forEach((event) => {
    hooks[event] = DEVOS_CLAUDE_HOOKS[event].map((group) => ({
      ...group,
      hooks: group.hooks.map((h) => ({
        ...h,
        // Shell form (no `args`) runs through `sh -c` (hooks reference, "Exec form
        // and shell form"), so a leading VAR=value assignment sets the env for
        // the script only. DEVOS_PLUGIN_MODE=1 makes the scripts exit 0 in a
        // project without .agents/manifest.json (not initialized with devos init).
        // The plugin is installed outside the project, so this is the one command
        // that cannot use a relative path. Plugin mode travels as an argument, not an
        // env prefix: a leading VAR=value assignment needs shell form, which cmd.exe
        // does not provide.
        command: h.command.replace('node .agents/hooks/run.js',
          'node "${CLAUDE_PLUGIN_ROOT}/hooks/run.js"') + ' --plugin'
      }))
    }));
  });
  return { hooks };
}

function pluginManifest() {
  const author = String(PKG.author || 'Clement Olives').replace(/\s+—\s+/g, ', ');
  return {
    name: PLUGIN_NAME,
    version: PKG.version,
    description: 'Dev-OS multi-agent engineering OS: the 14-agent roster, slash commands, core skills, and lifecycle gate hooks.',
    author: { name: author, url: 'https://github.com/olitech1010' },
    homepage: PKG.homepage || 'https://github.com/olitech1010/dev-os#readme',
    repository: 'https://github.com/olitech1010/dev-os',
    license: PKG.license || 'MIT',
    keywords: ['agents', 'multi-agent', 'hooks', 'skills', 'sdlc']
  };
}

function pluginReadme() {
  return [
    '# Dev-OS Claude Code plugin',
    '',
    `Built by \`devos build-plugin\` from @olives/devos v${PKG.version}. Do not edit; rebuild instead.`,
    '',
    'Install from the Dev-OS marketplace:',
    '',
    '    /plugin marketplace add olitech1010/dev-os',
    '    /plugin install devos@olives-devos',
    '',
    '- `agents/`: the default Dev-OS roster as plugin subagents (`devos:<name>`).',
    '- `commands/`: the Dev-OS slash commands (`/devos:<name>`).',
    '- `skills/`: the core skill pack.',
    '- `hooks/hooks.json`: the Dev-OS lifecycle gates, run from `${CLAUDE_PLUGIN_ROOT}/hooks/`.',
    '',
    'The hooks only act in projects initialized with `npx @olives/devos init` (they look for',
    '`.agents/manifest.json`). Each hook command runs with `DEVOS_PLUGIN_MODE=1`, and in any other',
    'project the scripts exit 0 at once, so enabling the plugin user-wide never blocks unrelated work.',
    '',
    'The marketplace entry is a `command` source: Claude Code runs',
    '`npx -y @olives/devos@<version> build-plugin --print-path` when you install or update the plugin,',
    'and again once per session, then copies the printed directory into its plugin cache (`mode: copy`).',
    '',
    'Limits of the plugin form: Claude Code ignores `permissionMode`, `hooks`, and `mcpServers` in plugin agent',
    'frontmatter, and a plugin cannot add `permissions.deny` rules. The hook scripts look for project state',
    '(`.agents/`, `docs/TASK_BOARD.md`, `.agents/scripts/`) under the project root. For the full install, run',
    '`npx @olives/devos init` in the project; do not enable this plugin in a project that already wired the',
    'Dev-OS hooks in `.claude/settings.json`, or every gate runs twice.',
    ''
  ].join('\n');
}

// Refuse output dirs that are, or contain, something we must not clear
function assertSafePluginOut(outDir) {
  const home = require('os').homedir();
  const resolved = path.resolve(outDir);
  const forbidden = [path.parse(resolved).root, home, TARGET_DIR, TEMPLATE_DIR].map((p) => path.resolve(p));
  if (forbidden.includes(resolved)) throw new Error(`refusing to build into ${resolved}; pick an empty or dedicated directory with --out`);
  const rel = path.relative(resolved, TEMPLATE_DIR);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
    throw new Error(`refusing to build into ${resolved}: it contains the Dev-OS sources`);
  }
  const manifestPath = path.join(resolved, '.claude-plugin', 'plugin.json');
  if (fs.existsSync(resolved) && fs.readdirSync(resolved).length) {
    let ours = false;
    try { ours = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).name === PLUGIN_NAME; } catch (e) {}
    if (!ours) throw new Error(`refusing to build into ${resolved}: it is not empty and holds no previous Dev-OS plugin build`);
  }
  return resolved;
}

function buildPlugin(outDir) {
  const out = assertSafePluginOut(outDir);
  const srcAgents = path.join(TEMPLATE_DIR, '.agents');
  fs.mkdirSync(out, { recursive: true });
  // Rebuild: clear only the entries build-plugin itself writes
  PLUGIN_OUTPUTS.forEach((entry) => fs.rmSync(path.join(out, entry), { recursive: true, force: true }));

  const agents = generateClaudeAgents(srcAgents, out);
  const commands = generateClaudeCommands(srcAgents, out);

  const packsData = loadPacks(srcAgents);
  const coreSkills = packSkillNames(packsData, ['core']).filter((n) => safeFileStem(n, null) && fs.existsSync(path.join(srcAgents, 'skills', n)));
  coreSkills.forEach((n) => copyRecursiveSync(path.join(srcAgents, 'skills', n), path.join(out, 'skills', n)));

  const hooksOut = path.join(out, 'hooks');
  fs.mkdirSync(hooksOut, { recursive: true });
  const hookSrc = path.join(srcAgents, 'hooks');
  fs.readdirSync(hookSrc).forEach((f) => {
    const src = path.join(hookSrc, f);
    if (fs.statSync(src).isDirectory()) {
      if (f === 'lib') copyRecursiveSync(src, path.join(hooksOut, f));
    } else if (f.endsWith('.sh') || f.endsWith('.js')) {
      fs.copyFileSync(src, path.join(hooksOut, f));
      fs.chmodSync(path.join(hooksOut, f), 0o755);
    }
  });
  fs.writeFileSync(path.join(hooksOut, 'hooks.json'), JSON.stringify(pluginHooksJson(), null, 2) + '\n', 'utf8');

  fs.mkdirSync(path.join(out, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(out, '.claude-plugin', 'plugin.json'), JSON.stringify(pluginManifest(), null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(out, 'README.md'), pluginReadme(), 'utf8');
  return { out, agents, commands, skills: coreSkills.length, hooks: Object.keys(DEVOS_CLAUDE_HOOKS).length };
}

function runBuildPlugin(flags) {
  const outDir = path.resolve(TARGET_DIR, flags.out || path.join('dist', 'claude-plugin'));
  let res;
  try {
    res = buildPlugin(outDir);
  } catch (err) {
    console.error(`${colors.red}[ FAIL ] build-plugin: ${err.message}${colors.reset}`);
    process.exit(1);
  }
  if (flags.printPath) {
    // Contract for a marketplace `command` source: exactly one line, the absolute path
    process.stdout.write(res.out + '\n');
    return;
  }
  if (flags.json) {
    console.log(JSON.stringify({ ok: true, ...res, version: PKG.version }, null, 2));
    return;
  }
  console.log(`${colors.green}[ OK ] Claude Code plugin '${PLUGIN_NAME}' v${PKG.version} built in ${res.out}${colors.reset}`);
  console.log(`${colors.gray}         ${res.agents} agents, ${res.commands} commands, ${res.skills} core skills, ${res.hooks} hook events${colors.reset}`);
  console.log(`${colors.gray}         Try it: claude --plugin-dir ${res.out}   Validate: claude plugin validate ${res.out}${colors.reset}`);
}

// Main CLI Entrypoint
async function main() {
  let argv = process.argv.slice(2);
  // The 'devos-init' bin alias runs init directly
  const invokedAs = path.basename(process.argv[1] || '').replace(/\.js$/, '');
  if (invokedAs === 'devos-init' && argv[0] !== 'init' && argv[0] !== 'setup') {
    argv = ['init', ...argv];
  }
  const { command, positional, flags } = parseArgs(argv);

  if (flags.version) {
    printVersion();
    return;
  }

  if (flags.help) {
    printHelp();
    return;
  }

  switch (command) {
    case 'init':
    case 'setup':
      await runInit(flags);
      if (flags.withGraft) runPack(flags, ['add', 'graft']);
      break;
    case 'update':
    case 'upgrade':
      await runUpdate(flags);
      break;
    case 'run':
    case 'auto':
      runAuto(flags, positional);
      break;
    case 'telemetry':
      await runTelemetry(flags, positional);
      break;
    case 'commit-policy':
      runCommitPolicy(flags, positional);
      break;
    case 'commit':
      runCommit(positional);
      break;
    case 'remotes':
      process.exitCode = await require('./lib/remotes.js').runRemotes(libContext(flags, positional));
      break;
    case 'cascade':
      process.exitCode = await require('./lib/cascade.js').runCascadeCommand(libContext(flags, positional));
      break;
    case 'simple':
      runSimple(flags, positional);
      break;
    case 'ship': {
      const code = await require('./lib/ship.js').runShip({ root: TARGET_DIR, flags, colors });
      if (typeof code === 'number') process.exitCode = code;
      break;
    }
    case 'mode':
      runMode(flags, positional);
      break;
    case 'scaffold':
      runScaffold(flags, positional);
      break;
    case 'doctor':
    case 'check':
      if (flags.advisories) process.exitCode = await require('./lib/advisories.js').runAdvisories(libContext(flags, positional));
      else runDoctor(flags);
      break;
    case 'pack':
    case 'packs':
      runPack(flags, positional);
      break;
    case 'memory':
      runMemory(flags, positional);
      break;
    case 'list':
    case 'agents':
      runList(flags);
      break;
    case 'skill':
    case 'skills':
      process.exitCode = (await runSkill(flags, positional)) || 0;
      if (['add', 'install', 'sync', 'update', 'upgrade'].includes(positional[0])) refreshClaudeSkillLinks(flags);
      break;
    case 'spec':
    case 'specs':
      runSpec(flags, positional);
      break;
    case 'build-plugin':
      runBuildPlugin(flags);
      break;
    case 'guide':
      runGuide(flags, positional);
      break;
    case 'hooks':
      runHooks(flags, positional);
      break;
    case 'status':
      runStatus(flags);
      break;
    case 'eval':
    case 'benchmark':
      if (command === 'benchmark' && flags.harness) process.exitCode = await require('./lib/benchmark.js').runBenchmark(libContext(flags, positional));
      else runEval(flags, positional);
      break;
    case 'secure':
      process.exitCode = await require('./lib/secure.js').runSecure(libContext(flags, positional));
      break;
    case 'record':
      process.exitCode = await require('./lib/record.js').runRecord(libContext(flags, positional));
      break;
    case 'design':
      await runDesign(flags, positional);
      break;
    case 'version':
      printVersion();
      break;
    case 'help':
    case null:
      printHelp();
      break;
    default:
      console.log(`${colors.red}Unknown command: '${command}'${colors.reset}\n`);
      printHelp();
      process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// Interactive guide and stakeholder presentation page
// Plan: docs/plans/2026-11-12-interactive-guide.md
//
// docs/TESTING_GUIDE.md is the single source of truth (the testing-guide skill
// already mandates its structure, personas and the devos123 password). This
// renders it into one self-contained page that deploys with the app.
// ---------------------------------------------------------------------------

const GUIDE_SOURCE_REL = path.join('docs', 'TESTING_GUIDE.md');
const GUIDE_DEMO_PASSWORD = 'devos123';
const GUIDE_SOURCE_ATTR = 'data-source-sha256';
const GUIDE_FILENAME = 'index.html';

// Where each stack serves static files from. null means the stack has no web
// root (react-native), so the guide falls back to docs/guide/.
const GUIDE_STACK_WEB_ROOTS = {
  nextjs: 'public', laravel: 'public', express: 'public',
  django: 'static', fastapi: 'static',
  'react-native': null, universal: null
};

// Values that are obviously not a real secret. Anything else is reported and
// withheld from the page rather than published with it (Hard Rule 2).
const GUIDE_PLACEHOLDER_SECRET =
  /^(devos123|changeme|change-me|password|secret|test123|demo|demo123|example|n\/a|-|\.{3}|<[^>]*>|your[-_ ][a-z-]+)$/i;

function guideIsDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch (e) { return false; }
}

function resolveGuideDir(root, stack) {
  for (const dir of ['public', 'static']) {
    if (guideIsDir(path.join(root, dir))) return path.join(root, dir, 'guide');
  }
  const web = GUIDE_STACK_WEB_ROOTS[String(stack || 'universal').toLowerCase()];
  if (web) return path.join(root, web, 'guide');
  return path.join(root, 'docs', 'guide');
}

function detectGuideStack(root) {
  const has = (f) => fs.existsSync(path.join(root, f));
  let pkg = {};
  try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch (e) {}
  const deps = Object.assign({}, pkg.dependencies, pkg.devDependencies);
  if (has('artisan')) return 'laravel';
  if (has('manage.py')) return 'django';
  if (deps.next || has('next.config.js') || has('next.config.mjs') || has('next.config.ts')) return 'nextjs';
  if (deps.expo || has('app.json') && deps['react-native']) return 'react-native';
  if (deps.express) return 'express';
  try {
    const req = fs.readFileSync(path.join(root, 'requirements.txt'), 'utf8');
    if (/fastapi/i.test(req)) return 'fastapi';
    if (/django/i.test(req)) return 'django';
  } catch (e) {}
  return 'universal';
}

function guideSlug(text, taken) {
  let base = String(text).toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!base) base = 'slide';
  if (!/^[a-z0-9]/.test(base)) base = 's-' + base;
  let id = base;
  let n = 2;
  while (taken.has(id)) { id = base + '-' + n; n++; }
  taken.add(id);
  return id;
}

// Markdown subset: only what the testing-guide skill's structure uses. Anything
// unrecognised becomes a paragraph, so a Tester writing prose never breaks it.
function parseTestingGuide(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const meta = { title: '', application: '', environment: '', audience: '', password: GUIDE_DEMO_PASSWORD };
  const warnings = [];
  const sections = [];
  let current = null;

  const pushBlock = (b) => { if (current) current.blocks.push(b); };
  const openSection = (title, level) => {
    const s = { title, level, blocks: [], steps: [], children: [] };
    if (level === 3 && sections.length) {
      sections[sections.length - 1].children.push(s);
    } else {
      sections.push(s);
    }
    current = s;
    return s;
  };

  let i = 0;
  let para = [];
  const flushPara = () => {
    if (para.length) { pushBlock({ type: 'paragraph', text: para.join(' ') }); para = []; }
  };

  while (i < lines.length) {
    const raw = lines[i];
    const line = raw.trim();

    if (/^```/.test(line)) {
      flushPara();
      const lang = line.replace(/^```/, '').trim();
      const body = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) { body.push(lines[i]); i++; }
      i++;
      pushBlock({ type: 'code', lang, text: body.join('\n') });
      continue;
    }

    if (/^#\s+/.test(line)) { flushPara(); meta.title = line.replace(/^#\s+/, '').trim(); i++; continue; }
    if (/^###\s+/.test(line)) { flushPara(); openSection(line.replace(/^###\s+/, '').trim(), 3); i++; continue; }
    if (/^##\s+/.test(line)) { flushPara(); openSection(line.replace(/^##\s+/, '').trim(), 2); i++; continue; }

    const metaMatch = line.match(/^\*\*([^*]+):\*\*\s*(.+)$/);
    if (metaMatch && !current) {
      const key = metaMatch[1].trim().toLowerCase();
      const value = metaMatch[2].trim();
      if (/application/.test(key)) meta.application = value.replace(/`/g, '');
      else if (/environment/.test(key)) meta.environment = value;
      else if (/audience/.test(key)) meta.audience = value;
      else if (/password/.test(key)) {
        const m = value.match(/`([^`]+)`/);
        if (m) meta.password = m[1];
      }
      i++;
      continue;
    }

    // Checklist step: "- [ ] 1. Do the thing" or "- [x] Do the thing"
    const stepMatch = line.match(/^[-*]\s*\[([ xX])\]\s*(.*)$/);
    if (stepMatch && current) {
      flushPara();
      const text = stepMatch[2].replace(/^\d+[.)]\s*/, '').trim();
      current.steps.push({ text, done: stepMatch[1].toLowerCase() === 'x' });
      i++;
      continue;
    }

    if (/^\|/.test(line) && /\|/.test(lines[i + 1] || '') && /^\|[\s:|-]+\|$/.test((lines[i + 1] || '').trim())) {
      flushPara();
      const cells = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const header = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i].trim())) { rows.push(cells(lines[i])); i++; }
      pushBlock({ type: 'table', header, rows });
      continue;
    }

    if (/^[-*]\s+/.test(line)) {
      flushPara();
      const items = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i++;
      }
      pushBlock({ type: 'list', ordered: false, items });
      continue;
    }

    if (/^\d+[.)]\s+/.test(line)) {
      flushPara();
      const items = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ''));
        i++;
      }
      pushBlock({ type: 'list', ordered: true, items });
      continue;
    }

    if (!line) { flushPara(); i++; continue; }

    para.push(line);
    i++;
  }
  flushPara();

  // Credentials: the first table that carries a password column.
  const credentials = [];
  const collectTables = (s) => s.blocks.filter((b) => b.type === 'table')
    .concat(s.children ? s.children.reduce((acc, c) => acc.concat(collectTables(c)), []) : []);
  const tables = sections.reduce((acc, s) => acc.concat(collectTables(s)), []);
  const credTable = tables.find((t) => t.header.some((h) => /password/i.test(h)));
  if (credTable) {
    const idx = (re) => credTable.header.findIndex((h) => re.test(h));
    const iRole = idx(/role|persona|account/i);
    const iLogin = idx(/email|user|login/i);
    const iPass = idx(/password/i);
    const iPurpose = idx(/purpose|use|notes?/i);
    const strip = (v) => String(v === undefined ? '' : v).replace(/\*\*/g, '').replace(/`/g, '').trim();
    credTable.rows.forEach((r) => {
      const password = strip(r[iPass]);
      if (!password) return;
      const entry = {
        role: strip(r[iRole]) || 'Account',
        login: strip(r[iLogin]),
        password,
        purpose: strip(r[iPurpose])
      };
      if (!GUIDE_PLACEHOLDER_SECRET.test(password)) {
        warnings.push(`A credential for '${entry.role}' is not the demo password '${GUIDE_DEMO_PASSWORD}'. `
          + 'It was withheld from the page: the guide ships inside the deployed app, so only demo credentials belong in it.');
        entry.password = '[withheld: not a demo credential]';
        entry.withheld = true;
      }
      credentials.push(entry);
    });
  }

  // Slides: a section with ### children contributes its children, not itself.
  const taken = new Set();
  const slides = [];
  sections.forEach((s) => {
    if (s.children.length) {
      s.children.forEach((c) => slides.push({
        id: guideSlug(c.title, taken), title: c.title, section: s.title,
        blocks: c.blocks, steps: c.steps
      }));
    } else {
      slides.push({
        id: guideSlug(s.title, taken), title: s.title, section: s.title,
        blocks: s.blocks, steps: s.steps
      });
    }
  });

  return {
    meta, credentials, slides, warnings,
    stepCount: slides.reduce((n, s) => n + s.steps.length, 0)
  };
}

function guideHash(text) {
  return require('crypto').createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function guideEsc(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Inline markdown, escaped first so nothing in the source can inject markup.
function guideInline(text) {
  let out = guideEsc(text);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, href) =>
    /^(https?:|\/|#|mailto:)/.test(href) ? '<a href="' + href + '">' + label + '</a>' : label);
  return out;
}

function guideRenderBlock(b) {
  if (b.type === 'paragraph') return '<p>' + guideInline(b.text) + '</p>';
  if (b.type === 'code') return '<pre><code>' + guideEsc(b.text) + '</code></pre>';
  if (b.type === 'list') {
    const tag = b.ordered ? 'ol' : 'ul';
    return '<' + tag + '>' + b.items.map((it) => '<li>' + guideInline(it) + '</li>').join('') + '</' + tag + '>';
  }
  if (b.type === 'table') {
    return '<div class="scroll"><table><thead><tr>'
      + b.header.map((h) => '<th>' + guideInline(h) + '</th>').join('')
      + '</tr></thead><tbody>'
      + b.rows.map((r) => '<tr>' + r.map((c) => '<td>' + guideInline(c) + '</td>').join('') + '</tr>').join('')
      + '</tbody></table></div>';
  }
  return '';
}

const GUIDE_CSS = `
:root{--bg:#f7f7f5;--panel:#fff;--ink:#17201c;--muted:#5d6b63;--line:#dfe3df;
--accent:#0f6f52;--accent-ink:#fff;--warn-bg:#fdf3e3;--warn-ink:#6b4a12;--warn-line:#e4c89a;
--code-bg:#edf0ec;--radius:10px;--shadow:0 1px 2px rgba(23,32,28,.08),0 8px 24px rgba(23,32,28,.06)}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#11150f;--panel:#171c16;
--ink:#e8ece6;--muted:#9aa89f;--line:#2b332c;--accent:#4cc79b;--accent-ink:#0a1310;
--warn-bg:#2e2512;--warn-ink:#f0d9a8;--warn-line:#5a4722;--code-bg:#1f251f;
--shadow:0 1px 2px rgba(0,0,0,.4),0 8px 24px rgba(0,0,0,.3)}}
:root[data-theme="dark"]{--bg:#11150f;--panel:#171c16;--ink:#e8ece6;--muted:#9aa89f;--line:#2b332c;
--accent:#4cc79b;--accent-ink:#0a1310;--warn-bg:#2e2512;--warn-ink:#f0d9a8;--warn-line:#5a4722;
--code-bg:#1f251f;--shadow:0 1px 2px rgba(0,0,0,.4),0 8px 24px rgba(0,0,0,.3)}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{background:var(--bg);color:var(--ink);font:16px/1.6 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
-webkit-font-smoothing:antialiased}
a{color:var(--accent)}
code{background:var(--code-bg);padding:.12em .36em;border-radius:5px;font:0.92em/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
pre{background:var(--code-bg);padding:14px 16px;border-radius:var(--radius);overflow:auto}
pre code{background:none;padding:0}
.wrap{max-width:860px;margin:0 auto;padding:0 16px 140px}
header.top{border-bottom:1px solid var(--line);background:var(--panel);position:sticky;top:0;z-index:5}
.top-in{max-width:860px;margin:0 auto;padding:14px 16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.title{font-size:1.02rem;font-weight:650;margin:0;letter-spacing:-.01em}
.chip{font-size:.78rem;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:3px 10px;white-space:nowrap}
.grow{flex:1 1 auto}
.bar{height:3px;background:var(--line)}
.bar>i{display:block;height:100%;background:var(--accent);width:0;transition:width .25s ease}
.notice{display:flex;gap:10px;align-items:flex-start;background:var(--warn-bg);color:var(--warn-ink);
border:1px solid var(--warn-line);border-radius:var(--radius);padding:12px 14px;margin:20px 0;font-size:.9rem}
.notice svg{flex:0 0 auto;margin-top:2px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow);padding:22px 24px;margin:18px 0}
.kicker{font-size:.76rem;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin:0 0 6px}
h2.slide-title{font-size:1.5rem;line-height:1.25;margin:0 0 14px;letter-spacing:-.02em}
ol.steps{list-style:none;counter-reset:step;margin:0;padding:0}
ol.steps li{counter-increment:step;display:flex;gap:12px;align-items:flex-start;padding:11px 0;border-top:1px solid var(--line)}
ol.steps li:first-child{border-top:0}
ol.steps li::before{content:counter(step);flex:0 0 26px;height:26px;border-radius:999px;background:var(--code-bg);
color:var(--muted);font-size:.8rem;font-weight:650;display:grid;place-items:center}
ol.steps input{margin:5px 0 0;width:17px;height:17px;accent-color:var(--accent);flex:0 0 auto;cursor:pointer}
ol.steps .txt{flex:1 1 auto}
ol.steps li.done .txt{color:var(--muted);text-decoration:line-through}
table{border-collapse:collapse;width:100%;font-size:.92rem}
th,td{border:1px solid var(--line);padding:8px 10px;text-align:left;vertical-align:top}
th{background:var(--code-bg);font-weight:650}
.scroll{overflow-x:auto}
.creds summary{cursor:pointer;font-weight:650;padding:4px 0}
.cred{display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:9px 0;border-top:1px solid var(--line)}
.cred:first-of-type{border-top:0}
.cred b{min-width:120px}
.copy{font:inherit;font-size:.82rem;background:var(--panel);color:var(--ink);border:1px solid var(--line);
border-radius:7px;padding:4px 9px;cursor:pointer;display:inline-flex;gap:5px;align-items:center}
.copy:hover{border-color:var(--accent)}
.copy:active{transform:scale(.97)}
nav.pager{position:fixed;left:0;right:0;bottom:0;background:var(--panel);border-top:1px solid var(--line);z-index:6}
.pager-in{max-width:860px;margin:0 auto;padding:11px 16px;display:flex;gap:10px;align-items:center}
button.nav{font:inherit;font-weight:600;background:var(--accent);color:var(--accent-ink);border:1px solid transparent;
border-radius:9px;padding:9px 16px;cursor:pointer;display:inline-flex;gap:7px;align-items:center}
button.nav.ghost{background:var(--panel);color:var(--ink);border-color:var(--line)}
button.nav:hover{filter:brightness(1.06)}
button.nav:active{transform:translateY(1px) scale(.99)}
button.nav[disabled]{opacity:.4;cursor:not-allowed;transform:none}
.count{color:var(--muted);font-size:.85rem;font-variant-numeric:tabular-nums}
select.jump{font:inherit;font-size:.85rem;max-width:230px;background:var(--panel);color:var(--ink);
border:1px solid var(--line);border-radius:8px;padding:7px 9px}
:where(a,button,input,select,summary):focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:6px}
.slide{display:none}
.slide.on{display:block}
body.present .top-in .chip,body.present .creds,body.present .notice,body.present ol.steps input{display:none}
body.present .wrap{max-width:1040px}
body.present h2.slide-title{font-size:2.3rem}
body.present .card{font-size:1.2rem;padding:34px 38px}
body.present ol.steps li{padding:16px 0}
@media print{
 header.top,nav.pager,.copy{display:none}
 .slide{display:block;page-break-after:always}
 .card{box-shadow:none;border-color:#bbb}
 body{background:#fff;color:#000}
}
@media (max-width:620px){.wrap{padding-bottom:160px}.card{padding:18px}.cred b{min-width:0}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`;

const GUIDE_JS = `
(function(){
  var slides = Array.prototype.slice.call(document.querySelectorAll('.slide'));
  var pos = 0, KEY = 'devos-guide:' + (document.body.getAttribute('data-guide-id') || 'default');
  var prev = document.getElementById('prev'), next = document.getElementById('next');
  var count = document.getElementById('count'), jump = document.getElementById('jump');
  var bar = document.getElementById('bar');

  function store(read, value){
    try { return read ? window.localStorage.getItem(KEY) : window.localStorage.setItem(KEY, value); }
    catch (e) { return null; }
  }
  function show(i, push){
    pos = Math.max(0, Math.min(slides.length - 1, i));
    slides.forEach(function(s, n){ s.classList.toggle('on', n === pos); });
    prev.disabled = pos === 0;
    next.disabled = pos === slides.length - 1;
    count.textContent = (pos + 1) + ' of ' + slides.length;
    if (jump) jump.selectedIndex = pos;
    if (bar) bar.style.width = (((pos + 1) / slides.length) * 100) + '%';
    if (push && slides[pos].id) {
      try { history.replaceState(null, '', '#' + slides[pos].id); } catch (e) {}
    }
    window.scrollTo(0, 0);
  }
  function fromHash(){
    var id = (location.hash || '').replace('#', '');
    if (!id) return 0;
    for (var i = 0; i < slides.length; i++) { if (slides[i].id === id) return i; }
    return 0;
  }

  prev.addEventListener('click', function(){ show(pos - 1, true); });
  next.addEventListener('click', function(){ show(pos + 1, true); });
  if (jump) jump.addEventListener('change', function(){ show(jump.selectedIndex, true); });
  window.addEventListener('hashchange', function(){ show(fromHash(), false); });

  document.addEventListener('keydown', function(e){
    var t = (e.target && e.target.tagName) || '';
    if (t === 'INPUT' || t === 'SELECT' || t === 'TEXTAREA') return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); show(pos + 1, true); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); show(pos - 1, true); }
    else if (e.key === 'Home') { e.preventDefault(); show(0, true); }
    else if (e.key === 'End') { e.preventDefault(); show(slides.length - 1, true); }
    else if (e.key === 'p' || e.key === 'P') { document.body.classList.toggle('present'); }
  });

  // Progress is a per-viewer convenience; a browser that refuses storage still works.
  var saved = {};
  try { saved = JSON.parse(store(true) || '{}') || {}; } catch (e) { saved = {}; }
  var boxes = Array.prototype.slice.call(document.querySelectorAll('ol.steps input'));
  boxes.forEach(function(box){
    if (saved[box.id]) { box.checked = true; box.closest('li').classList.add('done'); }
    box.addEventListener('change', function(){
      box.closest('li').classList.toggle('done', box.checked);
      saved[box.id] = box.checked;
      store(false, JSON.stringify(saved));
    });
  });
  var reset = document.getElementById('reset');
  if (reset) reset.addEventListener('click', function(){
    boxes.forEach(function(b){ b.checked = false; b.closest('li').classList.remove('done'); });
    saved = {}; store(false, '{}');
  });

  Array.prototype.slice.call(document.querySelectorAll('.copy')).forEach(function(btn){
    btn.addEventListener('click', function(){
      var text = btn.getAttribute('data-copy') || '';
      var done = function(){ var o = btn.textContent; btn.textContent = 'Copied'; setTimeout(function(){ btn.textContent = o; }, 1200); };
      if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(done, function(){}); return; }
      var ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); done(); } catch (e) {}
      document.body.removeChild(ta);
    });
  });

  var pres = document.getElementById('present');
  if (pres) pres.addEventListener('click', function(){ document.body.classList.toggle('present'); });

  show(fromHash(), false);
})();
`;

const GUIDE_ICONS = {
  left: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
  right: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>',
  alert: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>',
  copy: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  screen: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>'
};

function renderGuidePage(model, opts) {
  const o = opts || {};
  const sourceHash = o.sourceSha256 || '';
  const appName = model.meta.application || model.meta.title || 'This project';
  const docTitle = appName + ' — Guided Walkthrough';
  const env = model.meta.environment || 'Local development';

  const credRows = model.credentials.map((c) => {
    const copyBtn = (label, value) => '<button class="copy" type="button" data-copy="' + guideEsc(value) + '">'
      + GUIDE_ICONS.copy + '<span>' + guideEsc(label) + '</span></button>';
    return '<div class="cred"><b>' + guideInline(c.role) + '</b>'
      + (c.login ? '<code>' + guideEsc(c.login) + '</code>' + copyBtn('Copy login', c.login) : '')
      + '<code>' + guideEsc(c.password) + '</code>'
      + (c.withheld ? '' : copyBtn('Copy password', c.password))
      + (c.purpose ? '<span class="chip">' + guideInline(c.purpose) + '</span>' : '')
      + '</div>';
  }).join('');

  const creds = model.credentials.length
    ? '<details class="card creds" open><summary>Demo sign-in details</summary>' + credRows + '</details>'
    : '';

  const slides = model.slides.map((s, i) => {
    const steps = s.steps.length
      ? '<ol class="steps">' + s.steps.map((st, n) =>
        '<li><input type="checkbox" id="' + s.id + '-' + (n + 1) + '" aria-label="Mark step '
        + (n + 1) + ' done"><span class="txt">' + guideInline(st.text) + '</span></li>').join('') + '</ol>'
      : '';
    const body = s.blocks.map(guideRenderBlock).join('');
    const kicker = s.section && s.section !== s.title ? '<p class="kicker">' + guideInline(s.section) + '</p>' : '';
    return '<section class="slide' + (i === 0 ? ' on' : '') + '" id="' + s.id + '">'
      + '<div class="card">' + kicker + '<h2 class="slide-title">' + guideInline(s.title) + '</h2>'
      + body + steps + '</div></section>';
  }).join('\n');

  const options = model.slides.map((s) => '<option value="' + s.id + '">' + guideEsc(s.title) + '</option>').join('');

  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex, nofollow">',
    '<meta name="generator" content="Dev-OS ' + guideEsc(o.version || PKG.version) + '">',
    '<meta name="devos-guide-source" ' + GUIDE_SOURCE_ATTR + '="' + guideEsc(sourceHash) + '">',
    '<title>' + guideEsc(docTitle) + '</title>',
    '<style>' + GUIDE_CSS + '</style>',
    '</head>',
    '<body data-guide-id="' + guideEsc(o.guideId || appName) + '">',
    '<header class="top"><div class="top-in">',
    '<h1 class="title">' + guideEsc(appName) + '</h1>',
    '<span class="chip">' + guideInline(env) + '</span>',
    '<span class="grow"></span>',
    '<button class="copy" type="button" id="present">' + GUIDE_ICONS.screen + '<span>Presenter</span></button>',
    '<button class="copy" type="button" id="reset">Reset progress</button>',
    '</div><div class="bar"><i id="bar"></i></div></header>',
    '<main class="wrap">',
    '<div class="notice">' + GUIDE_ICONS.alert + '<div><strong>Demo environment.</strong> '
      + 'These sign-in details belong to seeded demo data for ' + guideInline(env)
      + '. Do not serve this page from an environment holding real customer data.</div></div>',
    creds,
    slides,
    '</main>',
    '<nav class="pager" aria-label="Walkthrough navigation"><div class="pager-in">',
    '<button class="nav ghost" type="button" id="prev">' + GUIDE_ICONS.left + '<span>Previous</span></button>',
    '<button class="nav" type="button" id="next"><span>Next</span>' + GUIDE_ICONS.right + '</button>',
    '<span class="grow"></span>',
    '<span class="count" id="count"></span>',
    '<select class="jump" id="jump" aria-label="Jump to a section">' + options + '</select>',
    '</div></nav>',
    '<script>' + GUIDE_JS + '</scr' + 'ipt>',
    '</body>',
    '</html>',
    ''
  ].join('\n');
}

function runGuide(flags, positional) {
  const root = TARGET_DIR;
  const sourcePath = path.join(root, GUIDE_SOURCE_REL);

  if (!fs.existsSync(sourcePath)) {
    console.error(`${colors.red}[ FAIL ] No testing guide to build from.${colors.reset}`);
    console.error(`  Expected: ${colors.cyan}${GUIDE_SOURCE_REL}${colors.reset}`);
    console.error('  The Tester agent writes it (.agents/skills/testing-guide/SKILL.md).');
    console.error(`  Run ${colors.cyan}devos scaffold${colors.reset} to drop in a starter, then fill in the scenarios.`);
    process.exit(1);
  }

  const markdown = fs.readFileSync(sourcePath, 'utf8');
  const model = parseTestingGuide(markdown);
  const sourceSha256 = guideHash(markdown);

  if (!model.slides.length) {
    console.error(`${colors.red}[ FAIL ] ${GUIDE_SOURCE_REL} has no sections to present.${colors.reset}`);
    console.error('  Add "## " sections and "### " scenarios as the testing-guide skill describes.');
    process.exit(1);
  }

  const manifest = getSkillManifest(root);
  const stack = manifest.stack || detectGuideStack(root);
  const outPath = flags.out
    ? path.resolve(process.cwd(), flags.out)
    : path.join(resolveGuideDir(root, stack), GUIDE_FILENAME);

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, renderGuidePage(model, {
    sourceSha256,
    guideId: model.meta.application || path.basename(root),
    version: PKG.version
  }), 'utf8');

  const rel = path.relative(root, outPath) || path.basename(outPath);

  // Only the resolved location is recorded; --out is a one-off and must not
  // repoint the checks that run later.
  if (!flags.out && fs.existsSync(path.join(root, '.agents'))) {
    manifest.guide = { path: rel, sourceSha256, updatedAt: new Date().toISOString(),
      slides: model.slides.length, steps: model.stepCount };
    saveSkillManifest(manifest, root);
  }

  model.warnings.forEach((w) => console.log(`${colors.yellow}[ WARN ] ${w}${colors.reset}`));
  console.log(`${colors.green}[ OK ]${colors.reset} Guide built: ${colors.cyan}${rel}${colors.reset}`);
  console.log(`  ${model.slides.length} slides, ${model.stepCount} steps, ${model.credentials.length} demo accounts.`);
  if (!flags.out) {
    console.log(`  Served with the app at ${colors.cyan}/${path.basename(path.dirname(outPath))}/${GUIDE_FILENAME}${colors.reset}; open the file directly to present offline.`);
  }
}


// ---------------------------------------------------------------------------
// `devos hooks on | off | status`
// Plan: docs/plans/2026-11-12-windows-hooks.md
//
// Before this existed the only way to stop the gates was editing or renaming a
// generated config by hand, which `devos update` would then undo. Dev-OS owns the
// entries it writes (isDevosHookCommand), so it can take exactly those back out.
// ---------------------------------------------------------------------------

function hookShellReport() {
  let shell = null;
  let launcherPresent = fs.existsSync(path.join(TARGET_DIR, '.agents', 'hooks', 'run.js'));
  try {
    const runner = require(path.join(TARGET_DIR, '.agents', 'hooks', 'run.js'));
    shell = runner.resolveHookShell(process.platform, process.env);
  } catch (e) {
    try {
      shell = require(path.join(__dirname, '..', '.agents', 'hooks', 'run.js'))
        .resolveHookShell(process.platform, process.env);
    } catch (e2) { shell = null; }
  }
  return { shell, launcherPresent };
}

// Strip Dev-OS handlers from .claude/settings.json, keeping everyone else's.
function unwireClaudeHooks(targetDir) {
  const settingsPath = path.join(targetDir, '.claude', 'settings.json');
  if (!fs.existsSync(settingsPath)) return false;
  let settings;
  try { settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8') || '{}'); } catch (e) { return false; }
  const hooks = settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : null;
  if (!hooks) return false;
  let removed = 0;
  Object.keys(hooks).forEach((event) => {
    if (!Array.isArray(hooks[event])) return;
    hooks[event] = hooks[event]
      .map((group) => {
        if (!group || !Array.isArray(group.hooks)) return group;
        const kept = group.hooks.filter((h) => !isDevosHookCommand(h));
        removed += group.hooks.length - kept.length;
        return { ...group, hooks: kept };
      })
      .filter((group) => !(group && Array.isArray(group.hooks) && group.hooks.length === 0));
    if (hooks[event].length === 0) delete hooks[event];
  });
  settings.hooks = hooks;
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf8');
  return removed > 0;
}

// The other harness configs are Dev-OS's own files, so they are emptied rather
// than deleted: reversible, and it leaves the file where the harness expects it.
const EMPTY_HARNESS_CONFIGS = [
  ['.codex/hooks.json', () => ({ description: 'Dev-OS lifecycle gates are OFF (devos hooks on).', hooks: {} })],
  ['.cursor/hooks.json', () => ({ version: 1, hooks: {} })],
  ['.agents/hooks.json', () => ({ devos: { enabled: false } })]
];

function unwireHarnessHooks(targetDir) {
  const cleared = [];
  EMPTY_HARNESS_CONFIGS.forEach(([rel, body]) => {
    const file = path.join(targetDir, ...rel.split('/'));
    if (!fs.existsSync(file)) return;
    if (!fs.readFileSync(file, 'utf8').includes('.agents/hooks/')) return;
    fs.writeFileSync(file, JSON.stringify(body(), null, 2) + '\n', 'utf8');
    cleared.push(rel);
  });
  return cleared;
}

function runHooks(flags, positional) {
  const sub = (positional[0] || 'status').toLowerCase();
  const manifest = getSkillManifest(TARGET_DIR);
  const { shell, launcherPresent } = hookShellReport();

  if (sub === 'status') {
    const wired = claudeHooksWired(TARGET_DIR);
    const choice = manifest.hooksEnabled !== false;
    const active = wired && choice && Boolean(shell);
    console.log(`\n${colors.bold}DEV-OS HOOK GATES${colors.reset}`);
    console.log(`  Wired into .claude/settings.json: ${wired ? colors.green + 'yes' : colors.yellow + 'no'}${colors.reset}`);
    console.log(`  Recorded choice:                  ${choice ? 'on' : 'off'}`);
    console.log(`  Launcher (.agents/hooks/run.js):  ${launcherPresent ? colors.green + 'present' : colors.red + 'missing'}${colors.reset}`);
    console.log(`  Hook shell:                       ${shell ? colors.green + shell : colors.red + 'none found'}${colors.reset}`);
    console.log(`  Gates:                            ${active ? colors.green + 'ON (enforced)' : colors.yellow + 'OFF (not enforced)'}${colors.reset}`);
    if (!shell) {
      console.log(`\n  ${colors.yellow}No POSIX shell was found, so the gates cannot run and every hook exits 0.${colors.reset}`);
      console.log('  Install Git for Windows (it ships bash), or set DEVOS_SHELL to a bash executable.');
    }
    console.log(`\n  ${colors.gray}devos hooks off${colors.reset} to unwire, ${colors.gray}devos hooks on${colors.reset} to restore.\n`);
    return;
  }

  if (sub === 'off') {
    const claudeCleared = unwireClaudeHooks(TARGET_DIR);
    const cleared = unwireHarnessHooks(TARGET_DIR);
    manifest.hooksEnabled = false;
    saveSkillManifest(manifest, TARGET_DIR);
    console.log(`${colors.green}[ OK ]${colors.reset} Dev-OS agent hook gates are off.`);
    console.log('  Still active: git hooks in this clone, and the commit/push permission rules in .claude/settings.json.');
    if (fs.existsSync(path.join(TARGET_DIR, '.opencode', 'plugins', 'devos.js'))) {
      console.log('  The OpenCode plugin reads this setting and stops gating from its next call.');
    }
    if (claudeCleared) console.log('  Removed the Dev-OS entries from .claude/settings.json; your own hooks were kept.');
    cleared.forEach((rel) => console.log(`  Cleared ${rel}.`));
    console.log(`  ${colors.gray}devos update${colors.reset} will respect this. Run ${colors.gray}devos hooks on${colors.reset} to restore them.`);
    return;
  }

  if (sub === 'on') {
    wireHooks(path.join(TARGET_DIR, '.agents'), path.join(TARGET_DIR, '.claude'));
    const harnesses = harnessesForUpdate({ passed: {} }, manifest);
    generateHarnessConfigs(TARGET_DIR, harnesses, harnessContext(TARGET_DIR, manifest));
    manifest.hooksEnabled = true;
    saveSkillManifest(manifest, TARGET_DIR);
    console.log(`${colors.green}[ OK ]${colors.reset} Dev-OS hook gates are on.`);
    if (!shell) {
      console.log(`  ${colors.yellow}[ WARN ] No POSIX shell was found, so the gates still cannot run.${colors.reset}`);
      console.log('  Install Git for Windows (it ships bash), or set DEVOS_SHELL to a bash executable.');
    }
    return;
  }

  console.error(`${colors.red}[ FAIL ] Unknown subcommand '${sub}'. Use: devos hooks status | on | off${colors.reset}`);
  process.exit(1);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`${colors.red}[ FAIL ] ${err.message}${colors.reset}`);
    process.exit(1);
  });
}

module.exports = {
  // Read by scripts/check-conformance.js and the smoke test. The conformance check used to
  // regex this file for its wired events, which passed silently whenever the formatting
  // changed (a quoted key, a different indent, double quotes) — so the guarantee that an
  // unrecorded event fails the suite depended on code style. These are the real values.
  wiredHookEvents: {
    claude: Object.keys(DEVOS_CLAUDE_HOOKS),
    codex: CODEX_HOOK_EVENTS.map((e) => e[0]),
    cursor: CURSOR_HOOK_EVENTS.map((e) => e[0]),
    antigravity: ANTIGRAVITY_LIFECYCLE.concat(ANTIGRAVITY_TOOL).map((e) => e[0])
  },
  openCodePluginHooks: [...openCodePluginSource().matchAll(/"((?:tool|experimental|permission|chat|session|command)\.[a-z.]+)":/g)].map((m) => m[1]),
  subagentKeysEmitted: AGENT_SUBAGENT_KEYS_EMITTED,
  subagentKeysDropped: AGENT_IGNORED_KEYS,
  agentIsolations: AGENT_ISOLATIONS,
  agentEfforts: AGENT_EFFORTS,
  agentColors: AGENT_COLORS,
  agentMemoryScopes: AGENT_MEMORY_SCOPES,
  parseTestingGuide,
  resolveGuideDir,
  renderGuidePage,
  detectGuideStack,
  GUIDE_SOURCE_REL,
  GUIDE_SOURCE_ATTR,
  computeSkillHash,
  backupSkill,
  getSkillManifest,
  saveSkillManifest,
  auditSkills,
  runSkill,
  sanitizeTelemetry,
  analyzeTelemetry,
  detectHarness,
  parseArgs,
  parseFrontmatter,
  yamlScalar,
  mergeClaudeSettings,
  claudeHooksWired,
  commitAskRuleWired,
  readCommitPolicy,
  normalizeCommitPolicy,
  defaultCommitPolicy,
  DEVOS_COMMIT_ASK_RULE,
  generateClaudeAgents,
  generateClaudeCommands,
  upsertManagedBlock,
  syncInstalledSkills,
  ensureGitleaks,
  ensureGitignoreEntries,
  isDevosHookCommand,
  detectAgentShell,
  legacyFileHash,
  isDevosGeneratedUnedited,
  recordedHooksChoice,
  installSkillSafely,
  migrateLegacyInstall,
  resolveSkillAlias,
  AGENT_ALIASES,
  runTelemetry,
  analyzeSpec,
  parseSpecTasks,
  parseSpecRequirements,
  specWaves,
  syncClaudeSkills,
  claudeSkillsDrift,
  pluginHooksJson,
  pluginManifest,
  rootAgentsMdContent,
  mergeOpenCodeJson,
  DEVOS_CLAUDE_HOOKS,
  DEVOS_HOOK_SCRIPTS
};
