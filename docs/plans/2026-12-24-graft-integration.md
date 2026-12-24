# Optional Graft codebase map

Status: built in 5.4.0. The owner asked for all open issues to be worked on without further check-ins, which covers this plan. Off by default, because Rule 12 needs a person to choose a dependency this large.

## Decision

Dev-OS runs one pinned version (`@nanonets/graft@0.32.0`) through `npx`, only in projects that ask for it with `devos init --with-graft` or `devos pack add graft`. Nothing is bundled.

## What was measured

- The package with its dependencies takes about 225 MB. The issue said 21 MB, which is the package alone.
- It needs Node `^20.16.0 || >=22.3.0`.
- `graft init . --yes --no-global --no-statusline --no-build --agents <ids>` needs the folder before `--agents`.
- It writes `.claude/settings.json` hooks, two helpers in `.claude/helpers/`, a skill, `.mcp.json`, a fenced block in `AGENTS.md`, `.cursor/` files, `.gitignore` and `.ignore`.
- It writes `~/.trail/install.json` in the home folder even with `--no-global`.
- It registers its MCP server without a version. Dev-OS rewrites that entry to the pinned one.
- `graft check` exits 1 when the map is missing or old. `graft blast` compares the working tree with HEAD.

## How it fits

- Dev-OS hooks stay first in `.claude/settings.json`, so the commit gate answers before Graft does.
- Every call sets `DO_NOT_TRACK=1`. No API key is asked for or stored.
- Agents are told to use the map only when `graft/INDEX.md` exists.
- On an old Node version or offline, init prints a `[ WARN ]` and goes on.
- `devos pack remove graft` lists what would go, and `--yes` removes it.

## Checked by

`scripts/tests/graft.test.js` with a stand-in for the package, and one live run in a scratch project: wired and built in 18 seconds, doctor passed, removal worked.
