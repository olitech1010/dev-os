# Universal harness support and backlog release (5.4.0)

Status: approved by the owner on 2026-12-24 ("take over and work completely and autonomously").
Covers issues 14, 16, 17, 18, 19, 20, 21, 22, 23, 24 and 25, plus two owner reports: agents in
Antigravity cannot commit or push when asked, and some commands do not run on Windows.

## Findings that shaped the design

1. **Antigravity commits.** `pre-tool-use.sh` refused `commit.sh --agent` outside Claude Code, and
   `commit.sh` refused it again. Antigravity documents `force_ask`: "Always prompts you for approval,
   ignoring cached permissions" (antigravity.google/docs/hooks, read 2026-12-24). That is the same
   human checkpoint Claude Code gives, so the commit can be allowed there without weakening Rule 8.
2. **Antigravity gates were partly blind.** The current tool names are `write_file` and `edit_file`
   with a `Path` argument. Dev-OS knew only the older names, so the design and task-board gates
   never saw those writes. The SessionStart output shape has changed as well.
3. **Codex** documents that a hook cannot answer `ask`. **Cursor** docs could not be read, and an
   **OpenCode** saved approval can satisfy an `ask`. None of the three gives a prompt we can rely on.
4. **Windows.** `.sh` files do not start from PowerShell or cmd.exe. The OpenCode plugin spawned
   `bash` by name and then refused every call when it was missing. `bash` on PATH is often the WSL
   stub in System32, which cannot read `/c/...` paths. `which` and `npx` were spawned directly.
5. **Regressions since 5.3.0.** `claudeHooksWired` looked for the pre-5.3 command, so doctor and
   status said the hooks were not wired. One eval read a gitignored file, so `npm test` failed on
   every fresh clone.

## Design

### Commit and push (all harnesses)
- Claude Code: unchanged. The ask rule prompts the human.
- Antigravity: the hook answers `force_ask` and records a one-time ticket holding the hash of the
  commit message. `commit.sh --agent` needs that ticket, so it runs only after the hook has asked.
- Codex, Cursor, OpenCode, anything else: `commit.sh --agent` saves the message as a proposal and
  exits 1. The human runs `commit.sh` (or `devos commit`), sees the message, and types `approve`.
- `node .agents/scripts/commit.js` and `node .agents/scripts/run.js <script>` work in every shell.
- `git push` prompts in Antigravity as it already does in Claude Code.

### Security
- Exfiltration gate and action log (19), skill and MCP trust lock (18), dependency advisories (17),
  whole-repo security review with a verifier (23).

### Autonomous runs
- One headless adapter, `bin/lib/harness-exec.js`, runs a prompt through an installed agent CLI and
  returns text, tokens, cost and refused permissions. Issues 20, 21, 22 and 23 all use it.

### Design
- `design-research` skill (25) with capture, board and check scripts. The capture script also reads
  computed colours, fonts, radii and shadows from each live page.

### Optional
- Graft pack (14), `devos record` (24), CI and a tag-driven npm publish workflow (16).

## Not changed on purpose
- Every commit still needs a human answer. No policy lets an agent commit unprompted.
- `bin/devos.js` stays free of dependencies. Playwright, vhs and Graft are found, never bundled.
- `ui-ux-pro-max` stays as an optional pack. Removing it is a separate decision (R1).

## Verification
- `npm test` on Linux and macOS, and a portable suite on Windows, all in CI.
- Each feature has a test that runs offline against stubs or fixtures.
