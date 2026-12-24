---
name: codebase-map
description: "Use when exploring, changing or reviewing code in a project that has a graft/ folder: ask the codebase map where something is, who calls it and what a change affects before opening files."
---

# Codebase Map Skill

This project has a map of its own code in `graft/`, built by [Graft](https://github.com/NanoNets/Graft) without an AI model. Asking it costs less than opening files to find out where things are.

**Only when `graft/INDEX.md` exists.** Without it, search and read as usual. Never install it yourself: `devos pack add graft` is the human's decision.

## Ask first, then read

Use the `graft_*` MCP tools when your harness lists them. Otherwise run the pinned command below; `graft` stands for `npx -y @nanonets/graft@0.32.0`.

| You want to know | Command | MCP tool |
|---|---|---|
| What is in this project | `graft map` | `graft_repo_map` |
| Where something is done | `graft ask "how are sessions created"` | `graft_find_code` |
| What a file offers | `graft skeleton src/auth.ts` | `graft_file_api` |
| Who calls a function | `graft callers createSession` | `graft_trace_calls` |
| What a change affects | `graft blast` | - |

Open the file at the line you were given before you edit it. The map tells you where to look. The file is what is true.

## Keep it fresh

- Run `graft check` when an answer looks wrong. If it says the map is stale, run `graft build`.
- If a command fails, go back to normal search. Do not spend a turn on repairing the map.
- Results are the best matches and can miss some. Before you rename or delete a symbol, search for its name as text too.

## Reviews

QA, Security and code review run `graft blast` on the staged change and list the affected callers in the report. It is advice for the reviewer and never blocks a commit by itself.

## Limits

- `graft build --deep` sends code to a model provider and needs an API key. Run it only when the human asks. The key stays in the environment, never in a file.
- Graft sends anonymous usage counts unless `DO_NOT_TRACK=1` is set. Dev-OS sets it for the calls it makes and for the MCP server. `graft telemetry disable` turns it off for every other call on the machine.
- `graft/` is ignored by git. Do not commit it.
