# Plan: truthful gates, research-first UI, and reach (5.5.0)

Approved by: the owner handed the direction of the project to the agent on 2026-12-25
("I leave the rest in your hands"). Nothing is committed to main or published without them.

## Why

Five audits (industry, design research, first-time user, security, stock images) found that
some gates do not run where they are claimed to, UI can be built without research outside
/design and /auto, and non-Claude users are told to use commands they do not have.

## Stream A: gates
- Parse apply_patch / patch payloads so file gates see every edit.
- Protect hooks, harness settings and the manifest from agent writes.
- Catch PowerShell, cmd and `git.exe` forms; common destructive git forms.
- Install git hooks where git will look (core.hooksPath, worktrees); chain existing hooks.
- Recognise DeepSeek Harness (DSH_SHELL). Wider secret patterns.
- Allow deletes inside temp folders and searches that only mention gate state.

## Stream B: harnesses
- OpenCode plugin that loads on OpenCode 1 and 2.
- Commands usable where there are no slash commands (generated as skills).
- A generic target ("any agent", "deepseek") built on AGENTS.md and .agents/skills.
- Antigravity subagent tool names; stop generating undocumented rule files.
- Honest next steps, doctor output and README claims.
- Less text loaded at session start.

## Stream C: design and images
- Every UI path (command or plain request, any tool) researches real designs first.
- The design gate needs a References section; redesign researches too.
- Better sources and captures; keep source links; drop sources that return junk.
- Images: ask once, stock (default) or generated; free licensed stock downloaded and
  credited; people and places match the audience; the agent looks at each picture.

## Not in this round
Behavioural verification loop, ship-safety scan, a smaller "vibe mode". Recorded for next.

## Done when
`npm test` and evals pass, CI passes on Linux, macOS and Windows, and a fresh install was
exercised for each harness.
