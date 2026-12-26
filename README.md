# Dev-OS

*A multi-agent engineering OS for AI coding assistants*

**by Clement Olives · Olives Technologies**

![Version](https://img.shields.io/badge/version-v5.6.0-blue.svg)
![npm](https://img.shields.io/badge/npm-%40olives%2Fdevos-red.svg)
![License](https://img.shields.io/badge/license-MIT-green.svg)

```bash
npx @olives/devos init
```

Dev-OS installs a team of specialist agents, slash commands, skills and runtime gates into your project. You talk to an Orchestrator; it routes work to a Developer, QA, Tester, Security and the other specialists, and nothing reaches git history until a human approves that commit. The gates are mechanical: hook scripts and git hooks block the action, so they do not depend on the model remembering a rule. The CLI is a single zero-dependency Node script (`bin/devos.js`).

## Contents

1. [Quick start](#quick-start)
2. [Upgrading from 4.x](#upgrading-from-4x)
3. [Agent roster](#agent-roster)
4. [Commands](#commands)
5. [Workflows](#workflows)
6. [Gates and hooks](#gates-and-hooks)
7. [Skills and packs](#skills-and-packs)
8. [Multi-harness support](#multi-harness-support)
9. [Claude Code plugin](#claude-code-plugin)
10. [Memory and state files](#memory-and-state-files)
11. [Troubleshooting](#troubleshooting)
12. [Contributing and publishing](#contributing-and-publishing)

---

## Quick start

Requirements: Node.js 18 or later, Git, and Bash. Gitleaks is optional; without it the pre-commit hook falls back to a built-in secret scanner.

Run the installer from the root of your project:

```bash
npx @olives/devos init                                # interactive
npx @olives/devos init --existing --stack nextjs      # non-interactive, existing project
npx github:olitech1010/dev-os init                    # straight from GitHub
```

**Install or update straight from GitHub.** No npm release needed; this runs what is on `main` now:

```bash
npx github:olitech1010/dev-os init      # new install, from your project folder
npx github:olitech1010/dev-os update    # update an existing install
```

To have the `devos` command everywhere, install it globally, and run the same line again to get a newer version. Then use `devos init` and `devos update`:

```bash
npm install -g github:olitech1010/dev-os
```

To stay on one version, add a tag or commit after `#`, for example `github:olitech1010/dev-os#50b3573`.

**Quick project? Use the simple setup.** One agent, a short rules block, and only the everyday commands (`design`, `redesign`, `fix`, `review`, `verify`, `ship`, `commit`, `deploy`). No task board, delegation or planning steps. The safety gates (destructive commands, secrets, commit approval, protected hooks) and design research before UI stay on.

```bash
npx @olives/devos init --simple     # new install
npx @olives/devos simple on         # existing install; 'simple off' brings the full team back
```

Run these yourself: agents are refused. `devos doctor` shows which setup is active.

`init` makes no network calls by default (`DEVOS_OFFLINE=1` also skips every optional network step). Pass `--install-gitleaks` to install Gitleaks. With no `--harness`, configuration for every supported harness is written. Without a terminal (an agent or CI running it), `init` treats a folder with files as `--existing` and an empty one as `--fresh`.

Verify the install:

```bash
npx @olives/devos doctor
```

The report ends with a summary like this, and `doctor` exits non-zero when a required check fails, so it can gate CI:

```
  [ PASS ] Claude Code hook wiring (.claude/settings.json PreToolUse)
  [ PASS ] Claude Code skills (.claude/skills/ in sync with .agents/skills/)
  [ WARN ] Mandatory Design Gate (DESIGN.md) (Missing)
  [ PASS ] Mechanical pre-commit hook (.git/hooks/pre-commit)
Diagnostic Summary: 12/12 required checks passed.
[ OK ] Dev-OS environment is fully operational.
```

Then open your assistant and describe the outcome, not the process. Dev-OS supplies the roles, gates and order of work:

```text
/auto Build an issue tracker for a five-person support team.
Features: inbox, assignment, SLA timers, weekly report
Integrations: Postgres, email login
Seed data: sample tickets documented in /docs
```

For a single change, a plain request or a command such as `/fix Login button does nothing on mobile Safari` is enough.

---

## Upgrading from 4.x

Run `devos update` (alias `upgrade`) in each project. It migrates a 4.x install in place.

**What changes**

- The roster shrinks to the agents listed below. `executive-proxy` merged into `orchestrator`, `sre` into `devops`, `release-manager` into `tech-writer`, and `memory-manager` duties moved to the `shared-memory` skill. Commands that still name an old agent route to its new owner.
- `telemetry` and `eval-engineer`, with `/telemetry` and `/eval`, moved to the opt-in maintainer pack.
- Merged skills are retired and their primaries installed. Old skill names resolve through the `aliases` map in `.agents/packs.json`, so `devos skill add git-commit` prints `[ WARN ] git-commit was merged into git-ops` and installs `git-ops`.
- Claude Code hooks move into `.claude/settings.json`. A legacy `.claude/hooks.json` that Dev-OS wrote is backed up and removed.
- Root `AGENTS.md` becomes the canonical instructions file. `.codex/instructions.md`, `OPENCODE.md`, `.opencode/opencode.json` and `.opencode/rules/devos-rules.md` are retired; OpenCode config moves to `opencode.json` at the project root.
- The git hook installer adds a `pre-merge-commit` hook.

**What is preserved**

- Retired agents and commands are removed only when Dev-OS generated them and nobody edited them. Edited files stay in place with a `[ WARN ]`.
- An edited `.claude/agents` or `.claude/commands` file, or a file of yours that shares a Dev-OS name, is kept.
- Customized skills are kept.
- Your own text outside the Dev-OS markers in managed files, your own hooks in `.agents/hooks/`, your own keys in `opencode.json`, installed packs, and a recorded `--no-hooks` choice.

**Retired rule files.** `ANTIGRAVITY.md`, `.cursorrules` and `.windsurfrules` are no longer written. On update the Dev-OS block is removed (after a backup); text of your own stays.

**Replaced files.** `update` and `init --existing` name every Dev-OS file they overwrote that differed from what Dev-OS last wrote.

**Backups.** Every update copies `.agents/` to `.agents/_backup/<timestamp>/` first, and the migration copies every file it touches to `.agents/_backup/migration-<timestamp>/`.

**`--force`.** `devos update --force` regenerates edited agent and command files and overwrites customized skills, after backing them up. Use it only when you want the stock versions back.

The full list is in [CHANGELOG.md](CHANGELOG.md).

---

## Agent roster

Personas live in `.agents/agents/` and are generated into `.claude/agents/` with their own `tools` and `model` frontmatter, so reviewers and arbiters get narrower tool sets than builders. The default install currently has 14 agents:

| Agent | Role |
|---|---|
| `orchestrator` | Triages work (TRIVIAL, STANDARD, CRITICAL), delegates, runs the loop, keeps project memory through the `shared-memory` skill, and leads Autonomous Mode (`/auto`). Never writes production code or commits. |
| `architect` | Turns an idea into requirements with the `grill-me` skill and leads Spec-Driven Delivery. Does not write code. |
| `pm` | User stories, Given-When-Then acceptance criteria, MVP boundaries. |
| `ui-designer` | Owns the Design Gate: collects real designs of similar products, shows you a board, and writes `DESIGN.md` from the direction you pick. |
| `developer` | Implements features and fixes. Presents staged changes for review and never commits. |
| `dba` | Schemas, migrations and RLS policies. Dry-run plan before anything destructive. |
| `tester` | Writes and runs tests from the spec. Reports failures, does not fix code. |
| `qa` | Runs lint, type-check, tests and scanners, then returns APPROVED or CHANGES REQUESTED. |
| `security` | OWASP, auth, input handling, secrets and dependency review, with severity-rated findings. |
| `researcher` | Confirms library versions, API signatures, CVEs and deprecations. Never writes code. |
| `devops` | CI/CD, infrastructure as code, SLOs, observability and incident runbooks. Plan and dry run before any change. |
| `tech-writer` | Docs, ADRs, semver, changelog and release notes. Sole owner of the Humanizer gate. |
| `tech-lead` | Read-only arbiter for the circuit breaker: one binding written decision, never a patch. |
| `judge` | Scores a cheaper model's result in the cost cascade and decides whether a stronger model must redo it. |

**Maintainer pack** (`devos pack add maintainer`, sources in `.agents/maintainer/`), for people developing Dev-OS itself:

| Agent | Role |
|---|---|
| `telemetry` | Read-only root-cause analysis over `.agents/telemetry/events.jsonl`. Local event logging stays in the core `telemetry` skill. |
| `eval-engineer` | Capability eval suites, pass@k measurement and scorecards. |

---

## Commands

### Slash commands

Sources are in `.agents/commands/`; `devos init` and `devos update` generate `.claude/commands/` from them. Edit the sources, never the generated files.

| Command | Agent | Workflow | Use |
|---|---|---|---|
| `/auto <goal>` | orchestrator | autonomous-sdlc | Build an MVP or feature hands-off, with every gate intact |
| `/architect <idea>` | architect | inception | Requirements grilling into `docs/PROJECT_REQUIREMENTS.md` |
| `/spec <slug>` | architect | spec-driven | Requirements, design and tasks with three human checkpoints |
| `/pm <idea>` | pm | product-planning | User stories and acceptance criteria |
| `/design [keywords]` | ui-designer | standard | Research real designs, let you pick a direction, and write `DESIGN.md` |
| `/redesign [scope]` | orchestrator | standard | Refactor existing UI to an updated `DESIGN.md` |
| `/fix <bug>` | developer | bugfix | Bug Fix Delivery |
| `/refactor <scope>` | developer | standard | Refactor with the QA gate |
| `/test <target>` | tester | direct | Write and run tests |
| `/review [path]` | qa | direct | QA review of current changes |
| `/secure [path]` | security | direct | Security scan of current changes |
| `/research <topic>` | researcher | direct | Library, API or topic research |
| `/commit [scope]` | developer | direct | Stage files and commit; you approve it |
| `/deploy <env>` | devops | infrastructure | Deployment plan and checklist |
| `/sre <request>` | devops | infrastructure | IaC, SLOs and runbooks |
| `/tech-writer <scope>` | tech-writer | documentation | Docs and ADRs |
| `/humanize <path>` | tech-writer | documentation | Remove AI writing tells |
| `/tech-lead <context>` | tech-lead | arbitration | Break a deadlock or a tripped circuit breaker |
| `/status [focus]` | orchestrator | direct | Project state and task progress |
| `/task [list\|start\|done\|add]` | orchestrator | direct | Manage `docs/TASK_BOARD.md` |
| `/mode [mode]` | orchestrator | direct | Inspect or switch the locked session mode |
| `/skill [audit\|list\|sync\|...]` | devops | direct | Manage skills |

The maintainer pack adds `/eval` and `/telemetry`.

### CLI reference

Run `devos help` for the authoritative list. Every command also works as `npx @olives/devos <command>`.

| Command | Aliases | What it does |
|---|---|---|
| `init` | `setup` | Install Dev-OS into the current project |
| `update` | `upgrade` | Refresh `.agents/`, skills, commands, harness files and hooks; migrate 4.x |
| `doctor` | `check` | Diagnose setup, hooks, skill links, memory and task board |
| `status` | | One-screen summary of configuration and health |
| `list` | `agents` | Installed agents and skills |
| `run "<idea>"` | `auto` | Autonomous SDLC runner |
| `simple` | | `status`, `on`, `off`: the setup for quick projects (also `init --simple`) |
| `ship` | | Safety check before going live (`--json`, `--strict`) |
| `mode` | | `status`, `<interactive\|guided\|auto\|audit>`, `lock`, `unlock` |
| `commit-policy` | | `status`, `agent` (the agent commits, you approve each one), `human`. See [Commit model](#commit-model) |
| `pack` | `packs` | `pack list`, `pack add <name>` |
| `skill` | `skills` | `list`, `add`, `update`, `sync`, `check`, `audit [--trust]`, `trust`, `disable`, `find` |
| `spec waves <slug>` | | Print the parallel waves of `docs/specs/<slug>/tasks.md` |
| `spec check <slug>` | | Verify requirement coverage and task structure; exits 1 on gaps |
| `build-plugin` | | Build the Claude Code plugin (default `dist/claude-plugin/`) |
| `memory` | | `list`, `handoff`, `doctor` for the memory vault |
| `design` | | `list`, `match "<query>"`, `apply <id>`, `sync` for design systems |
| `scaffold` | | Recreate missing `CURRENT_STATE`, `TASK_BOARD`, `LESSONS` and `context.json` |
| `telemetry` | | Local failure telemetry: `status`, `enable`, `disable`, `report`, `export`, `clear`, and more |
| `eval` | `benchmark` | Capability evals and scorecards; `benchmark --harness <list>` compares agent CLIs |
| `commit` | | Commit what is staged from your own terminal |
| `remotes` | | Where agents may push: `list`, `allow <url>`, `remove <url>` |
| `check --advisories` | | Known vulnerabilities in your lockfiles |
| `cascade` | | Cheap model first: `status`, `init`, `run "<task>"` |
| `secure --full` | | Security review of the whole repository |
| `record <file.tape>` | | Render a terminal demo with vhs |
| `version` | | CLI, Node and environment info |

Common flags:

| Flag | Meaning |
|---|---|
| `-s, --stack <name>` | `nextjs`, `laravel`, `django`, `react-native`, `express`, `fastapi`, `universal` |
| `--harness <list>` | Comma list of `claude`, `cursor`, `opencode`, `antigravity`, `gemini`, `codex`, `agents` (also `deepseek`, `other`) |
| `-p, --platform <name>` | Older single-platform form; also accepts `all` |
| `--all-harnesses` | Write files for every harness |
| `-m, --mode <name>` | `interactive`, `guided`, `auto`, `audit` |
| `--fresh` / `--existing` | Non-interactive init |
| `--all-skills` | Install every skill instead of the stack packs |
| `--no-hooks` | Skip `.claude/settings.json` hooks and the git commit gate |
| `--no-claude` | Skip `.claude/` generation |
| `--install-gitleaks` | Install or upgrade Gitleaks through `install-hooks.sh` |
| `--commit-policy <p>` | `init`/`update`: set the commit policy (default `agent` with Claude Code or Antigravity, else `human`) |
| `-f, --force` | Overwrite customized files during update, after a backup |
| `--json` | JSON output for diagnostics, listings and `spec` |
| `--out <dir>`, `--print-path` | `build-plugin` output options |
| `-q, --quiet` | Suppress banners |

Value flags accept `--flag value` or `--flag=value`.

---

## Workflows

The full protocols are in `.agents/AGENTS.md` under Workflow Protocols. Each command's `workflow:` frontmatter maps to one of them.

**Standard Feature Delivery.** Orchestrator splits the task, Researcher confirms APIs and packages, Developer implements without committing, then QA, Tester and Security run in parallel. Any rejection routes back to the Developer under the circuit breaker. The human reviews and commits; DevOps deploys only with human approval. Production code needs an approved plan in `docs/plans/` or an approved `docs/specs/<slug>/tasks.md` (Hard Rule 22).

**Bug Fix Delivery.** Researcher reproduces and finds the root cause, Developer fixes, Tester writes the regression test first, QA approves, the human commits.

**TRIVIAL Fast Path.** A typo or small fix skips the plan gate, the task-board declaration and the parallel gate; the Developer runs a self-check (linter, type-checker, relevant tests, the scanner for the file type) and the human reviews. It qualifies only when the diff is under roughly 30 lines and touches no dependency, schema or migration, auth or secrets, or public API. The PreToolUse hook enforces this mechanically:

- Only an `Edit` to a file that already exists, with a non-empty `old_string`, qualifies. `Write`, `MultiEdit`, `NotebookEdit` and shell writes never do.
- The edit must be under 30 lines and 6000 bytes.
- Dependency manifests and lockfiles, schema, migration, `.sql` and Prisma files, and paths matching `auth|login|session|permission|policy|middleware` are excluded.
- A per-session budget of 30 changed lines is kept in the git directory as `devos-trivial-budget`. Once it is spent, the gates apply normally. Projects that are not git repositories get no fast path.
- A refused edit ends with `TRIVIAL fast path not applied: <reason>`. Set `DEVOS_TRIVIAL_FASTPATH=off` to disable the fast path.

**Spec-Driven Delivery** (`/spec`). For features that need written requirements. Everything lives in `docs/specs/<slug>/`, and init adds a template at `docs/specs/_template/`.

1. `requirements.md`: user stories and EARS criteria, one `### Rn: title` per requirement. Human checkpoint.
2. `design.md`: components, data model, interfaces, errors and testing, each tracing to R ids. Human checkpoint.
3. `tasks.md`: `### Tn: title` tasks, each with exactly one `depends:`, `covers:` and `verify:` line. Run `devos spec check <slug>` for coverage and `devos spec waves <slug>` for the parallel waves. Human checkpoint.

The approved `tasks.md` counts as the implementation plan. Tasks then go onto the task board wave by wave and each one runs through Standard Feature Delivery.

**Circuit breaker** (Hard Rule 10). One iteration is a Developer fix attempt plus the gate run that fails it. After three failed iterations on the same task the loop halts. The Tech Lead gets exactly one arbitration attempt: a written root-cause verdict and fix specification, applied by the Developer and checked by one more gate run. If that fails, or the requirement is ambiguous, work stops and goes to the human. With no Tech Lead (solo sessions) the trip goes straight to the human.

Other protocols in `.agents/AGENTS.md`: Project Inception, Product Planning, Documentation, Infrastructure, Autonomous SDLC, Rollback, Dependency Update and Exploratory Refactoring.

---

## Gates and hooks

### Windows, and the shell the gates need

Every gate runs through one command, on every harness and every platform:

```
node .agents/hooks/run.js <script> <format>
```

`.agents/hooks/run.js` names no shell, expands no variable and contains no absolute path,
because on Windows the hook shell is `cmd.exe`: `$CLAUDE_PROJECT_DIR` stays literal there and
`${CLAUDE_PLUGIN_ROOT}` loses its backslashes. The launcher finds a POSIX shell itself, in this
order:

1. `DEVOS_SHELL`, if it points at an executable.
2. `bash`, then `sh`, on `PATH`.
3. On Windows, Git for Windows at `%ProgramFiles%\Git\bin\bash.exe` and the usual variants.

It then runs the hook script and passes stdin, stdout and the exit code straight through, so a
gate that denies with exit code 2 still denies.

**If no shell is found, the gates fail open.** The launcher writes one line to stderr and exits
0 rather than denying every tool call, because a gate that blocks all legitimate work gets
uninstalled rather than fixed. Nothing is enforced in that state, so check it:

```
devos hooks status     # shell, wiring, and whether the gates are actually on
devos doctor           # same, as a Hook shell row in the diagnostic report
```

Git for Windows ships bash, so almost every Windows machine with git already satisfies this.

### Turning the gates off

```
devos hooks off        # turns the agent hook gates off; your own hooks stay
devos hooks on         # puts them back
```

The git hooks and the commit and push rules in `.claude/settings.json` stay active.
`off` is recorded in `.agents/manifest.json`; `devos update` and the OpenCode plugin honour it. Editing or renaming
a generated config by hand does not survive the next update; this does.

### Claude Code hook events

`init` and `update` merge these into `.claude/settings.json` and keep your own settings and hooks. Each script reads Claude Code's JSON on stdin. The gates block with exit code 2 and a reason on stderr; `PreCompact`, `PostCompact`, `SubagentStart` and `InstructionsLoaded` cannot block their event and only add context or record state.

| Event | Script | What it enforces |
|---|---|---|
| SessionStart | `session-start.sh` | Runs the freshness fetch, locks the session mode in `.agents/memory/session.json`, writes the session stamp. After compaction it re-injects the mode, active task, Hard Rules pointer and circuit breaker. |
| UserPromptSubmit | `user-prompt-submit.sh` | Re-asserts the Orchestrator role and locked mode every turn. |
| PreToolUse (`Bash\|Edit\|Write\|MultiEdit\|NotebookEdit`) | `pre-tool-use.sh` | Blocks destructive commands (`rm -rf`, destructive git, SQL `DROP`/`TRUNCATE`), raw commits, UI files without `DESIGN.md`, and solo production writes when delegation is required. Applies the TRIVIAL fast path. |
| PostToolUse (`Edit\|Write\|MultiEdit`) | `post-tool-use.sh` | Runs `ui-taste-check.sh`, `env-check.sh` or `db-check.sh` on the edited file and reports findings. The edit is not undone. Opt out: `DEVOS_POST_CHECKS=off`. |
| Stop | `stop.sh` | Asks for a `docs/CURRENT_STATE.md` update when tracked code changed. Opt out: `DEVOS_STOP_GATE=off`. |
| SubagentStop | `subagent-stop.sh` | A subagent that edited tracked code must leave a note in `.agents/memory/handoffs/`. Opt out: `DEVOS_HANDOFF_GATE=off`. |
| SessionEnd | `session-end.sh` | Prints a state reminder only; never blocks. |
| PreCompact | `pre-compact.sh` | Tells the summariser what compaction must keep (mode, active task, plan, Hard Rules, circuit-breaker count) and saves that state to `.agents/memory/compact-state.json`. Never blocks compaction. |
| PostCompact | `post-compact.sh` | Records that compaction happened and how large the summary was. Side effects only: this event cannot inject context, so the post-compaction directive comes from `SessionStart` (source `compact`). |
| SubagentStart | `subagent-start.sh` | Injects the task contract into every subagent: mode, active task, approved plan, the no-commit rule, and the handoff duty. Opt out: `DEVOS_SUBAGENT_CONTRACT=off`. |
| TaskCompleted | `task-completed.sh` | Records every task closure in `.agents/memory/task-completions.log`. Advisory by default; set `DEVOS_TASK_VERIFY=1` (or to a command) to refuse a closure whose verification fails. |
| InstructionsLoaded | `instructions-loaded.sh` | Logs each instruction file Claude Code loads to `.agents/memory/instructions-loaded.log`, which is how `devos doctor` proves the `CLAUDE.md` -> `AGENTS.md` import resolved. Opt out: `DEVOS_INSTR_LOG=off`. |

`settings.json` also gets `permissions.deny` rules for `git commit`, `git push --force` and reading `.env` files.

### Commit model

Agents write code and stage it. Every commit needs a human approval, and you choose where that approval happens with `devos commit-policy`:

| Policy | Who runs the commit | How you approve |
|---|---|---|
| `agent` (default with Claude Code and Antigravity) | The agent, with `.agents/scripts/commit.sh --agent "<message>"`, when you ask for a commit | See the next table |
| `human` (default elsewhere) | You, with `devos commit` in your own terminal | Type `approve`; the message an agent proposed is filled in for you |

With `agent`, what you see depends on the tool:

| Tool | "Commit it" leads to |
|---|---|
| Claude Code | A permission prompt with that exact command and message, in every permission mode |
| Antigravity | Antigravity's own prompt (`force_ask`), plus a one-time ticket that `commit.sh` needs |
| Codex, Cursor, Gemini CLI, OpenCode | A saved proposal. You run `devos commit`, read the message and approve. These tools have no prompt Dev-OS can rely on |

```bash
devos commit-policy            # show the current policy
devos commit-policy agent      # the agent commits; you approve each commit
devos commit-policy human      # only you commit, from your own terminal
devos commit                   # commit what is staged, from any shell, Windows included
devos remotes                  # where agents may push: list, allow <url>, remove <url>
```

`git push` works the same way: only when you ask, only to a remote on the list, and only after you approve the prompt.

Why the `agent` policy is safe:

- The approval comes through a channel the agent cannot write to. Dev-OS adds the ask rule `Bash(.agents/scripts/commit.sh *)` to `.claude/settings.json`. Explicit ask rules prompt in every permission mode, including auto mode and `bypassPermissions`, and an allow rule cannot override them.
- Permission rules match the command text, so the PreToolUse hook blocks every other way of running the script: `bash commit.sh`, `./`, an absolute path, `source`, `eval`, and substitutions. It also blocks assigning `DEVOS_AGENT_COMMIT` or `DEVOS_COMMIT_APPROVED` inline.
- `commit.sh --agent` checks the policy, the harness and its approval channel (Claude Code's ask rule, or Antigravity's one-time ticket holding the hash of that exact message), and that it was invoked as `.agents/scripts/commit.sh` from the project root. The pre-commit hook re-checks the policy and the harness.

Other rules:

- Outside the `agent` policy, agent shells can never commit. `commit.sh`, the git `pre-commit` hook and the `pre-merge-commit` hook all refuse when an agent-shell variable is set (`CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `GEMINI_CLI`, `CODEX_SANDBOX`, `CODEX_SANDBOX_NETWORK_DISABLED`, `CODEX_THREAD_ID`, `CURSOR_AGENT`, `ANTIGRAVITY_AGENT`, `OPENCODE_CLIENT`, `AI_AGENT`). Exporting `DEVOS_COMMIT_APPROVED=true` does not get around this.
- A raw `git commit` without `commit.sh` is refused by the pre-commit hook.
- Headless commits are for CI only: `DEVOS_HEADLESS_COMMIT=1 .agents/scripts/commit.sh "<type>: <subject>"` works only with `CI=true`.
- The pre-commit hook then runs Gitleaks (or the built-in scanner), `env-check.sh`, and, for matching staged files, `db-check.sh`, `ui-taste-check.sh` and `humanize-check.sh`.

`/commit` stages the files and runs that command. Git hooks are not version-controlled, so after upgrading run `devos update` or `.agents/scripts/install-hooks.sh` to refresh them. Details: [templates/docs/PRE_COMMIT_HOOK.md](templates/docs/PRE_COMMIT_HOOK.md), installed into fresh projects as `docs/PRE_COMMIT_HOOK.md`.

### Known limits

- The PreToolUse hook is a guard, not a sandbox. It parses command text, so `bash script.sh`, `python -c ...` and other interpreters running a file or string are not inspected. The git hooks and `commit.sh` are the backstop for commits; nothing backstops an arbitrary destructive script.
- The `DEVOS_COMMIT_APPROVED` token stops accidental raw commits by humans. It is not a security boundary against a human, who can export it by hand.
- The hooks are live-tested in Claude Code and OpenCode. For Codex, Cursor and Antigravity they are built from the vendors' documentation and tested against recorded inputs, not against the running tool.
- Escape hatches exist for humans (`DEVOS_DESTRUCTIVE_APPROVED`, `DEVOS_SOLO_APPROVED` and the opt-outs above). They are read from the hook's environment, never from command text.

---

## Guides

### Design from real references

`/design` starts with research. The UI Designer looks in `design-refs/input/` for your own screenshots and links, captures live products in the same field, and searches Pinterest, Dribbble, Google Images and other galleries. You get `design-refs/board.html` with three directions and pick one. `DESIGN.md` is written from that pick, with a table of what each reference taught.

It needs Playwright with a browser; without it the agent tells you the options. Some galleries refuse automated visits. The agent never logs in or gets around that; it reports the refusal and uses another source. `design-refs/` stays out of git.

### Trust and data

```bash
devos check --advisories      # known critical and high holes in your lockfiles
devos skill audit --trust     # skills or MCP servers that changed since you reviewed them
devos remotes                 # where agents may push
devos telemetry actions       # what agents ran here, kept on this machine
```

`--advisories` sends package names and versions to GitHub, nothing else. An agent that installs a skill can only put it in `.agents/quarantine/`; you release it with `devos skill trust <name>`.

### Autonomous runs with a limit

```bash
devos auto --exec --budget tokens=2m "a booking app for barbers"
devos auto --resume --exec --grant "Bash(npm test *)"
```

The run pauses at the budget, or when a stage needs a permission you did not grant. The checkpoint is in `docs/CURRENT_STATE.md`. The limit is checked while a stage runs, so a budget smaller than one stage never finishes that stage.

`devos cascade init` turns on the cost cascade: a cheap model does the work, a read-only judge scores it from 1 to 5, and a stronger model redoes it once when the score is under 3. `devos cascade status` shows what it saved, or cost.

### Security review of the whole repository

`devos secure --full` splits the code into units, reviews each one read-only, and then makes a verifier rebuild every finding as a path through the code. The program checks each quoted line against the file. Findings that cannot be rebuilt are listed separately with the reason. Start with `--dry-run` to see the units, because every unit costs tokens. The report goes to `docs/reports/`.

### Comparing agent CLIs

`devos benchmark --harness claude,codex` runs the same small tasks in each installed CLI and checks the results with a script.

Each CLI names its models its own way, so give one per tool: `--model claude=haiku,opencode=opencode/big-pickle`. A single name goes to all of them.

- **Passed** comes first. A cheap run that fails is not cheap.
- **Tokens** include cached input where the CLI reports it, so compare them only between runs of the same CLI and model, or with care.
- **Time** covers the whole CLI call, start-up included.
- The tasks are few and small. A difference of one task is noise.

### Codebase map (optional)

`devos init --with-graft` or `devos pack add graft` adds [Graft](https://github.com/NanoNets/Graft), a local map of the code that agents ask before reading files. It needs Node 20.16+ or 22.3+ and takes about 225 MB in the npm cache. Dev-OS pins the version and turns its telemetry off. Graft writes a small `~/.trail/install.json` in your home folder. Remove it with `devos pack remove graft`.

### Recorded demos

![Setting up Dev-OS in a project](docs/demos/out/setup.gif)

`devos record docs/demos/setup.tape` renders a demo like this one with [vhs](https://github.com/charmbracelet/vhs), which you install yourself.

---

## Skills and packs

Skills live in `.agents/skills/<name>/SKILL.md` and are grouped into packs in `.agents/packs.json`. `init` installs the `core` pack plus the pack for your stack; `--all-skills` installs everything. The repository currently ships 56 skills.

| Kind | Packs |
|---|---|
| Core (always installed) | `core`: brainstorming, writing-plans, spec-driven, grill-me, autonomous-sdlc, humanizer, design-research, anti-ai-ui, task-board, shared-memory, git-ops, code-reviewer, qa, security-review, telemetry and others |
| Stack | `nextjs`, `laravel`, `python`, `mobile` |
| Optional | `agentic`, `creative`, `design-data`, `codex`, `google-adk`, `growth`, `web-tools`, `graft` |
| Maintainer | `maintainer`: the telemetry and eval-engineer agents, `/eval`, `/telemetry`, and the `eval-harness` and `workflow-metrics` skills |

```bash
devos pack list               # packs with their skills, agents and commands
devos pack add design-data
devos skill add <name>        # merged 4.x names resolve through aliases
devos skill audit             # broken references, weak descriptions, unpinned npx, oversized SKILL.md
```

**Aliases.** The `aliases` map in `packs.json` keeps 4.x skill names working. For example `git-commit` and `git-workflow` resolve to `git-ops`, `design` and `web-design-guidelines` to `anti-ai-ui`, and `backend-patterns` to `backend-dev-guidelines`. A merged skill's content lives under its primary's `references/<old-name>/GUIDE.md`.

---

## Multi-harness support

Root `AGENTS.md` is the canonical cross-harness file. Dev-OS owns the block between its markers and regenerates it on update; keep your own notes outside the markers. The per-harness files are short pointers to it, so the rules load once.

| Harness | Files Dev-OS writes | How you run a workflow |
|---|---|---|
| Claude Code | `CLAUDE.md`, `.claude/agents/`, `.claude/commands/`, `.claude/skills/`, `.claude/settings.json` | `/auto`, `/fix`, `/design` |
| OpenCode | `opencode.json`, `.opencode/commands/`, `.opencode/plugins/devos.js` | `/auto`, `/fix`, `/design` |
| Codex | `.codex/hooks.json`, `.agents/skills/devos-*` | ask for the `devos-auto` skill |
| Cursor | `.cursor/rules/devos.mdc`, `.cursor/hooks.json`, `.agents/skills/devos-*` | ask for the `devos-auto` skill |
| Google Antigravity | `GEMINI.md`, `.agents/hooks.json`, `.agents/skills/devos-*`, Antigravity tool names in `.agents/agents/` | ask for the `devos-auto` skill |
| Any other agent (`--harness agents`, `deepseek`, `other`) | `.agents/skills/devos-*` | ask for the `devos-auto` skill |
| Gemini CLI | `GEMINI.md` | Imports `@./AGENTS.md`. Since 2026-06-18 Antigravity CLI replaces it for unpaid and Google One users; no hooks are written for it |

Every install gets `AGENTS.md`. The `devos-*` skills cover auto, fix, design, redesign, review, test, refactor, secure, research, spec, deploy and commit.

**DeepSeek.** DeepSeek models used inside Claude Code, Codex or OpenCode need that tool's harness. For DeepSeek Harness (`dsh`) use `--harness deepseek`: it reads `AGENTS.md` and `.agents/skills/`. Dev-OS writes no tool-call hooks for it, so only the git hooks check the work. `dsh` has an experimental bridge for Claude Code hooks; Dev-OS has not tested it.

### What each harness can enforce

`devos doctor` prints this per project, because a gate that cannot block is worth saying out loud:

| Harness | Blocking | How it was checked |
|---|---|---|
| Claude Code | exit 2 denies | live |
| OpenCode 2 and 1 | the plugin throws to refuse a call | live on 2026-12-25 with `@opencode/cli` 2.6.7 and `opencode-ai` 1.19.6, driven by a scripted local model: a `git commit` was refused and `echo` ran |
| Codex | exit 2 denies, but **only after you run `/hooks` once to trust them** — trust is tied to each script's hash, so re-trust after `devos update` | fixture |
| Cursor | exit 2 denies, in a trusted workspace | fixture |
| Antigravity CLI | `{"decision":"deny"}`; it does not read exit 2 as a denial | fixture |

"fixture" means Dev-OS tests the exact payload and output shapes that harness documents, but the harness is not installed here, so it has not been run end to end. The hooks are the same scripts everywhere; only the config file and the reply shape differ, and the shape is chosen by the `DEVOS_HOOK_FORMAT` tag the generated config puts on each command.

Generic agents (`--harness agents`) have no tool-call gate; the git hooks are their only check.

`.codex/instructions.md` and `OPENCODE.md` are retired. `devos update` removes them only when Dev-OS generated them, after a backup.

**Claude Code skills.** Every installed skill gets `.claude/skills/<name>`, a relative symlink to `../../.agents/skills/<name>`. On Windows, or when a symlink cannot be created, the skill is copied and its hash recorded. A real directory of yours at that path is never replaced, and `devos doctor` reports missing, broken or stale links.

---

## Claude Code plugin

Dev-OS also ships as a Claude Code plugin with the default agents, the commands, the core skills and the lifecycle hooks:

```text
/plugin marketplace add olitech1010/dev-os
/plugin install devos@olives-devos
```

This needs `@olives/devos` 5.4.0 published to npm, because the marketplace entry in `.claude-plugin/marketplace.json` uses a `command` source that builds the pinned version on your machine. That source type needs Claude Code v2.1.229 or later. The install shows you the build command and asks you to accept it before running anything, and Claude Code re-runs it once per session (the pinned version is cached under `~/.devos/claude-plugin/`). The plugin's hooks only act in projects that have been set up with `devos init` (they look for `.agents/manifest.json`); in any other repository they do nothing. To build the plugin locally instead:

```bash
devos build-plugin --out dist/claude-plugin
claude --plugin-dir dist/claude-plugin
```

Two cautions:

- **Do not enable the plugin in a project that already has the Dev-OS hooks wired in `.claude/settings.json`.** Every gate would run twice.
- Plugin agents ignore `permissionMode`, `hooks` and `mcpServers`, and a plugin cannot add permission rules or git hooks. `npx @olives/devos init` stays the primary install; the plugin suits trying Dev-OS out or using it where a project install is not possible.

---

## Memory and state files

| File | Owner | Purpose |
|---|---|---|
| `docs/CURRENT_STATE.md` | Orchestrator | Active task, status and branch. Must be updated before a session that changed code ends (Hard Rule 13; the Stop hook checks it). |
| `docs/LESSONS.md` | Orchestrator | Incidents, root causes and fixes. Agents read it before working in a domain. |
| `docs/TASK_BOARD.md` | Orchestrator | Task DAG. In `guided` and `auto` mode, solo production writes need an `[ IN_PROGRESS ]` task with an `Assignee:`. |
| `.agents/memory/session.json` | Hooks | Locked mode for the session. Change it with `devos mode <mode>`. |
| `.agents/memory/decisions/` | Agents | ADRs |
| `.agents/memory/handoffs/` | Subagents | Handoff notes; the SubagentStop hook requires one after code changes |
| `.agents/memory/context.json` | Orchestrator | Compact project context |
| `.agents/memory/compact-state.json` | Hooks | What the session was doing when it compacted (PreCompact/PostCompact). Untracked. |
| `.agents/memory/task-completions.log` | Hooks | Every task closure the TaskCompleted hook saw. Untracked. |
| `.agents/memory/instructions-loaded.log` | Hooks | Instruction files Claude Code loaded this session. Untracked. |
| `.agents/manifest.json` | CLI | Installed version, packs, harnesses, hooks choice, and a sha256 for each generated file |
| `.agents/telemetry/events.jsonl` | `telemetry` skill | Local failure log; no secrets |

Run `devos scaffold` to recreate missing state files, and `devos memory doctor` to check the vault.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `[ FAIL ]` "Direct 'git commit' is disabled" | Raw `git commit` | Run `devos commit` |
| `commit.sh` refuses in an agent session | The agent ran it without `--agent` | Ask the agent to commit through `/commit`, or run `devos commit` yourself |
| Secret scan blocks the commit | A key is staged | Remove it, read it from `process.env`, and revoke the key with the provider |
| UI edit blocked by the Design Gate | No `DESIGN.md` at the project root | Run `/design`, or let the UI Designer write it |
| Code edit blocked by the Orchestration Gate | `guided` or `auto` mode with no active task | Declare an `[ IN_PROGRESS ]` task with an `Assignee:` in `docs/TASK_BOARD.md`, or switch with `devos mode interactive` |
| A small edit was not fast-pathed | One of the TRIVIAL limits failed | Read the reason after `TRIVIAL fast path not applied:` |
| Claude keeps working when it tries to stop | Stop hook wants `docs/CURRENT_STATE.md` updated after code changes | Update it, or set `DEVOS_STOP_GATE=off` |
| `doctor` warns about skill links | `.claude/skills/` drifted | `devos skill sync` or `devos update` |
| Hooks seem to run twice | Plugin enabled on top of a project install | Disable the plugin |
| An edited agent or command was not updated | Dev-OS keeps edited files | `devos update --force` (backs up first) |
| Gitleaks not found | Not installed | `devos init --install-gitleaks`, or rely on the built-in scanner |
| On Windows, every tool call is blocked or errors | Dev-OS before 5.3.0 wired hooks to a POSIX shell that `cmd.exe` cannot run | `devos update` to 5.3.0 or later, which switches to the Node launcher |
| `doctor` says "no POSIX shell found" | Nothing on the machine can run the hook scripts, so nothing is enforced | Install Git for Windows (it ships bash), or set `DEVOS_SHELL` to a bash executable |
| You want the gates off entirely | — | `devos hooks off` (not renaming a config, which `devos update` undoes) |

---

## Contributing and publishing

This repository is the Dev-OS source. Edit `.agents/` sources, never generated `.claude/` output, and keep `bin/devos.js` free of dependencies. Read `.agents/AGENTS.md` before changing workflows. First-party files use no emojis and report status with `[ OK ]`, `[ WARN ]` and `[ FAIL ]`.

```bash
npm test                 # smoke test (scripts/smoke-test.js)
npm run eval             # eval runner (scripts/eval-runner.js)
npm run build:plugin     # devos build-plugin
.agents/scripts/humanize-check.sh README.md
```

Publishing to npm (maintainers):

```bash
npm pack --dry-run       # inspect the tarball
npm publish              # prepublishOnly runs the smoke test
```

After publishing a new version, update the pinned version in `.claude-plugin/marketplace.json`.

Further reading, installed into fresh projects under `docs/`: [Getting Started](templates/docs/GETTING_STARTED.md), [Tutorial](templates/docs/TUTORIAL.md), [Architecture](templates/docs/ARCHITECTURE.md), [Slash Commands](templates/docs/SLASH_COMMANDS.md).

## License

[MIT](LICENSE). Copyright (c) 2026 Clement Olives, Olives Technologies.

Dev-OS bundles skills adapted from third-party open-source projects. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists each one with its upstream source and license.
