#!/bin/bash

# Dev-OS Human Checkpoint & Commit Script
# Enforces a human approval token and a Conventional Commits subject, then runs
# `git commit` with DEVOS_COMMIT_APPROVED=true so the Dev-OS pre-commit hook
# (installed by install-hooks.sh) lets it through and runs its secret/env/db/UI/doc scans.
#
# Usage:
#   .agents/scripts/commit.sh                 interactive: approval token, type and message are
#                                             read from the controlling terminal (/dev/tty)
#   .agents/scripts/commit.sh --agent "<type>[(scope)][!]: <subject>[\n\n<body>]"
#                                             for agents, with commitPolicy "agent". Claude Code and
#                                             Antigravity ask the human to approve the command. In any
#                                             other harness this commits nothing: it saves the message
#                                             as a proposal that the human approves with commit.sh.
#   Windows (PowerShell, cmd.exe): node .agents/scripts/commit.js ... takes the same arguments.
#   DEVOS_HEADLESS_COMMIT=1 .agents/scripts/commit.sh "<type>[(scope)][!]: <subject>"
#                                             CI only (requires CI=true and no agent-shell marker):
#                                             no prompt; the message must be conventional
#
# What it checks: something is staged; a human approved (typed 'approve' on the terminal, or
# answered the Claude Code permission prompt in --agent mode); the commit message is valid.
# It does NOT run tests or QA itself.
#
# Who may commit from an agent shell:
#   Claude Code  the ask rule is in .claude/settings.json and the command has the literal spelling
#                that the rule matches, so the human answered the permission prompt.
#   Antigravity  the PreToolUse hook answered "force_ask" and left a one-time ticket in the git
#                directory holding the hash of this exact message. No ticket, no commit.
#   Others       nobody; the message is saved as a proposal and the human runs commit.sh.
# Headless mode also requires CI=true. The PreToolUse hook is only the first line of defense;
# these checks hold even when the hook's command-text parser is bypassed.

set -u

COMMIT_TYPES='feat|fix|docs|refactor|perf|style|test|chore|build|ci|revert'

echo "======================================"
echo "    Dev-OS Commit & Checkpoint"
echo "======================================"
echo ""
echo "Code must pass QA and receive Human Approval before committing."
echo ""

fail() {
    echo "[ FAIL ] $1" >&2
    [ $# -gt 1 ] && shift && for line in "$@"; do echo "         $line" >&2; done
    exit 1
}

HEADLESS="0"
if [ "${DEVOS_HEADLESS_COMMIT:-}" = "1" ] || [ "${DEVOS_HEADLESS_COMMIT:-}" = "true" ]; then
    HEADLESS="1"
fi

AGENT_MODE="0"
if [ "${1:-}" = "--agent" ]; then
    AGENT_MODE="1"
    shift
fi

# Keep in sync with AGENT_MARKERS in .agents/hooks/lib/hook-input.js and the pre-commit hook.
AGENT_MARKERS="CLAUDECODE CLAUDE_CODE_ENTRYPOINT GEMINI_CLI CODEX_SANDBOX CODEX_SANDBOX_NETWORK_DISABLED CODEX_THREAD_ID CURSOR_AGENT ANTIGRAVITY_AGENT OPENCODE_CLIENT AI_AGENT DSH_SHELL"
# Harnesses with no approval prompt Dev-OS can rely on: --agent only records a proposal there.
PROPOSAL_ONLY_MARKERS="GEMINI_CLI CODEX_SANDBOX CODEX_SANDBOX_NETWORK_DISABLED CODEX_THREAD_ID CURSOR_AGENT OPENCODE_CLIENT DSH_SHELL"
AGENT_MARKER=""
for marker in $AGENT_MARKERS; do
    if [ -n "${!marker:-}" ]; then
        AGENT_MARKER="$marker"
        break
    fi
done

if [ "${DEVOS_COMMIT_LAUNCHER:-}" = "js" ]; then
    ASK_RULE='Bash(node .agents/scripts/commit.js *)'
    SELF='node .agents/scripts/commit.js'
else
    ASK_RULE='Bash(.agents/scripts/commit.sh *)'
    SELF='.agents/scripts/commit.sh'
fi

git rev-parse --is-inside-work-tree >/dev/null 2>&1 || fail "Not inside a git repository."
REPO_ROOT=$(cd "$(git rev-parse --show-toplevel)" && pwd -P)
TICKET=$(git rev-parse --git-path devos-commit-ticket)
GRANT=$(git rev-parse --git-path devos-commit-grant)
PROPOSAL=$(git rev-parse --git-path devos-commit-proposal)
TICKET_MAX_AGE=1800

check_message() {
    printf '%s\n' "$1" | head -n 1 | grep -Eq "^($COMMIT_TYPES)(\([a-z0-9._/-]+\))?!?: .+" \
        || fail "Commit message is not a Conventional Commit: '$(printf '%s\n' "$1" | head -n 1)'" \
            "Expected: <type>[(scope)][!]: <subject>, type one of: ${COMMIT_TYPES//|/, }"
}

sha256_text() {
    printf '%s' "$1" | node -e 'const h=require("crypto").createHash("sha256");process.stdin.on("data",d=>h.update(d)).on("end",()=>console.log(h.digest("hex")))' 2>/dev/null
}

# take_ticket <message>: use up the one-time ticket the hook left. 0 when it is fresh and was
# issued for exactly this message. The ticket is removed whatever the answer.
TICKET_WHY=""
take_ticket() {
    if [ ! -f "$TICKET" ]; then TICKET_WHY="none"; return 1; fi
    local harness="" stamp="" sha="" now
    read -r harness stamp sha < "$TICKET"
    rm -f "$TICKET"
    now=$(date +%s)
    case "$stamp" in ''|*[!0-9]*) TICKET_WHY="unreadable"; return 1 ;; esac
    if [ $((now - stamp)) -gt "$TICKET_MAX_AGE" ]; then TICKET_WHY="expired"; return 1; fi
    if [ "$sha" != "$(sha256_text "$1")" ]; then TICKET_WHY="for a different message"; return 1; fi
    return 0
}

agent_policy_enabled() {
    [ -f "$REPO_ROOT/.agents/manifest.json" ] \
        && grep -Eq '"commitPolicy"[[:space:]]*:[[:space:]]*"agent"' "$REPO_ROOT/.agents/manifest.json"
}

ask_rule_wired() {
    command -v node >/dev/null 2>&1 || return 1
    node -e '
        const fs = require("fs");
        try {
            const s = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
            const ask = s && s.permissions && Array.isArray(s.permissions.ask) ? s.permissions.ask : [];
            process.exit(ask.includes(process.argv[2]) ? 0 : 1);
        } catch (e) { process.exit(1); }
    ' "$REPO_ROOT/.claude/settings.json" "$ASK_RULE" 2>/dev/null
}

# AGENT_PATH: prompt (a human approved this command), proposal (record it for the human).
AGENT_PATH=""
if [ "$AGENT_MODE" = "1" ]; then
    [ "$HEADLESS" = "0" ] || fail "DEVOS_HEADLESS_COMMIT cannot be combined with --agent."
    [ -n "${1:-}" ] || fail "--agent requires the commit message as the next argument." \
        "Usage: $SELF --agent \"feat(scope): subject\""
    check_message "$1"
    PROPOSAL_ONLY=""
    for marker in $PROPOSAL_ONLY_MARKERS; do
        if [ -n "${!marker:-}" ]; then PROPOSAL_ONLY="$marker"; break; fi
    done
    if ! agent_policy_enabled; then
        [ -z "${CLAUDECODE:-}" ] || [ -n "$PROPOSAL_ONLY" ] || fail "Agent commits are disabled (commitPolicy is not \"agent\")." \
            "Present your changes for human review and ask the human to commit." \
            "To let the agent commit with per-commit approval in the prompt: devos commit-policy agent"
        AGENT_PATH="proposal"
    elif [ -n "$PROPOSAL_ONLY" ]; then
        AGENT_PATH="proposal"
    elif [ -n "${CLAUDECODE:-}" ]; then
        ask_rule_wired || fail "The Claude Code approval prompt is not wired." \
            "$ASK_RULE must be listed under permissions.ask in .claude/settings.json (run: devos update)."
        [ "$0" = ".agents/scripts/commit.sh" ] && [ "$(pwd -P)" = "$REPO_ROOT" ] \
            || fail "Run exactly: $SELF --agent \"<message>\" from the repository root." \
                "Any other spelling skips the Claude Code approval prompt."
        AGENT_PATH="prompt"
    elif take_ticket "$1"; then
        AGENT_PATH="prompt"
    elif [ "$TICKET_WHY" = "none" ]; then
        AGENT_PATH="proposal"
    else
        fail "The approval for this commit is $TICKET_WHY." \
            "Run the command again with the message as one plain quoted argument (no variables, substitutions or line continuations)."
    fi
elif [ -n "$AGENT_MARKER" ]; then
    fail "Refusing to commit from an AI agent shell ($AGENT_MARKER is set)." \
        "Agent sessions commit with: $SELF --agent \"<type>(scope): <subject>\"" \
        "The human then approves it, in the harness prompt or by running $SELF themselves."
fi

if [ "$HEADLESS" = "1" ] && [ "${CI:-}" != "true" ]; then
    fail "Headless commit refused: DEVOS_HEADLESS_COMMIT is only honoured when CI=true." \
        "Run .agents/scripts/commit.sh interactively from a terminal instead."
fi

if git diff --cached --quiet 2>/dev/null; then
    fail "Nothing is staged. Stage the reviewed changes with 'git add <files>' first."
fi

# /dev/tty can exist and be readable while the process has no controlling terminal,
# so test that it can actually be opened.
has_tty() {
    ( : < /dev/tty ) 2>/dev/null
}

# Read from the controlling terminal so piped stdin cannot answer the prompts.
prompt_tty() {
    local prompt="$1"
    local reply=""
    printf '%s' "$prompt" > /dev/tty
    IFS= read -r reply < /dev/tty || fail "No input received from the terminal. Commit aborted."
    printf '%s' "$reply"
}

# 1a. No prompt in this harness: leave the message for the human. Nothing is committed.
if [ "$AGENT_PATH" = "proposal" ]; then
    printf '%s\n' "$1" > "$PROPOSAL" || fail "Could not save the commit proposal."
    echo "[ WARN ] Not committed: this harness has no approval prompt Dev-OS can rely on, so the human approves."
    echo "Proposed message:"
    printf '%s\n' "$1" | sed 's/^/    /'
    git diff --cached --stat
    echo ""
    echo "Tell the human to run ONE of these in their own terminal, then type 'approve':"
    echo "    .agents/scripts/commit.sh            (macOS, Linux, Git Bash)"
    echo "    node .agents/scripts/commit.js       (Windows PowerShell or cmd.exe)"
    exit 1
fi

# 1b. A human approved this exact command in the harness prompt before it ran.
if [ "$AGENT_PATH" = "prompt" ]; then
    echo "[ OK ] Agent commit approved in the harness permission prompt (commitPolicy: agent)."
    echo "Staged changes:"
    git diff --cached --stat
    echo ""
    # The pre-commit hook accepts an agent commit only while this file exists.
    date +%s > "$GRANT"
    trap 'rm -f "$GRANT"' EXIT
    printf '%s\n' "$1" | DEVOS_COMMIT_APPROVED=true DEVOS_AGENT_COMMIT=1 git commit -F - \
        || fail "git commit failed (see pre-commit output above)."
    rm -f "$PROPOSAL"
    echo "[ OK ] Commit successful!"
    exit 0
fi

# 2. Headless (CI) path: message from $1, validated, no prompts.
if [ "$HEADLESS" = "1" ]; then
    echo "[ WARN ] Headless commit authorized via DEVOS_HEADLESS_COMMIT (CI=true, no agent-shell marker)."
    MESSAGE="${1:-}"
    [ -n "$MESSAGE" ] || fail "Headless mode requires the commit message as the first argument." \
        "Usage: DEVOS_HEADLESS_COMMIT=1 .agents/scripts/commit.sh \"feat(scope): subject\""
    if ! printf '%s' "$MESSAGE" | head -n 1 | grep -Eq "^($COMMIT_TYPES)(\([a-z0-9._/-]+\))?!?: .+"; then
        fail "Commit message is not a Conventional Commit: '$MESSAGE'" \
            "Expected: <type>[(scope)][!]: <subject>, type one of: ${COMMIT_TYPES//|/, }"
    fi
    echo ""
    echo "Executing: git commit -m \"$MESSAGE\""
    DEVOS_COMMIT_APPROVED=true git commit -m "$MESSAGE" || fail "git commit failed (see pre-commit output above)."
    echo "[ OK ] Commit successful!"
    exit 0
fi

# 3. Interactive path: requires a real terminal.
if ! has_tty; then
    fail "Human approval requires an interactive terminal." \
        "Cannot open /dev/tty (piped input is blocked by policy)." \
        "Agents: stop and ask the human to run .agents/scripts/commit.sh." \
        "Authorized CI pipelines only: DEVOS_HEADLESS_COMMIT=1 with a message argument."
fi

echo "Staged changes:"
git diff --cached --stat
echo ""

# A message an agent proposed (see 1a). Approving it is the whole interaction.
if [ -s "$PROPOSAL" ]; then
    echo "Message proposed by the agent:"
    sed 's/^/    /' "$PROPOSAL"
    echo ""
    TOKEN=$(prompt_tty "Type 'approve' to commit with this message, 'edit' to write your own, anything else to stop: ")
    case "$TOKEN" in
        approve)
            check_message "$(cat "$PROPOSAL")"
            DEVOS_COMMIT_APPROVED=true git commit -F "$PROPOSAL" || fail "git commit failed (see pre-commit output above)."
            rm -f "$PROPOSAL"
            echo "[ OK ] Commit successful!"
            exit 0 ;;
        edit) ;;
        *) fail "Not approved. Commit aborted; the proposal is kept." ;;
    esac
fi

TOKEN=$(prompt_tty "Human Approval Token (type 'approve' to proceed): ")
[ "$TOKEN" = "approve" ] || fail "Invalid human approval token. Commit aborted."
echo "[ OK ] Human approval verified."

COMMIT_TYPE=$(prompt_tty "Commit Type (${COMMIT_TYPES//|/, }): ")
if ! printf '%s' "$COMMIT_TYPE" | grep -Eq "^($COMMIT_TYPES)(\([a-z0-9._/-]+\))?!?$"; then
    fail "Invalid commit type '$COMMIT_TYPE'."
fi

COMMIT_MESSAGE=$(prompt_tty "Commit Message: ")
[ -n "$COMMIT_MESSAGE" ] || fail "Commit message cannot be empty."

echo ""
echo "Executing: git commit -m \"$COMMIT_TYPE: $COMMIT_MESSAGE\""
DEVOS_COMMIT_APPROVED=true git commit -m "$COMMIT_TYPE: $COMMIT_MESSAGE" || fail "git commit failed (see pre-commit output above)."
rm -f "$PROPOSAL"

echo "[ OK ] Commit successful!"
