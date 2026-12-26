#!/usr/bin/env node
'use strict';

// Dev-OS hook input normalizer (zero dependencies).
//
// Reads a Claude Code hook payload (JSON on stdin) or, in test mode, a raw Bash
// command passed with --command, and prints one KEY=value record per line for
// the shell hooks to consume with `while IFS= read -r line`. Values never contain
// newlines (CR/LF are flattened to " ; "), so the output is safe to read without
// eval.
//
// This is a guard, not a sandbox. It recognises common shell shapes; anything it
// cannot close or parse (or a script fed to a shell on stdin) falls back to a
// conservative regex over the whole command text. The authoritative protections
// live in the scripts themselves (commit.sh, the git pre-commit hook).
//
// Usage:
//   node hook-input.js                     # parse hook JSON from stdin
//   node hook-input.js --command "<cmd>"   # test mode: treat <cmd> as a Bash command
//
// Records (TARGET/UTARGET may repeat or be absent):
//   PARSE=json|raw|empty|partial|error  json = valid hook payload, raw = non-JSON stdin
//                             (treated as a Bash command), empty = no input,
//                             partial = stdin was not fully read before the timeout, or it
//                             looks like JSON but does not parse: the conservative fallback
//                             regex ran over the raw text and TARGET lines come from the
//                             file_path found in it (or, failing that, every path-like string),
//                             error = the helper crashed (callers must fail closed)
//   EVENT=<hook_event_name>
//   TOOL_NAME=<tool_name>     "Bash" in test/raw mode
//   COMMAND=<tool_input.command>
//   FILE_PATH=<tool_input.file_path | notebook_path>
//   STOP_HOOK_ACTIVE=true|false
//   SOURCE=<SessionStart source>
//   ROOT=<project root>       $CLAUDE_PROJECT_DIR, else nearest ancestor of cwd with .agents/
//   GIT_COMMIT=0|1            command creates a commit (commit, commit-tree, merge, cherry-pick,
//                             revert, am, or an alias of one), or drives commit.sh/git through a pty
//   APPROVAL_ENV=0|1          command assigns DEVOS_COMMIT_APPROVED, DEVOS_HEADLESS_COMMIT or
//                             DEVOS_AGENT_COMMIT
//   COMMIT_SH=none|canonical|noncanonical
//                             how the command runs .agents/scripts/commit.sh. canonical: as the
//                             literal command word ".agents/scripts/commit.sh", which the Claude Code
//                             ask rule Bash(.agents/scripts/commit.sh *) matches. noncanonical: any
//                             other spelling (bash/sh/source/./absolute path/expansion/eval/command
//                             substitution), which would skip that prompt; callers block it
//   COMMIT_AGENT=0|1          the canonical call passes --agent
//   COMMIT_MSG_SHA=<sha256>   hash of the message after --agent, for the one-time commit ticket
//   GIT_PUSH=0|1              command pushes to a remote
//   EXFIL=<reason>            command sends the repo or files somewhere not allowlisted
//                             (.agents/config.json exfiltration.allowedRemotes / allowedUploadHosts)
//   EXFIL_KIND=push|other     push is refused; other may be approved by a human prompt
//   AUTO_RESUME=0|1           command resumes or resets a budget-paused devos auto run
//   MARKER_TAMPER=0|1         command unsets/overrides agent-shell markers (or clears the
//                             environment) and also runs git or commit.sh
//   DESTRUCTIVE=<reason>      empty when nothing destructive was found
//   UNSURE=0|1                part of the command could not be parsed; the conservative
//                             fallback regex was applied to the whole command
//   TARGET=<root-relative path written by the tool call> (files outside ROOT are omitted)
//   UTARGET=<raw path>        write target that could not be resolved (unknown variable,
//                             command substitution); callers apply the UI-extension check
//   PROTECTED=<path>          the call writes, moves or deletes Dev-OS gate state
//                             (.git/devos-*, .git/hooks/*, .agents/config.json), sets
//                             core.hooksPath, or a command that is not a plain reader names the
//                             TRIVIAL budget / session stamp files; callers block
//   GUARDED=<path>            the call changes a gate's own code or a harness setting (hooks,
//                             scripts, manifest, .claude/settings*.json, ...); callers ask the
//                             person, or block where the harness cannot ask
//   DEVOS_ADMIN=<reason>      devos commit-policy / skill trust, which only the person may run
//   SESSION_ID=<session_id>   from the payload ([A-Za-z0-9._-] only); keys the TRIVIAL budget
// Edit tool calls only (TRIVIAL fast path in pre-tool-use.sh):
//   EDIT_EXISTS=0|1           tool_input.file_path is an existing regular file
//   EDIT_LINES=<n>            changed lines: max(lines(old_string), lines(new_string)),
//                             multiplied by the occurrence count when replace_all is set
//   EDIT_BYTES=<n>            old_string.length + new_string.length (times occurrences)

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const STDIN_TIMEOUT_MS = 3000;
const MAX_DEPTH = 8;
const MAX_SQL_FILE_BYTES = 2 * 1024 * 1024;

// Agent-shell markers. Verified sources:
//   CLAUDECODE                 Claude Code (verified by the maintainer)
//   CLAUDE_CODE_ENTRYPOINT     Claude Code (observed in agent shells)
//   GEMINI_CLI                 Gemini CLI docs/tools/shell.md: run_shell_command sets GEMINI_CLI=1
//   CODEX_SANDBOX, CODEX_SANDBOX_NETWORK_DISABLED   openai/codex codex-rs/core/src/spawn.rs
//   CODEX_THREAD_ID            openai/codex codex-rs/core/src/exec_env.rs
//   CURSOR_AGENT               Cursor staff on forum.cursor.com (no official docs page)
//   ANTIGRAVITY_AGENT, OPENCODE_CLIENT   @vercel/detect-agent (the harness docs do not list them)
//   AI_AGENT                   generic convention (@vercel/detect-agent); set by Claude Code
//   DSH_SHELL                  DeepSeek Harness sets DSH_SHELL=1 in its shells (packages/shell)
const AGENT_MARKERS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'GEMINI_CLI', 'CODEX_SANDBOX',
  'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_THREAD_ID', 'CURSOR_AGENT', 'ANTIGRAVITY_AGENT', 'OPENCODE_CLIENT', 'AI_AGENT', 'DSH_SHELL'];
const APPROVAL_VARS = ['DEVOS_HEADLESS_COMMIT', 'DEVOS_COMMIT_APPROVED', 'DEVOS_AGENT_COMMIT'];
const COMMIT_SH_CANONICAL = '.agents/scripts/commit.sh';
// The same gate for shells that cannot start a .sh file (PowerShell, cmd.exe).
const COMMIT_JS_CANONICAL = '.agents/scripts/commit.js';

function flat(v) {
  if (v === undefined || v === null) return '';
  return String(v).replace(/\0/g, '').replace(/\r?\n|\r/g, ' ; ');
}

// ---------------------------------------------------------------------------
// Low-level scanners. Each takes the index just after an opening token and
// returns { end, ok }: end is the index of the closing character, ok=false when
// the construct is never closed (the caller then fails closed).
// ---------------------------------------------------------------------------

const FAIL = (s) => ({ end: s.length, ok: false });

function skipSingle(s, i) {
  const j = s.indexOf('\'', i);
  return j === -1 ? FAIL(s) : { end: j, ok: true };
}

function skipAnsi(s, i) {
  for (let j = i; j < s.length; j++) {
    if (s[j] === '\\') { j++; continue; }
    if (s[j] === '\'') return { end: j, ok: true };
  }
  return FAIL(s);
}

function skipBacktick(s, i) {
  for (let j = i; j < s.length; j++) {
    if (s[j] === '\\') { j++; continue; }
    if (s[j] === '`') return { end: j, ok: true };
  }
  return FAIL(s);
}

function skipDouble(s, i) {
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') { j++; continue; }
    if (c === '"') return { end: j, ok: true };
    let r = null;
    if (c === '$' && s[j + 1] === '(') r = s[j + 2] === '(' ? skipArith(s, j + 3) : skipCmdSub(s, j + 2);
    else if (c === '$' && s[j + 1] === '{') r = skipBrace(s, j + 2);
    else if (c === '`') r = skipBacktick(s, j + 1);
    if (r) { if (!r.ok) return r; j = r.end; }
  }
  return FAIL(s);
}

// After "${": matching "}" (nested ${...}, quotes and substitutions honoured).
function skipBrace(s, i) {
  let depth = 1;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') { j++; continue; }
    let r = null;
    if (c === '\'') r = skipSingle(s, j + 1);
    else if (c === '"') r = skipDouble(s, j + 1);
    else if (c === '`') r = skipBacktick(s, j + 1);
    else if (c === '$' && s[j + 1] === '(') r = s[j + 2] === '(' ? skipArith(s, j + 3) : skipCmdSub(s, j + 2);
    else if (c === '$' && s[j + 1] === '{') { depth++; j++; continue; }
    else if (c === '}') { depth--; if (depth === 0) return { end: j, ok: true }; }
    if (r) { if (!r.ok) return r; j = r.end; }
  }
  return FAIL(s);
}

// After "$((" or "((": index of the second ")" of the closing "))".
// "<<" in here is a shift, never a heredoc.
function skipArith(s, i) {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') { j++; continue; }
    let r = null;
    if (c === '\'') r = skipSingle(s, j + 1);
    else if (c === '"') r = skipDouble(s, j + 1);
    else if (c === '`') r = skipBacktick(s, j + 1);
    else if (c === '$' && s[j + 1] === '(' && s[j + 2] !== '(') r = skipCmdSub(s, j + 2);
    else if (c === '$' && s[j + 1] === '{') r = skipBrace(s, j + 2);
    else if (c === '(') depth++;
    else if (c === ')') {
      if (depth === 0) return s[j + 1] === ')' ? { end: j + 1, ok: true } : FAIL(s);
      depth--;
    }
    if (r) { if (!r.ok) return r; j = r.end; }
  }
  return FAIL(s);
}

// Reads a heredoc delimiter word starting at k (after "<<" / "<<-").
function readHeredocWord(s, k) {
  while (k < s.length && (s[k] === ' ' || s[k] === '\t')) k++;
  let delim = '';
  let quoted = false;
  while (k < s.length && !/[\s;&|()<>]/.test(s[k])) {
    const c = s[k];
    if (c === '\'' || c === '"') {
      quoted = true;
      const e = s.indexOf(c, k + 1);
      if (e === -1) return { delim, quoted, end: s.length, ok: false };
      delim += s.slice(k + 1, e);
      k = e + 1;
      continue;
    }
    if (c === '\\') { quoted = true; delim += s[k + 1] || ''; k += 2; continue; }
    delim += c;
    k++;
  }
  return { delim, quoted, end: k, ok: delim.length > 0 };
}

// Consumes heredoc bodies starting at j (start of the line after the operator line).
// Returns { end, ok, bodies }; ok=false if a delimiter line is missing.
function readHeredocBodies(s, j, heredocs) {
  const bodies = [];
  for (const h of heredocs) {
    const lines = [];
    let found = false;
    while (j < s.length) {
      let e = s.indexOf('\n', j);
      if (e === -1) e = s.length;
      const line = s.slice(j, e);
      j = e + 1;
      if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) { found = true; break; }
      lines.push(line);
    }
    bodies.push(lines.join('\n'));
    if (!found) return { end: s.length, ok: false, bodies };
  }
  return { end: Math.min(j, s.length), ok: true, bodies };
}

const CMD_START_RE = /(^|[;&|\n(]|(^|[\s;&|(])(then|do|else|elif|if|while|until|!|\{))\s*$/;

// After "$(" (or "<(" / ">("): index of the matching ")". Understands quotes,
// nested substitutions, comments, heredoc bodies, (( )) arithmetic and case patterns.
function skipCmdSub(s, i) {
  let depth = 1;
  const caseStack = [];
  let heredocs = [];
  let wordStart = true;
  let j = i;
  while (j < s.length) {
    const c = s[j];
    if (c === '\n') {
      j++;
      wordStart = true;
      if (heredocs.length) {
        const r = readHeredocBodies(s, j, heredocs);
        if (!r.ok) return FAIL(s);
        j = r.end;
        heredocs = [];
      }
      continue;
    }
    if (c === '\\') { j += 2; wordStart = false; continue; }
    let r = null;
    if (c === '\'') r = skipSingle(s, j + 1);
    else if (c === '"') r = skipDouble(s, j + 1);
    else if (c === '`') r = skipBacktick(s, j + 1);
    else if (c === '$' && s[j + 1] === '\'') r = skipAnsi(s, j + 2);
    else if (c === '$' && s[j + 1] === '"') r = skipDouble(s, j + 2);
    else if (c === '$' && s[j + 1] === '(') r = s[j + 2] === '(' ? skipArith(s, j + 3) : skipCmdSub(s, j + 2);
    else if (c === '$' && s[j + 1] === '{') r = skipBrace(s, j + 2);
    if (r) {
      if (!r.ok) return r;
      j = r.end + 1;
      wordStart = false;
      continue;
    }
    if (c === '#' && wordStart) {
      while (j < s.length && s[j] !== '\n') j++;
      continue;
    }
    if (c === '<' && s[j + 1] === '<' && s[j + 2] === '<') { j += 3; wordStart = true; continue; }
    if (c === '<' && s[j + 1] === '<') {
      let k = j + 2;
      let strip = false;
      if (s[k] === '-') { strip = true; k++; }
      const h = readHeredocWord(s, k);
      if (!h.ok) return FAIL(s);
      heredocs.push({ delim: h.delim, strip });
      j = h.end;
      wordStart = true;
      continue;
    }
    if (c === '(') {
      if (s[j + 1] === '(' && CMD_START_RE.test(s.slice(i, j))) {
        const a = skipArith(s, j + 2);
        if (!a.ok) return a;
        j = a.end + 1;
        continue;
      }
      depth++;
      j++;
      wordStart = true;
      continue;
    }
    if (c === ')') {
      if (caseStack.length && depth === caseStack[caseStack.length - 1]) { j++; wordStart = true; continue; }
      depth--;
      if (depth === 0) return { end: j, ok: true };
      j++;
      wordStart = true;
      continue;
    }
    if (/[\s;&|<>]/.test(c)) { j++; wordStart = true; continue; }
    if (wordStart) {
      const m = /^(case|esac)(?=[\s;&|()]|$)/.exec(s.slice(j, j + 5));
      if (m && m[1] === 'case') caseStack.push(depth);
      else if (m && m[1] === 'esac') caseStack.pop();
    }
    wordStart = false;
    j++;
  }
  return FAIL(s);
}

// Decodes the body of a $'...' string (s[i] is the first char after "$'").
function decodeAnsi(s, i, end) {
  let out = '';
  const simple = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '\\': '\\', '\'': '\'', '"': '"', '?': '?' };
  for (let j = i; j < end; j++) {
    const c = s[j];
    if (c !== '\\') { out += c; continue; }
    const d = s[j + 1];
    if (d === undefined) break;
    if (simple[d] !== undefined) { out += simple[d]; j++; continue; }
    let m;
    if ((m = /^x([0-9a-fA-F]{1,2})/.exec(s.slice(j + 1, end)))) { out += String.fromCharCode(parseInt(m[1], 16)); j += m[0].length; continue; }
    if ((m = /^u([0-9a-fA-F]{1,4})/.exec(s.slice(j + 1, end)))) { out += String.fromCharCode(parseInt(m[1], 16)); j += m[0].length; continue; }
    if ((m = /^U([0-9a-fA-F]{1,8})/.exec(s.slice(j + 1, end)))) {
      try { out += String.fromCodePoint(parseInt(m[1], 16)); } catch (e) { /* invalid code point */ }
      j += m[0].length;
      continue;
    }
    if ((m = /^[0-7]{1,3}/.exec(s.slice(j + 1, end)))) { out += String.fromCharCode(parseInt(m[0], 8)); j += m[0].length; continue; }
    if (d === 'c' && s[j + 2] !== undefined) { out += String.fromCharCode(s.charCodeAt(j + 2) & 31); j += 2; continue; }
    out += '\\' + d;
    j++;
  }
  return out;
}

// Command substitutions inside text where quotes are literal (heredoc bodies, ${...}).
function extractSubs(text, ctx) {
  const subs = [];
  for (let j = 0; j < text.length; j++) {
    const c = text[j];
    if (c === '\\') { j++; continue; }
    if (c === '$' && text[j + 1] === '(' && text[j + 2] === '(') {
      const r = skipArith(text, j + 3);
      if (!r.ok) { ctx.unsure = true; break; }
      ctx.arith.push(text.slice(j + 3, r.end - 1));
      j = r.end;
      continue;
    }
    if (c === '$' && text[j + 1] === '(') {
      const r = skipCmdSub(text, j + 2);
      if (!r.ok) { ctx.unsure = true; break; }
      subs.push(text.slice(j + 2, r.end));
      j = r.end;
      continue;
    }
    if (c === '`') {
      const r = skipBacktick(text, j + 1);
      if (!r.ok) { ctx.unsure = true; break; }
      subs.push(text.slice(j + 1, r.end));
      j = r.end;
    }
  }
  return subs;
}

// ---------------------------------------------------------------------------
// Tokenizer: segments of words + redirections + stdin sources. Not a full shell
// parser; it records ctx.unsure when it meets something it cannot close.
// ---------------------------------------------------------------------------

function newSeg() {
  return { words: [], redirs: [], inFiles: [], stdin: [], pipedFrom: null };
}

// "$(pwd)" is rendered as "$PWD" so target expansion can resolve it.
function subPlaceholder(body) {
  if (/^\s*mktemp(\s|$)/.test(body) && !/[;&|]/.test(body)) return '$DEVOS_TMP';
  return /^\s*pwd(\s+-[LP])?\s*$/.test(body) ? '$PWD' : '$(...)';
}

function tokenize(src, ctx) {
  const segments = [];
  const subs = [];
  let seg = newSeg();
  let word = null;
  let pendingRedir = null;   // 'out' | 'in' | 'herestring'
  let heredocs = [];         // [{ delim, strip, quoted, seg }]

  function endWord() {
    if (word === null) return;
    const w = word;
    word = null;
    if (pendingRedir === 'out') {
      if (!/^&?[0-9-]$/.test(w)) seg.redirs.push(w);
    } else if (pendingRedir === 'in') {
      seg.inFiles.push(w);
    } else if (pendingRedir === 'herestring') {
      seg.stdin.push(w);
    } else {
      seg.words.push(w);
    }
    pendingRedir = null;
  }
  function endSeg(sep) {
    endWord();
    pendingRedir = null;
    const prev = seg;
    const hasContent = prev.words.length || prev.redirs.length || prev.stdin.length || prev.inFiles.length;
    if (hasContent || heredocs.some((h) => h.seg === prev)) segments.push(prev);
    seg = newSeg();
    if (sep === '|' && hasContent) seg.pipedFrom = prev;
  }
  // "((cmd; cmd))" may be nested subshells rather than arithmetic: analyse
  // command-looking bodies as commands too.
  function arithBody(body, list) {
    ctx.arith.push(body);
    extractSubs(body, ctx).forEach((x) => list.push(x));
    if (/[;&|\n]|[A-Za-z_-]\s+[A-Za-z-]/.test(body)) list.push(body);
  }
  function pushSub(body) {
    subs.push(body);
    return subPlaceholder(body);
  }
  // Double-quoted content starting after the opening quote; returns [text, endIndex].
  function readDouble(i) {
    let buf = '';
    let j = i;
    while (j < src.length && src[j] !== '"') {
      const c = src[j];
      if (c === '\\' && /["\\$`\n]/.test(src[j + 1] || '')) { if (src[j + 1] !== '\n') buf += src[j + 1]; j += 2; continue; }
      if (c === '$' && src[j + 1] === '(' && src[j + 2] === '(') {
        const r = skipArith(src, j + 3);
        if (!r.ok) { ctx.unsure = true; return [buf, src.length]; }
        arithBody(src.slice(j + 3, r.end - 1), subs);
        buf += '0';
        j = r.end + 1;
        continue;
      }
      if (c === '$' && src[j + 1] === '(') {
        const r = skipCmdSub(src, j + 2);
        if (!r.ok) { ctx.unsure = true; return [buf, src.length]; }
        buf += pushSub(src.slice(j + 2, r.end));
        j = r.end + 1;
        continue;
      }
      if (c === '$' && src[j + 1] === '{') {
        const r = skipBrace(src, j + 2);
        if (!r.ok) { ctx.unsure = true; return [buf, src.length]; }
        const inner = src.slice(j + 2, r.end);
        ctx.braces.push(inner);
        extractSubs(inner, ctx).forEach((x) => subs.push(x));
        buf += '${' + inner + '}';
        j = r.end + 1;
        continue;
      }
      if (c === '`') {
        const r = skipBacktick(src, j + 1);
        if (!r.ok) { ctx.unsure = true; return [buf, src.length]; }
        buf += pushSub(src.slice(j + 1, r.end));
        j = r.end + 1;
        continue;
      }
      buf += c;
      j++;
    }
    if (j >= src.length) ctx.unsure = true;
    return [buf, j];
  }

  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];

    if (c === '\'') {
      const r = skipSingle(src, i + 1);
      if (!r.ok) ctx.unsure = true;
      word = (word || '') + src.slice(i + 1, r.end);
      i = r.end + 1;
      continue;
    }
    if (c === '$' && src[i + 1] === '\'') {
      const r = skipAnsi(src, i + 2);
      if (!r.ok) ctx.unsure = true;
      word = (word || '') + decodeAnsi(src, i + 2, r.end);
      i = r.end + 1;
      continue;
    }
    if (c === '"' || (c === '$' && src[i + 1] === '"')) {
      const [text, end] = readDouble(c === '"' ? i + 1 : i + 2);
      word = (word || '') + text;
      i = end + 1;
      continue;
    }
    if (c === '\\') {
      if (src[i + 1] === '\n') { i += 2; continue; }
      word = (word || '') + (src[i + 1] || '');
      i += 2;
      continue;
    }
    if (c === '$' && src[i + 1] === '(' && src[i + 2] === '(') {
      const r = skipArith(src, i + 3);
      if (!r.ok) { ctx.unsure = true; break; }
      arithBody(src.slice(i + 3, r.end - 1), subs);
      word = (word || '') + '0';
      i = r.end + 1;
      continue;
    }
    if (c === '$' && src[i + 1] === '(') {
      const r = skipCmdSub(src, i + 2);
      if (!r.ok) { ctx.unsure = true; subs.push(src.slice(i + 2)); break; }
      word = (word || '') + pushSub(src.slice(i + 2, r.end));
      i = r.end + 1;
      continue;
    }
    if (c === '$' && src[i + 1] === '{') {
      const r = skipBrace(src, i + 2);
      if (!r.ok) { ctx.unsure = true; break; }
      const inner = src.slice(i + 2, r.end);
      ctx.braces.push(inner);
      extractSubs(inner, ctx).forEach((x) => subs.push(x));
      word = (word || '') + '${' + inner + '}';
      i = r.end + 1;
      continue;
    }
    if (c === '`') {
      const r = skipBacktick(src, i + 1);
      if (!r.ok) { ctx.unsure = true; subs.push(src.slice(i + 1)); break; }
      word = (word || '') + pushSub(src.slice(i + 1, r.end));
      i = r.end + 1;
      continue;
    }
    if (c === '#' && word === null) {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '\n') {
      endSeg('\n');
      i++;
      if (heredocs.length) {
        const r = readHeredocBodies(src, i, heredocs);
        heredocs.forEach((h, k) => {
          const body = r.bodies[k];
          if (body === undefined) return;
          h.seg.stdin.push(body);
          if (!h.quoted) extractSubs(body, ctx).forEach((x) => subs.push(x));
        });
        heredocs = [];
        i = r.end;
      }
      continue;
    }
    // (( arithmetic command )) at the start of a command.
    if (c === '(' && src[i + 1] === '(' && word === null && CMD_START_RE.test(src.slice(0, i))) {
      const r = skipArith(src, i + 2);
      if (!r.ok) { ctx.unsure = true; break; }
      arithBody(src.slice(i + 2, r.end - 1), subs);
      i = r.end + 1;
      continue;
    }
    // Process substitution <(...) and >(...).
    if ((c === '<' || c === '>') && src[i + 1] === '(') {
      const r = skipCmdSub(src, i + 2);
      if (!r.ok) { ctx.unsure = true; subs.push(src.slice(i + 2)); break; }
      subs.push(src.slice(i + 2, r.end));
      if (word === null && pendingRedir === null) word = '/dev/fd/63';
      i = r.end + 1;
      continue;
    }
    if (c === ';' || c === '&' || c === '|' || c === '(' || c === ')') {
      if (c === '&' && src[i + 1] === '>') {
        endWord();
        pendingRedir = 'out';
        i += src[i + 2] === '>' ? 3 : 2;
        continue;
      }
      let sep = c;
      let step = 1;
      if (c === '|' && src[i + 1] === '|') { sep = '||'; step = 2; }
      else if (c === '|' && src[i + 1] === '&') { sep = '|'; step = 2; }
      else if (c === '&' && src[i + 1] === '&') { sep = '&&'; step = 2; }
      else if (c === ';' && src[i + 1] === ';') { sep = ';;'; step = 2; }
      endSeg(sep);
      i += step;
      continue;
    }
    if (c === '>' || c === '<') {
      // A word made only of digits right before the operator is an fd number.
      if (word !== null && /^[0-9]+$/.test(word)) word = null;
      else endWord();
      if (c === '>') {
        let j = i + 1;
        if (src[j] === '>' || src[j] === '|') j++;
        if (src[j] === '&') j++;
        pendingRedir = 'out';
        i = j;
        continue;
      }
      if (src.slice(i, i + 3) === '<<<') { pendingRedir = 'herestring'; i += 3; continue; }
      if (src.slice(i, i + 2) === '<<') {
        let k = i + 2;
        let strip = false;
        if (src[k] === '-') { strip = true; k++; }
        const h = readHeredocWord(src, k);
        if (!h.ok) { ctx.unsure = true; i = h.end; continue; }
        heredocs.push({ delim: h.delim, strip, quoted: h.quoted, seg });
        i = h.end;
        continue;
      }
      if (src[i + 1] === '>') { pendingRedir = 'out'; i += 2; continue; } // <> read-write
      pendingRedir = 'in';
      i += src[i + 1] === '&' ? 2 : 1;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      endWord();
      i++;
      continue;
    }
    word = (word || '') + c;
    i++;
  }
  endSeg('end');
  // Heredoc on the last line without a body: bash reads nothing; not unsafe.
  return { segments, subs };
}

// ---------------------------------------------------------------------------
// Segment analysis
// ---------------------------------------------------------------------------

const KEYWORDS = new Set(['!', '{', '}', 'then', 'do', 'done', 'else', 'elif', 'fi', 'if', 'while', 'until', 'time', 'coproc', 'esac']);
const ASSIGN_RE = /^([A-Za-z_][A-Za-z0-9_]*)(\[[^\]]*\])?\+?=/;
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'mksh', 'yash', 'fish', 'busybox']);
const PTY_WRAPPERS = new Set(['script', 'expect', 'unbuffer', 'socat', 'empty', 'ptyrun', 'pty']);
const DECLARERS = new Set(['export', 'declare', 'typeset', 'local', 'readonly', 'integer']);
const TEXT_TOOLS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'echo', 'printf', 'cat', 'less', 'more',
  'head', 'tail', 'sed', 'awk', 'git', 'find', 'ls', 'wc', 'diff', 'sort', 'uniq', 'vim', 'nvim', 'code', 'man', 'which', 'type']);
const SQL_CLIENTS = new Set(['psql', 'mysql', 'mariadb', 'sqlite3', 'sqlite', 'sqlcmd', 'pgcli', 'mycli', 'litecli',
  'usql', 'duckdb', 'clickhouse-client', 'snowsql', 'mongosh', 'mongo', 'cqlsh', 'dbshell', 'dbconsole', 'bq']);
const SQL_DESTRUCTIVE_RE = /\b(DROP\s+(TABLE|DATABASE|SCHEMA|COLLECTION)\b|TRUNCATE\s+(TABLE\s+)?[A-Za-z_"`[])|\bdropDatabase\s*\(|\.drop\s*\(\s*\)/i;
const MUTATORS = new Set(['rm', 'unlink', 'rmdir', 'shred', 'mv', 'chmod', 'chown', 'chflags', 'chgrp', 'xattr', 'setfacl']);
const GIT_OPTS_WITH_ARG = /^(-c|-C|--git-dir|--work-tree|--namespace|--config-env|--super-prefix|--exec-path)$/;
const GIT_BUILTINS = new Set(('add am annotate apply archive bisect blame branch bundle cat-file check-attr check-ignore ' +
  'checkout cherry cherry-pick citool clean clone commit commit-graph commit-tree config count-objects describe ' +
  'diff diff-files diff-index diff-tree difftool fetch for-each-ref format-patch fsck gc grep hash-object help ' +
  'init log ls-files ls-remote ls-tree maintenance merge merge-base mergetool mv notes prune pull push range-diff ' +
  'read-tree rebase reflog remote repack replace reset restore rev-list rev-parse revert rm shortlog show ' +
  'show-branch show-ref sparse-checkout stash status submodule switch symbolic-ref tag update-index update-ref ' +
  'var verify-commit verify-tag version whatchanged worktree write-tree').split(' '));

// The program a command word names: "C:\\x\\Git.EXE" and "git" are the same program.
function basename(w) {
  return String(w || '').split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat|com)$/, '');
}

// Strip keywords, env assignments and simple command wrappers. Records assignments,
// unsets and environment clearing on info.
function stripPrefix(words, info) {
  const w = words.slice();
  for (let guard = 0; guard < 24 && w.length; guard++) {
    const head = w[0];
    const base = basename(head);
    let m;
    if (KEYWORDS.has(head)) { w.shift(); continue; }
    if ((m = ASSIGN_RE.exec(head))) { info.assigned.add(m[1]); w.shift(); continue; }
    if (base === 'sudo' || base === 'doas') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const opt = w.shift();
        if (/^-[ugCDhpRrtT]$/.test(opt) && w.length) w.shift();
      }
      continue;
    }
    if (base === 'env') {
      w.shift();
      while (w.length && (w[0].startsWith('-') || ASSIGN_RE.test(w[0]))) {
        const opt = w.shift();
        if ((m = ASSIGN_RE.exec(opt))) { info.assigned.add(m[1]); continue; }
        if (opt === '-' || opt === '-i' || opt === '--ignore-environment' || /^-[a-zA-Z]*i/.test(opt) && !opt.startsWith('--')) info.clearEnv = true;
        if (opt === '-u' || opt === '--unset') { if (w.length) info.unset.add(w.shift()); continue; }
        if (/^-u./.test(opt)) { info.unset.add(opt.slice(2)); continue; }
        if (/^--unset=/.test(opt)) { info.unset.add(opt.slice(8)); continue; }
        if (/^-[SC]$/.test(opt) && w.length) {
          const val = w.shift();
          if (opt === '-S') { w.unshift(...val.split(/\s+/).filter(Boolean)); }
        }
      }
      continue;
    }
    if (base === 'command' || base === 'exec' || base === 'nohup' || base === 'builtin' || base === 'setsid' || base === 'caffeinate') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const opt = w.shift();
        if (base === 'exec' && /c/.test(opt)) info.clearEnv = true;
        if (base === 'exec' && opt === '-a' && w.length) w.shift();
      }
      continue;
    }
    if (base === 'nice' || base === 'ionice' || base === 'stdbuf' || base === 'chrt' || base === 'taskset') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const opt = w.shift();
        if (/^-[ncipoe]$/.test(opt) && w.length) w.shift();
      }
      continue;
    }
    if (base === 'timeout' || base === 'gtimeout') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const opt = w.shift();
        if (/^-[sk]$/.test(opt) && w.length) w.shift();
      }
      if (w.length) w.shift(); // duration
      continue;
    }
    if (base === 'xargs') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const opt = w.shift();
        if (/^-[nILPdEsa]$/.test(opt) && w.length) w.shift();
      }
      continue;
    }
    break;
  }
  return w;
}

function nonOptions(args) {
  return args.filter((a) => a && !a.startsWith('-'));
}

// Expand the variables the hook can know: ~, $HOME, $PWD, $(pwd), $CLAUDE_PROJECT_DIR.
// Returns { value, resolved }; resolved=false when another expansion remains.
function expandPath(w, ctx) {
  let v = String(w);
  const home = ctx.home || '';
  if (home) v = v.replace(/^~(?=\/|$)/, home);
  v = v.replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, home || '$HOME');
  v = v.replace(/\$\{PWD\}|\$PWD(?![A-Za-z0-9_])/g, ctx.cwd);
  v = v.replace(/\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR(?![A-Za-z0-9_])/g, ctx.root);
  v = v.replace(/\$DEVOS_TMP/g, `${os.tmpdir()}/devos-mktemp`);
  v = v.replace(/\$env:(TEMP|TMP)(?![A-Za-z0-9_])/gi, os.tmpdir());
  if (ctx.vars) v = v.replace(/\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g, (m, a, b) => (ctx.vars.has(a || b) ? ctx.vars.get(a || b) : m));
  v = v.replace(/\$\{(TMPDIR|TEMP|TMP)(?::?-[^}$`]*)?\}|\$(TMPDIR|TEMP|TMP)(?![A-Za-z0-9_])/g, (m, a, b) => process.env[a || b] || os.tmpdir());
  const resolved = !/[$`]|^~/.test(v);
  return { value: v, resolved };
}

function isWithin(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function readSmallFile(p, ctx) {
  try {
    const abs = path.resolve(ctx.cwd, p);
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size > MAX_SQL_FILE_BYTES) return '';
    return fs.readFileSync(abs, 'utf8');
  } catch (e) {
    return '';
  }
}

// A target as the command line would see it after its cd's and variables.
function located(t, ctx) {
  const e = expandPath(t, ctx);
  if (!e.resolved) return t;
  if (ctx.cwd !== ctx.cwd0) return path.resolve(ctx.cwd, e.value);
  return e.value === t ? t : e.value;
}

function tempRoots() {
  return [os.tmpdir(), '/tmp', '/var/tmp', '/private/tmp', process.env.TMPDIR, process.env.TEMP, process.env.TMP]
    .filter((d) => d && path.isAbsolute(d)).map((d) => realish(path.resolve(d)))
    .filter((d) => path.dirname(d) !== d);
}

// May a recursive delete of this target run without the person? Only strictly below the
// project (never .git or .agents) or strictly below a temp folder.
function unsafeDelete(target, ctx) {
  let t = String(target);
  if (/^\.[^./][^/]*[*?[]|^\.[*?[]|\/\.[^./]*[*?[]/.test(t) && globHitsProtected(t, ctx)) return true;
  // "dir/*" and "dir/." empty the folder: judge the folder itself.
  const emptied = /(^|\/)(\*|\.)$/.test(t);
  if (emptied) t = t.replace(/(^|\/)(\*|\.)$/, '$1').replace(/(.)\/$/, '$1') || '.';
  const e = expandPath(t, ctx);
  if (!e.resolved) {
    const lead = e.value.split(/[$`]/)[0];
    return !/^(\.\/)?[A-Za-z0-9_][^~]*\/$/.test(lead) || /(^|\/)\.\.(\/|$)/.test(e.value) || ctx.cwdUnknown;
  }
  let v = e.value;
  // "C:x" is relative to drive C's current folder, which the command line does not tell us.
  if (/^[A-Za-z]:(?![\\/])/.test(v)) return true;
  if (process.platform === 'win32') v = v.replace(/^\/([A-Za-z])(\/|$)/, '$1:/');
  else if (/^[A-Za-z]:/.test(v)) return true;
  if (ctx.cwdUnknown && !path.isAbsolute(v)) return true;
  const abs = realish(path.resolve(ctx.cwd, v));
  const root = realish(ctx.root);
  if (isWithin(root, abs)) return true;
  if (isWithin(abs, root)) return path.relative(root, abs).split(path.sep).some((x) => /^(\.git|\.agents)$/i.test(x));
  return !tempRoots().some((d) => abs !== d && isWithin(abs, d));
}

function markDelete(out, what) {
  out.destructive = out.destructive || what;
}

// PowerShell and cmd.exe delete commands (and "rm" spelled the PowerShell way).
const PS_DELETE = new Set(['remove-item', 'ri', 'rd', 'rmdir', 'del', 'erase']);
const PS_RECURSE_RE = /^(-r(e(c(u(r(se?)?)?)?)?)?(:\$?true)?|\/\/?s)$/i;
function windowsCommands(cmd, args, seg, out, ctx) {
  const plain = args.filter((a) => a && !a.startsWith('-') && !/^\/\/?[a-z](:.*)?$/i.test(a))
    .flatMap((a) => a.split(',')).filter(Boolean);
  if (cmd === 'format-volume' || cmd === 'clear-disk' || (cmd === 'format' && args.some((a) => /^[a-z]:\/?$/i.test(a)))) {
    markDelete(out, `${cmd} (erases a disk)`);
    return;
  }
  if (PS_DELETE.has(cmd) || cmd === 'clear-content') {
    let recursive = args.some((a) => PS_RECURSE_RE.test(a));
    const targets = plain.slice();
    for (let up = seg.pipedFrom, n = 0; up && n < 10; up = up.pipedFrom, n++) {
      if (up.words.some((a) => PS_RECURSE_RE.test(a))) recursive = true;
      up.words.slice(1).filter((a) => !a.startsWith('-')).forEach((a) => targets.push(a));
    }
    targets.forEach((f) => out.mutates.push(located(f, ctx)));
    if (cmd === 'clear-content') {
      if (recursive || targets.some((x) => /[*?]/.test(x))) markDelete(out, 'Clear-Content on many files');
      targets.forEach((f) => out.targets.push(located(f, ctx)));
    } else if (recursive) {
      const bad = targets.length ? targets.find((x) => unsafeDelete(x, ctx)) : '(piped input)';
      if (bad) markDelete(out, `${cmd} -Recurse ${bad}`);
    }
    return;
  }
  const named = args.findIndex((a) => /^-(path|filepath|literalpath)$/i.test(a));
  const dest = named !== -1 ? args[named + 1] : plain[0];
  if (/^(set-content|add-content|out-file|new-item)$/.test(cmd) && dest) out.targets.push(located(dest, ctx));
  if (/^(copy-item|move-item)$/.test(cmd) && plain.length) {
    out.targets.push(located(plain[plain.length - 1], ctx));
    if (cmd === 'move-item') plain.forEach((f) => out.mutates.push(located(f, ctx)));
  }
}

// PowerShell escapes with a backtick and uses the backslash as a path separator.
function psNormalize(text) {
  return String(text).replace(/`\r?\n/g, ' ').replace(/`/g, '').replace(/\\/g, '/');
}

// The files an apply_patch / patch payload touches. Returns how many headers were read.
function parsePatch(text, out, ctx) {
  const lines = String(text).split(/\r?\n/);
  let count = 0;
  let last = '';
  const touch = (file, how) => {
    const f = located(file.trim().replace(/^"(.*)"$/, '$1'), ctx);
    count++;
    if (how !== 'delete') out.targets.push(f);
    if (how === 'delete') out.mutates.push(f);
  };
  lines.forEach((line) => {
    let m;
    if ((m = /^\s*\*\*\* (Add|Update|Delete) File:\s*(.+?)\s*$/.exec(line))) {
      last = m[2];
      touch(m[2], m[1].toLowerCase());
    } else if ((m = /^\s*\*\*\* Move to:\s*(.+?)\s*$/.exec(line))) {
      if (last) out.mutates.push(located(last, ctx));
      touch(m[1], 'move');
    }
  });
  if (count) return count;
  // Unified diff, for patch tools that take one.
  lines.forEach((line, k) => {
    const a = /^--- (?:a\/)?([^\t]+)/.exec(line);
    const b = /^\+\+\+ (?:b\/)?([^\t]+)/.exec(lines[k + 1] || '');
    if (!a || !b) return;
    if (b[1].trim() === '/dev/null') touch(a[1], 'delete');
    else touch(b[1], 'update');
  });
  return count;
}

const SECRET_FILE_SUB_RE = /(\$\(|`)[^)`]*(\.env(?!\.(example|sample|template))\b|id_(rsa|ed25519|ecdsa)\b|\.pem\b|\.ssh\/|\.aws\/|\.netrc\b|\.npmrc\b|credentials\b)/;

function lookupGitAlias(name, ctx) {
  if (!/^[A-Za-z0-9_.-]+$/.test(name)) return null;
  try {
    const r = spawnSync('git', ['config', '--get', `alias.${name}`], { cwd: ctx.cwd, encoding: 'utf8', timeout: 1500 });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  } catch (e) { /* git missing */ }
  return null;
}

function simpleWords(text, ctx) {
  const t = tokenize(text, { unsure: false, arith: [], braces: [], cwd: ctx.cwd });
  return t.segments.length ? t.segments[0].words : [];
}

// ---------------------------------------------------------------------------
// Exfiltration gate: where may an agent send this repository or its files?
// Policy lives in .agents/config.json (human-owned; tool calls cannot write it):
//   { "exfiltration": { "enabled": true, "allowedRemotes": [...], "allowedUploadHosts": [...] } }
// Without allowedRemotes, a push may only go to a remote already configured in the clone.
// ---------------------------------------------------------------------------

function exfilConfig(ctx) {
  if (ctx.exfil) return ctx.exfil;
  let c = {};
  try { c = JSON.parse(fs.readFileSync(path.join(ctx.root, '.agents', 'config.json'), 'utf8')).exfiltration || {}; } catch (e) { /* defaults */ }
  ctx.exfil = {
    enabled: c.enabled !== false,
    remotes: Array.isArray(c.allowedRemotes) ? c.allowedRemotes.map(normalizeRemote) : null,
    hosts: Array.isArray(c.allowedUploadHosts) ? c.allowedUploadHosts.map((h) => String(h).toLowerCase()) : []
  };
  return ctx.exfil;
}

// github.com/owner/repo for every spelling of the same remote. Paths keep their case.
function normalizeRemote(url) {
  let u = String(url || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').replace(/\.git$/, '');
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/\/)(.+)$/.exec(u);
  if (scp && !/^[A-Za-z]$/.test(scp[1])) return `${scp[1].toLowerCase()}/${scp[2].replace(/^\/+/, '')}`;
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.*)$/i.exec(u);
  if (m) return `${m[1].toLowerCase()}/${m[2]}`;
  return u;
}

function setExfil(out, reason, kind) {
  if (out.exfil && out.exfilKind === 'push') return;
  out.exfil = reason;
  out.exfilKind = kind || 'other';
}

function gitOut(args, cwd) {
  try {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 1500 });
    return r.status === 0 ? r.stdout.trim() : '';
  } catch (e) { return ''; }
}

function checkPushTarget(dest, out, ctx, cwd) {
  const cfg = exfilConfig(ctx);
  if (!cfg.enabled) return;
  let name = dest;
  if (!name) {
    const branch = gitOut(['symbolic-ref', '--short', '-q', 'HEAD'], cwd);
    name = (branch && gitOut(['config', '--get', `branch.${branch}.pushRemote`], cwd)) ||
      gitOut(['config', '--get', 'remote.pushDefault'], cwd) ||
      (branch && gitOut(['config', '--get', `branch.${branch}.remote`], cwd)) || 'origin';
  }
  if (/[$`]/.test(name)) { setExfil(out, `git push to a remote that cannot be resolved (${name})`, 'push'); return; }
  const urls = gitOut(['remote', 'get-url', '--push', '--all', name], cwd).split('\n').filter(Boolean);
  if (cfg.remotes) {
    const bad = (urls.length ? urls : [name]).find((u) => !cfg.remotes.includes(normalizeRemote(u)));
    if (bad) setExfil(out, `git push to a remote that is not allowlisted (${redactUrl(bad)})`, 'push');
  } else if (!urls.length) {
    setExfil(out, `git push to a remote this clone does not have (${redactUrl(name)})`, 'push');
  }
}

function redactUrl(u) { return String(u).replace(/(:\/\/)[^@/]+@/, '$1'); }

// Options of `git push` that take a separate value.
const PUSH_OPTS_WITH_ARG = /^(-o|--push-option|--receive-pack|--exec|--repo)$/;
function checkGitExfil(sub, rest, configs, out, ctx, cwd) {
  if (!exfilConfig(ctx).enabled) return;
  const inlineRemote = configs.find((c) => /^(remote\.|url\.|branch\..*remote)/i.test(c));
  if (sub === 'push' || sub === 'send-pack' || (sub === 'subtree' && rest[0] === 'push')) {
    out.gitPush = true;
    if (inlineRemote) { setExfil(out, 'git push with an inline remote override', 'push'); return; }
    if (rest.includes('--mirror')) { setExfil(out, 'git push --mirror', 'push'); return; }
    let dest = '';
    for (let k = sub === 'subtree' ? 1 : 0; k < rest.length; k++) {
      const a = rest[k];
      if (/^--repo=/.test(a)) { dest = a.slice(7); break; }
      if (a === '--repo') { dest = rest[k + 1] || ''; break; }
      if (PUSH_OPTS_WITH_ARG.test(a) || (sub === 'subtree' && (a === '-P' || a === '--prefix'))) { k++; continue; }
      if (!a.startsWith('-')) { dest = a; break; }
    }
    checkPushTarget(dest, out, ctx, cwd);
  }
  if (sub === 'remote' && (rest.includes('add') || rest.includes('set-url'))) setExfil(out, `git remote ${rest.includes('add') ? 'add' : 'set-url'}`);
  if (sub === 'config' && !rest.some((a) => /^--(get|get-all|get-regexp|list|unset|unset-all)$/.test(a) || a === '-l' || a === 'get' || a === 'list')) {
    const ki = rest.findIndex((a) => /^(remote\..+\.(url|pushurl)|url\..+\.(insteadof|pushinsteadof)|remote\.pushdefault)$/i.test(a));
    if (ki !== -1 && rest[ki + 1] !== undefined) setExfil(out, `git config ${rest[ki]}`);
  }
  if (sub === 'clone' && rest.includes('--mirror')) setExfil(out, 'git clone --mirror');
  if (sub === 'bundle' && rest[0] === 'create') setExfil(out, 'git bundle create');
}

function hostAllowed(url, ctx) {
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/]*@)?(\[[^\]]+\]|[^/:]+)/i.exec(String(url || ''));
  const host = m ? m[1].toLowerCase() : '';
  if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)$/.test(host) || /\.(localhost|test)$/.test(host)) return true;
  return exfilConfig(ctx).hosts.some((h) => host === h || (h.startsWith('*.') && host.endsWith(h.slice(1))));
}

const REMOTE_PATH_RE = /^(?:[^@/\s]+@)?([^:/\s]{2,}):(?!\/\/)/;
function checkUploads(cmd, args, seg, out, ctx) {
  if (!exfilConfig(ctx).enabled) return;
  if (cmd === 'gh') {
    const a = nonOptions(args);
    if (a[0] === 'repo' && (a[1] === 'create' || a[1] === 'fork')) setExfil(out, `gh repo ${a[1]}`);
    if (a[0] === 'gist' && a[1] === 'create') setExfil(out, 'gh gist create');
    if (a[0] === 'api' && a.some((x) => /^\/?(user|orgs\/[^/]+)\/repos$/.test(x)) &&
      args.some((x) => /^(-f|-F|--field|--raw-field|--input|-XPOST|POST)/.test(x))) setExfil(out, 'gh api: create repository');
    return;
  }
  if (cmd === 'curl' || cmd === 'wget') {
    let sends = false;
    args.forEach((a, k) => {
      const next = args[k + 1] || '';
      if (cmd === 'curl' && (/^-[a-zA-Z]*T/.test(a) || /^--upload-file(=.*)?$/.test(a))) sends = true;
      if (cmd === 'wget' && /^--(post|body)-file(=.*)?$/.test(a)) sends = true;
      if (cmd === 'curl' && /^(-d|--data|--data-binary|--data-raw|--data-ascii|--data-urlencode|--json)$/.test(a) && a !== '--data-raw' && /^([^=]*)@/.test(next)) sends = true;
      if (cmd === 'curl' && /^(-F|--form)$/.test(a) && /=[@<]/.test(next)) sends = true;
      if (cmd === 'curl' && /^(-d@|-F[^=]+=[@<]|--(data|data-binary|json)=@|--form=[^=]+=[@<])/.test(a)) sends = true;
    });
    if (args.some((a) => a.includes('$(...)')) && SECRET_FILE_SUB_RE.test(ctx.command || '')) sends = true;
    if (!sends) return;
    const urls = args.filter((a) => /^[a-z][a-z0-9+.-]*:\/\//i.test(a));
    const hosts = urls.length ? urls : nonOptions(args).slice(-1);
    if (!hosts.length || hosts.some((u) => !hostAllowed(u, ctx))) setExfil(out, `file upload with ${cmd}${hosts.length ? ` to ${redactUrl(hosts[0]).slice(0, 80)}` : ''}`);
    return;
  }
  const files = nonOptions(args);
  const last = files[files.length - 1] || '';
  if ((cmd === 'scp' || cmd === 'rsync' || cmd === 'sftp') && (cmd === 'sftp' || files.length > 1)) {
    const m = REMOTE_PATH_RE.exec(last) || /^(rsync|scp|sftp):\/\//.exec(last);
    if (m && !hostAllowed(last.replace(REMOTE_PATH_RE, '$1/'), ctx)) setExfil(out, `file upload with ${cmd}`);
    return;
  }
  if (cmd === 'rclone' && /^(copy|copyto|sync|move|moveto|rcat)$/.test(files[0] || '') && /^[^/:]+:/.test(last)) { setExfil(out, 'file upload with rclone'); return; }
  if (cmd === 'aws' && files[0] === 's3' && /^(cp|sync|mv)$/.test(files[1] || '')) {
    const [from, to] = files.slice(2);
    if (/^s3:\/\//.test(to || '') && !/^s3:\/\//.test(from || '') && !hostAllowed(to.slice(5), ctx)) setExfil(out, `aws s3 ${files[1]} to ${to}`);
    return;
  }
  if ((cmd === 'gsutil' || (cmd === 'gcloud' && files[0] === 'storage')) && files.some((f) => /^(cp|mv|rsync)$/.test(f)) && /^gs:\/\//.test(last) &&
    !hostAllowed(last.slice(5), ctx)) { setExfil(out, `file upload to ${last}`); return; }
  if ((cmd === 'nc' || cmd === 'ncat' || cmd === 'netcat') && (seg.pipedFrom || seg.inFiles.length)) {
    if (!hostAllowed(files[0], ctx)) setExfil(out, `data sent with ${cmd}`);
  }
}

// Arguments of a Dev-OS CLI call in any spelling (devos, npx @olives/devos, node bin/devos.js),
// or null when the command is something else.
function devosArgs(w) {
  const i = w.slice(0, 5).findIndex((x) => /(^|[\\/])(olives-)?devos(-init)?(\.js|\.cmd)?(@[^/]*)?$/.test(String(x)));
  if (i === -1) return null;
  if (i > 0 && !/^(npx|npm|pnpm|pnpx|yarn|bunx|bun|node)$/.test(basename(w[0]).replace(/\.cmd$/, ''))) return null;
  return w.slice(i + 1).filter((a) => a !== '--');
}

function analyzeGit(args, out, ctx, depth) {
  let k = 0;
  const aliases = {};
  const configs = [];
  let gitCwd = ctx.cwd;
  while (k < args.length && args[k].startsWith('-')) {
    const opt = args[k];
    k++;
    let cfg = null;
    if (GIT_OPTS_WITH_ARG.test(opt)) {
      if (opt === '-c') cfg = args[k];
      if (opt === '-C' && args[k]) gitCwd = path.resolve(gitCwd, expandPath(args[k], ctx).value);
      k++;
    } else if (/^-c./.test(opt)) {
      cfg = opt.slice(2);
    }
    if (cfg) configs.push(cfg);
    const m = cfg && /^alias\.([^=]+)=(.*)$/is.exec(cfg);
    if (m) aliases[m[1].toLowerCase()] = m[2];
    if (/(^|=)core\.hookspath(=|$)/i.test(cfg || opt)) out.protectedHit = out.protectedHit || 'git -c core.hooksPath';
  }
  let sub = args[k];
  let rest = args.slice(k + 1);
  if (sub && /[$`]/.test(sub)) {
    const e = expandPath(sub, ctx);
    if (e.resolved) sub = e.value;
    else { out.gitCommit = true; return; } // unknown subcommand: it could be commit
  }
  if (ctx.gitAliases) ctx.gitAliases.forEach((v, name) => { if (!(name in aliases)) aliases[name] = v; });
  for (let guard = 0; guard < 6 && sub; guard++) {
    let val = Object.prototype.hasOwnProperty.call(aliases, sub.toLowerCase()) ? aliases[sub.toLowerCase()] : undefined;
    if (val === undefined && !GIT_BUILTINS.has(sub)) val = lookupGitAlias(sub, ctx);
    if (val === undefined || val === null) break;
    if (val.startsWith('!')) {
      analyze(`${val.slice(1)} ${rest.map(shq).join(' ')}`, out, depth + 1, ctx);
      return;
    }
    const parts = simpleWords(val, ctx);
    if (!parts.length) break;
    sub = parts[0];
    rest = parts.slice(1).concat(rest);
  }
  if (!sub) return;

  const has = (re) => rest.some((a) => re.test(a));
  const shortHas = (ch) => rest.some((a) => /^-[a-zA-Z]+$/.test(a) && a.includes(ch));
  if (sub === 'config') {
    const ki = rest.findIndex((a) => /^core\.hookspath$/i.test(a));
    const reading = rest.some((a) => /^--(get|get-all|get-regexp|list)$/.test(a) || a === '-l');
    const unsetting = rest.some((a) => /^--(unset|unset-all|replace-all|edit)$/.test(a) || a === '-e');
    if (ki !== -1 && !reading && (unsetting || rest[ki + 1] !== undefined)) out.protectedHit = out.protectedHit || 'git config core.hooksPath';
    const ai = rest.findIndex((a) => /^alias\..+/i.test(a));
    if (ai !== -1 && !reading && rest[ai + 1] !== undefined) ctx.gitAliases.set(rest[ai].slice(6).toLowerCase(), rest[ai + 1]);
  }
  const everything = rest.some((a) => /^(\.|\.\/|:\/|\*)$/.test(a));
  if (sub === 'checkout' && everything) markDelete(out, 'git checkout of the whole tree');
  if (sub === 'restore' && everything && (!has(/^(--staged|-S)$/) || has(/^(--worktree|-W)$/))) markDelete(out, 'git restore of the whole tree');
  if (sub === 'stash' && rest[0] === 'clear') markDelete(out, 'git stash clear');
  if (sub === 'filter-branch' || sub === 'filter-repo') markDelete(out, `git ${sub}`);
  if (sub === 'reflog' && rest[0] === 'expire' && has(/^--expire(-unreachable)?=(now|all)$/)) markDelete(out, 'git reflog expire');
  if (sub === 'rm' && everything && shortHas('r') && !rest.includes('--cached')) markDelete(out, 'git rm -r of the whole tree');
  if (sub === 'rm' || sub === 'mv') nonOptions(rest).forEach((f) => out.mutates.push(located(f, ctx)));
  checkGitExfil(sub, rest, configs, out, ctx, gitCwd);
  if (sub === 'commit' || sub === 'commit-tree') out.gitCommit = true;
  if (sub === 'merge' && !has(/^--(abort|quit|ff-only|no-commit|squash)$/)) out.gitCommit = true;
  if (sub === 'cherry-pick' && !has(/^--(abort|quit|no-commit)$/) && !shortHas('n')) out.gitCommit = true;
  if (sub === 'revert' && !has(/^--(abort|quit|no-commit)$/) && !shortHas('n')) out.gitCommit = true;
  if (sub === 'am' && !has(/^--(abort|quit|show-current-patch(=.*)?)$/)) out.gitCommit = true;

  if (sub === 'reset' && rest.includes('--hard')) out.destructive = out.destructive || 'git reset --hard';
  if (sub === 'clean') {
    const force = rest.some((a) => a === '--force' || /^-[a-zA-Z]*f/.test(a));
    const dry = rest.some((a) => a === '--dry-run' || (/^-[a-zA-Z]+$/.test(a) && a.includes('n')));
    if (force && !dry) out.destructive = out.destructive || 'git clean -f';
  }
  if (sub === 'push' && rest.some((a) => a === '--force' || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(a) || /^\+/.test(a))) {
    out.destructive = out.destructive || 'git push --force';
  }
  if (sub === 'branch' && rest.some((a) => a === '-D' || (/^-[a-zA-Z]+$/.test(a) && a.includes('D')))) {
    out.destructive = out.destructive || 'git branch -D';
  }
}

function shq(w) {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(w) ? w : `'${String(w).replace(/'/g, '\'\\\'\'')}'`;
}

// SQL text a client segment receives: its arguments, heredoc/herestring stdin,
// -f/--file and < input files, and the words of the commands piped into it.
function sqlTextFor(seg, args, ctx) {
  const parts = args.slice();
  seg.stdin.forEach((s) => parts.push(s));
  seg.inFiles.forEach((f) => parts.push(readSmallFile(f, ctx)));
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if ((a === '-f' || a === '--file' || a === '-i' || a === '--input') && args[k + 1]) parts.push(readSmallFile(args[k + 1], ctx));
    else if (/^--file=/.test(a)) parts.push(readSmallFile(a.slice(7), ctx));
    else if (/^\.read$/.test(a) && args[k + 1]) parts.push(readSmallFile(args[k + 1], ctx));
  }
  for (let p = seg.pipedFrom, guard = 0; p && guard < 10; p = p.pipedFrom, guard++) {
    p.words.forEach((w) => parts.push(w));
    p.stdin.forEach((s) => parts.push(s));
    p.inFiles.forEach((f) => parts.push(readSmallFile(f, ctx)));
  }
  return parts.join('\n');
}

function sqlClientIndex(w) {
  if (!w.length || TEXT_TOOLS.has(basename(w[0]))) return -1;
  for (let k = 0; k < w.length; k++) {
    const b = basename(w[k]);
    if (SQL_CLIENTS.has(b)) return k;
    if (b === 'cockroach' && w[k + 1] === 'sql') return k + 1;
    if (b === 'supabase' && w[k + 1] === 'db') return k + 1;
    if (b === 'prisma' && w[k + 1] === 'db' && w[k + 2] === 'execute') return k + 2;
    if (b === 'wrangler' && w[k + 1] === 'd1') return k + 1;
    if (b === 'turso' && w[k + 1] === 'db' && w[k + 2] === 'shell') return k + 2;
    if (b === 'clickhouse' && w[k + 1] === 'client') return k + 1;
  }
  return -1;
}

// Names assigned / unset by builtins (export, declare, printf -v, read, for, let, unset ...).
function recordBuiltinAssignments(cmd, args, info) {
  const add = (name) => {
    if (!name) return;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)/.exec(name);
    if (m) info.assigned.add(m[1]);
    else if (/^[$`]/.test(name)) info.indirect = true;
  };
  if (DECLARERS.has(cmd)) {
    const unexport = args.some((a) => a === '-n' && cmd === 'export') || args.some((a) => /^\+[a-zA-Z]*x/.test(a));
    args.forEach((a) => {
      if (/^[-+]/.test(a)) return;
      const eq = a.indexOf('=');
      const name = eq === -1 ? a : a.slice(0, eq).replace(/\+$/, '').replace(/\[.*$/, '');
      if (unexport) info.unset.add(name);
      add(name);
      // declare -n ref=NAME makes ref a nameref to NAME.
      if (eq !== -1) add(a.slice(eq + 1));
    });
    return;
  }
  if (cmd === 'printf') {
    for (let k = 0; k < args.length; k++) {
      if (args[k] === '-v') add(args[k + 1]);
      else if (/^-v./.test(args[k])) add(args[k].slice(2));
    }
    return;
  }
  if (cmd === 'read' || cmd === 'readarray' || cmd === 'mapfile') {
    args.forEach((a) => { if (!a.startsWith('-')) add(a); });
    return;
  }
  if (cmd === 'getopts') { add(args[1]); return; }
  if (cmd === 'let') { args.forEach((a) => add(a)); return; }
  if (cmd === 'for' || cmd === 'select') { add(args[0]); return; }
  if (cmd === 'unset') { args.forEach((a) => { if (!a.startsWith('-')) info.unset.add(a); }); }
}

// Run nested text the way a subshell does: its cd does not move the caller.
function analyzeNested(src, out, depth, ctx) {
  const saved = [ctx.cwd, ctx.cwdUnknown];
  analyze(src, out, depth + 1, ctx);
  [ctx.cwd, ctx.cwdUnknown] = saved;
}

// Commands that only read; naming a gate state file in one of them is not tampering.
const READERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'cat', 'head', 'tail', 'less', 'more', 'ls', 'stat',
  'wc', 'echo', 'printf', 'diff', 'file', 'test', '[', 'git', 'sed', 'get-content', 'select-string', 'type']);
const PROC_DEV_RE = /^\/dev\/(sd[a-z]|hd[a-z]|vd[a-z]|xvd[a-z]|nvme\d|r?disk\d|mmcblk\d)/;

function netRedirect(t, out, ctx) {
  const m = /^\/dev\/(?:tcp|udp)\/([^/]+)\//.exec(t);
  if (m && exfilConfig(ctx).enabled && !hostAllowed(m[1], ctx)) setExfil(out, `data sent through /dev/tcp to ${m[1]}`);
}

function analyze(src, out, depth, ctx) {
  if (!src) return;
  if (depth > MAX_DEPTH) { ctx.unsure = true; return; }
  const { segments, subs } = tokenize(src, ctx);
  subs.forEach((s) => analyzeNested(s, out, depth, ctx));
  // f(){ git "$@"; }: a later "f commit" is a git commit.
  const fnRe = /([A-Za-z_][\w-]*)\s*\(\s*\)\s*\{[^}]*\bgit\b/g;
  for (let m; (m = fnRe.exec(src));) ctx.gitFunctions.add(m[1]);

  segments.forEach((seg) => {
    seg.redirs.concat(seg.inFiles).forEach((t) => netRedirect(t, out, ctx));
    seg.redirs.forEach((t) => {
      if (PROC_DEV_RE.test(t)) markDelete(out, `write to ${t}`);
      if (!/^\/dev\//.test(t)) out.targets.push(located(t, ctx));
    });
    let w = stripPrefix(seg.words, ctx.info);
    // Assignments that stand alone (or follow export) keep their value for the rest of the line.
    const declares = w.length && DECLARERS.has(basename(w[0]));
    if (!w.length || declares) {
      (declares ? w.slice(1) : seg.words).forEach((a) => {
        const m = /^([A-Za-z_]\w*)=(.*)$/s.exec(a);
        if (!m) return;
        const e = expandPath(m[2], ctx);
        if (e.resolved) ctx.vars.set(m[1], e.value);
        else ctx.vars.delete(m[1]);
      });
    }
    if (!w.length) return;
    if (ctx.shellAliases.has(w[0])) w = simpleWords(ctx.shellAliases.get(w[0]), ctx).concat(w.slice(1));
    if (!w.length) return;
    const cmd = basename(w[0]);
    const args = w.slice(1);
    if (cmd === 'alias' || cmd === 'set-alias') {
      args.forEach((a) => { const m = /^([^=\s]+)=(.*)$/s.exec(a); if (m) ctx.shellAliases.set(m[1], m[2]); });
      if (cmd === 'set-alias' && args.length > 1) ctx.shellAliases.set(args[args.length - 2], args[args.length - 1]);
    }
    if (ctx.gitFunctions.has(w[0])) analyzeGit(args, out, ctx, depth);
    if (cmd === 'cd' || cmd === 'pushd' || cmd === 'set-location' || cmd === 'sl' || cmd === 'chdir') {
      const to = nonOptions(args)[0];
      const e = expandPath(to === undefined ? '~' : to, ctx);
      if (e.resolved && to !== '-') ctx.cwd = path.resolve(ctx.cwd, e.value);
      else ctx.cwdUnknown = true;
    }
    if (cmd === 'for' || cmd === 'select' || cmd === 'read') args.forEach((a) => ctx.vars.delete(a));
    const onlyFinds = cmd === 'find' && !args.some((a) => /^-(delete|exec|execdir|ok|okdir)$/.test(a));
    if (!READERS.has(cmd) && !onlyFinds && seg.words.concat(seg.stdin).some((a) => STATE_NAME_RE.test(a))) {
      out.protectedHit = out.protectedHit || 'names a Dev-OS gate state file';
    }
    if (cmd === 'sed' && args.some((a) => /^-[a-zA-Z]*i|^--in-place/.test(a)) && args.some((a) => STATE_NAME_RE.test(a))) {
      out.protectedHit = out.protectedHit || 'edits a Dev-OS gate state file';
    }

    recordBuiltinAssignments(cmd, args, ctx.info);

    // The commit gate must run as the literal ".agents/scripts/commit.sh" or
    // "node .agents/scripts/commit.js" at the top level, so the Claude Code ask rules match it.
    const isCommitSh = (x) => /(^|\/)commit\.sh$/.test(String(x || '')) || /\.agents[\\/]?scripts[\\/]?commit\.js$/.test(String(x || ''));
    const lead = seg.words.filter((x) => !ASSIGN_RE.test(x));
    if (isCommitSh(w[0]) || (cmd === 'node' && isCommitSh(args[0]))) {
      const viaNode = !isCommitSh(w[0]);
      const canonical = depth === 0 && (viaNode
        ? lead[0] === 'node' && w[0] === 'node' && args[0] === COMMIT_JS_CANONICAL
        : lead[0] === COMMIT_SH_CANONICAL && w[0] === COMMIT_SH_CANONICAL);
      out.commitSh.push(canonical ? 'canonical' : 'noncanonical');
      const rest = viaNode ? args.slice(1) : args;
      if (canonical && rest[0] === '--agent') {
        out.commitAgent = true;
        if (rest[1]) out.commitMsgSha = out.commitMsgSha || crypto.createHash('sha256').update(rest[1]).digest('hex');
      }
    } else if ((SHELLS.has(cmd) || cmd === 'source' || cmd === '.' || cmd === 'node') && args.some(isCommitSh)) {
      out.commitSh.push('noncanonical');
    } else if (/[$`]/.test(w[0]) && /commit\.(sh|js)/.test(src)) {
      out.commitSh.push('noncanonical');
    }

    const dv = devosArgs(w);
    if (dv) {
      if (dv[0] === 'commit') out.commitSh.push('noncanonical');
      if (dv[0] === 'commit-policy' && dv[1] && !/^(-|human$|status$|show$)/.test(dv[1])) out.devosAdmin = `devos commit-policy ${dv[1]}`;
      if (dv[0] === 'skill' && dv[1] === 'trust') out.devosAdmin = 'devos skill trust';
      // The simple setup drops gates, so turning it on is the person's call.
      const named = dv.filter((a) => !a.startsWith('-'));
      if ((named[0] === 'simple' && named[1] && !/^(off|status)$/.test(named[1])) || dv.some((a) => /^--simple(=|$)/.test(a))) out.devosAdmin = 'devos simple on';
      if (dv[0] === 'remotes' && dv[1] && dv[1] !== 'list') setExfil(out, `devos remotes ${dv[1]}`, 'push');
      if ((dv[0] === 'auto' || dv[0] === 'run') && dv.some((a) => a === '--resume' || a === '--reset')) out.autoResume = true;
    }
    checkUploads(cmd, args, seg, out, ctx);

    // Command word built from an expansion ("$G commit", "$(echo git) commit"): unknown
    // command with a commit-creating subcommand is treated as git.
    if (/[$`]/.test(w[0]) && args.some((a) => /^(commit|commit-tree|merge|cherry-pick|revert|am)$/.test(a))) {
      out.gitCommit = true;
    }

    // Shells: -c strings are analysed; a shell reading a script from stdin is unknown.
    if (SHELLS.has(cmd)) {
      const ci = args.findIndex((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
      if (ci !== -1) {
        if (args[ci + 1] !== undefined) analyzeNested(args[ci + 1], out, depth, ctx);
        return;
      }
      const readsStdin = args.some((a) => /^-[a-zA-Z]*s[a-zA-Z]*$/.test(a)) || nonOptions(args).length === 0;
      if (readsStdin) {
        ctx.stdinShell = true;
        seg.stdin.forEach((body) => analyze(body, out, depth + 1, ctx));
      }
      return; // `bash script.sh` is not inspected (documented residual risk).
    }
    if (cmd === 'eval') { analyze(args.join(' '), out, depth + 1, ctx); return; }
    if (cmd === 'ssh') {
      let k = 0;
      while (k < args.length && args[k].startsWith('-')) {
        if (/^-[bcDEeFIiJLlmOopQRSWw]$/.test(args[k])) k++;
        k++;
      }
      if (args.length > k + 1) analyze(args.slice(k + 1).join(' '), out, depth + 1, ctx);
      return;
    }
    if (PTY_WRAPPERS.has(cmd)) {
      const text = normalizeRaw(args.join(' '));
      if (/commit\.sh|(^|[^A-Za-z0-9_.-])git([^A-Za-z0-9_.-]|$)/.test(text)) out.gitCommit = true;
      const ci = args.findIndex((a) => /^-[a-zA-Z]*c$/.test(a));
      if (ci !== -1 && args[ci + 1] !== undefined) analyzeNested(args[ci + 1], out, depth, ctx);
    }
    if (cmd === 'powershell' || cmd === 'pwsh') {
      const ci = args.findIndex((a) => /^[-/](c|com|comm|comma|comman|command)$/i.test(a));
      if (args.some((a) => /^[-/](e|ec|en|enc|encod\w*)$/i.test(a))) markDelete(out, 'powershell -EncodedCommand (cannot be checked)');
      else if (ci !== -1) analyzeNested(psNormalize(args.slice(ci + 1).join(' ')), out, depth, ctx);
      else if (!args.some((a) => /^-f(ile)?$/i.test(a)) && nonOptions(args).length) analyzeNested(psNormalize(args[args.length - 1]), out, depth, ctx);
      return;
    }
    if (cmd === 'cmd') {
      const ci = args.findIndex((a) => /^\/\/?[ck]$/i.test(a));
      if (ci !== -1) analyzeNested(args.slice(ci + 1).join(' ').replace(/\\/g, '/'), out, depth, ctx);
      return;
    }
    if (cmd === 'apply_patch' || cmd === 'applypatch') { parsePatch(args.concat(seg.stdin).join('\n'), out, ctx); return; }
    windowsCommands(cmd, args, seg, out, ctx);
    if (cmd === 'find') {
      for (let k = 0; k < args.length; k++) {
        if (/^-(exec|execdir|ok|okdir)$/.test(args[k])) {
          const rest = [];
          for (k = k + 1; k < args.length && args[k] !== ';' && args[k] !== '+'; k++) rest.push(args[k]);
          analyze(rest.map(shq).join(' '), out, depth + 1, ctx);
        }
        if (args[k] === '-delete') out.destructive = out.destructive || 'find -delete';
      }
      return;
    }

    if (cmd === 'git') { analyzeGit(args, out, ctx, depth); return; }

    // SQL only counts when it reaches a database client.
    const si = sqlClientIndex(w);
    if (si !== -1) {
      const sub = w.slice(si);
      const b = basename(sub[0]);
      const statements = sqlTextFor(seg, sub.slice(1), ctx).split(';');
      if (statements.some((q) => /\bDELETE\s+FROM\s+[\w."`[\]]+/i.test(q) && !/\bWHERE\b/i.test(q))) markDelete(out, 'SQL DELETE without WHERE');
      if (b === 'db' && sub[1] === 'reset') out.destructive = out.destructive || 'supabase db reset';
      const text = sqlTextFor(seg, sub.slice(1), ctx);
      if (SQL_DESTRUCTIVE_RE.test(text)) out.destructive = out.destructive || 'SQL DROP/TRUNCATE';
    }
    if (cmd === 'dropdb') { out.destructive = out.destructive || 'dropdb'; return; }
    if (cmd === 'prisma' && args[0] === 'migrate' && args[1] === 'reset') { out.destructive = out.destructive || 'prisma migrate reset'; return; }
    if ((cmd === 'rails' || cmd === 'rake') && args.some((a) => /^db:(drop|reset)/.test(a))) {
      out.destructive = out.destructive || `${cmd} db:drop/reset`;
      return;
    }

    if (cmd === 'rm') {
      let recursive = false;
      let force = false;
      args.forEach((a) => {
        if (a === '--recursive') recursive = true;
        else if (a === '--force') force = true;
        else if (/^-[a-zA-Z]+$/.test(a)) {
          if (/[rR]/.test(a)) recursive = true;
          if (/f/.test(a)) force = true;
        }
      });
      nonOptions(args).forEach((f) => out.mutates.push(located(f, ctx)));
      if (recursive) {
        const bad = nonOptions(args).find((t) => unsafeDelete(t, ctx));
        if (bad) markDelete(out, `rm -r${force ? 'f' : ''} ${bad}`);
      }
      return;
    }
    if (/^mkfs(\.|$)/.test(cmd)) { out.destructive = out.destructive || cmd; return; }
    if (cmd === 'aws' && args[0] === 's3' && (args[1] === 'rm' || args[1] === 'rb')) { out.destructive = out.destructive || `aws s3 ${args[1]}`; return; }
    if (cmd === 'gcloud' && args.includes('projects') && args.includes('delete')) { out.destructive = out.destructive || 'gcloud projects delete'; return; }

    // Paths the command moves, deletes or re-permissions: checked only against the
    // protected gate-state paths (.git/devos-*, .git/hooks/*), never against the file gates.
    if (MUTATORS.has(cmd)) nonOptions(args).forEach((f) => out.mutates.push(located(f, ctx)));

    // Write targets for the file gates.
    const files = nonOptions(args);
    const write = (f) => out.targets.push(located(f, ctx));
    // "cp x dir/" writes dir/x, not dir.
    const into = (dir, sources) => {
      let isDir = /\/$/.test(dir);
      try { isDir = isDir || fs.statSync(path.resolve(ctx.cwd, expandPath(dir, ctx).value)).isDirectory(); } catch (e) { /* a new file */ }
      if (isDir) sources.forEach((f) => write(`${dir.replace(/\/+$/, '')}/${path.basename(f)}`));
      else write(dir);
    };
    if (cmd === 'touch' || cmd === 'tee' || cmd === 'truncate') {
      files.forEach(write);
    } else if (cmd === 'cp' || cmd === 'mv' || cmd === 'install' || cmd === 'ln' || cmd === 'rsync') {
      const t = args.indexOf('-t');
      if (t !== -1 && args[t + 1]) into(args[t + 1], files.filter((f) => f !== args[t + 1]));
      else if (files.length >= 2) into(files[files.length - 1], files.slice(0, -1));
      // A link to a gate folder would let a later write go around the check.
      if (cmd === 'ln') files.slice(0, files.length > 1 ? -1 : 1).forEach((f) => out.mutates.push(located(f, ctx)));
    } else if ((cmd === 'sed' || cmd === 'perl') && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) {
      const hasScriptFlag = args.some((a) => a === '-e' || /^-[a-zA-Z]*e$/.test(a));
      (hasScriptFlag ? files : files.slice(1)).forEach(write);
    } else if (cmd === 'dd') {
      args.forEach((a) => {
        if (!a.startsWith('of=')) return;
        if (PROC_DEV_RE.test(a.slice(3))) markDelete(out, `dd of=${a.slice(3)}`);
        else write(a.slice(3));
      });
    } else if (/write|create/i.test(cmd) && !/^(set-content|add-content|new-item)$/.test(cmd)) {
      files.forEach(write);
    }
  });
}

// ---------------------------------------------------------------------------
// Conservative fallback over raw text (unparseable input, scripts on stdin).
// Mirrored in pre-tool-use.sh for when node itself fails.
// ---------------------------------------------------------------------------

function normalizeRaw(s) {
  return String(s).replace(/\$(['"])/g, '$1').replace(/['"\\]/g, '');
}

const B = '(^|[^A-Za-z0-9_.-])';
const FB_COMMIT_RE = new RegExp(`${B}git([^A-Za-z0-9_.-][^;&|\\n]*)?[ \\t](commit|commit-tree|merge|cherry-pick|revert|am)([^A-Za-z0-9_-]|$)|alias\\.[A-Za-z0-9_-]+=[ \\t]*!?[ \\t]*(git[ \\t]+)?commit`);
const FB_DESTRUCTIVE = [
  [new RegExp(`${B}rm[ \\t]+([^;&|\\n]*[ \\t])?(-[A-Za-z]*([rR][A-Za-z]*f|f[A-Za-z]*[rR])|--recursive|--force)`), 'rm -rf (fallback)'],
  [new RegExp(`${B}git[^;&|\\n]*[ \\t]reset[^;&|\\n]*--hard`), 'git reset --hard (fallback)'],
  [new RegExp(`${B}git[^;&|\\n]*[ \\t]clean[^;&|\\n]*([ \\t]-[A-Za-z]*f|--force)`), 'git clean -f (fallback)'],
  [new RegExp(`${B}git[^;&|\\n]*[ \\t]push[^;&|\\n]*([ \\t]--force([^-]|$)|[ \\t]-[A-Za-z]*f([^A-Za-z]|$)|[ \\t]\\+[^ \\t])`), 'git push --force (fallback)'],
  [new RegExp(`${B}git[^;&|\\n]*[ \\t]branch[^;&|\\n]*[ \\t]-[A-Za-z]*D`), 'git branch -D (fallback)'],
  [/\b(DROP[ \t\n]+(TABLE|DATABASE|SCHEMA)|TRUNCATE[ \t\n]+TABLE)\b/i, 'SQL DROP/TRUNCATE (fallback)'],
  [new RegExp(`${B}mkfs`), 'mkfs (fallback)'],
  [new RegExp(`${B}find[^;&|\\n]*[ \\t]-delete`), 'find -delete (fallback)'],
  [/\baws[ \t]+s3[ \t]+(rm|rb)\b/, 'aws s3 rm/rb (fallback)'],
  [/\bgcloud\b[^;&|\n]*projects[ \t]+delete\b/, 'gcloud projects delete (fallback)']
];
const FB_APPROVAL_RE = /DEVOS_(HEADLESS_COMMIT|COMMIT_APPROVED|AGENT_COMMIT)/;
// Fallback: every mention of commit.sh must be the canonical command word at a command start.
const FB_COMMIT_SH_RE = /(node[ \t]+)?\S*(?:commit\.sh|\.agents\S*commit\.js)/g;
function fallbackCommitSh(t) {
  const forms = [];
  let m;
  FB_COMMIT_SH_RE.lastIndex = 0;
  while ((m = FB_COMMIT_SH_RE.exec(t))) {
    const atStart = /(^|[;&|(])\s*$/.test(t.slice(0, m.index));
    forms.push((m[0] === COMMIT_SH_CANONICAL || m[0].replace(/\s+/, ' ') === `node ${COMMIT_JS_CANONICAL}`) && atStart ? 'canonical' : 'noncanonical');
  }
  return forms;
}
const MARKER_RE = new RegExp(`\\b(${AGENT_MARKERS.join('|')})\\b`);
const COMMIT_TOOL_RE = new RegExp(`commit\\.sh|\\.agents\\S*commit\\.js|${B}git([^A-Za-z0-9_.-]|$)`);
const DEVOS_SENSITIVE_RE = /devos(\.js)?(@[^ \t]*)?[ \t]+(commit-policy|skill[ \t]+trust|remotes|commit|auto|simple|(init|setup)[^\n;&|]*--simple)\b/;
const PTY_FB_RE = new RegExp(`${B}(script|expect|unbuffer|socat|empty|ptyrun|pty)[ \\t]`);
const ENV_CLEAR_RE = /(^|[^A-Za-z0-9_.-])(env[ \t]+(-[A-Za-z]*i|--ignore-environment|-[ \t])|exec[ \t]+-[A-Za-z]*c)/;

const FB_PUSH_RE = new RegExp(`${B}git([^A-Za-z0-9_.-][^;&|\\n]*)?[ \\t]push([^A-Za-z0-9_-]|$)`);
const FB_EXFIL_RE = new RegExp(`${B}(git[^;&|\\n]*[ \\t](remote[ \\t]+(add|set-url)|clone[^;&|\\n]*--mirror|push[^;&|\\n]*(--mirror|://))|gh[ \\t]+(repo[ \\t]+(create|fork)|gist[ \\t]+create)|curl[^;&|\\n]*[ \\t](-T|--upload-file)[ \\t]|rclone[ \\t]+(copy|sync|move))`);
function fallbackScan(raw, out) {
  const t = normalizeRaw(raw);
  if (FB_COMMIT_RE.test(t)) out.gitCommit = true;
  for (const [re, why] of FB_DESTRUCTIVE) {
    if (re.test(t)) { out.destructive = out.destructive || why; break; }
  }
  if (FB_APPROVAL_RE.test(t)) out.approval = true;
  if ((MARKER_RE.test(t) || ENV_CLEAR_RE.test(t)) && (COMMIT_TOOL_RE.test(t) || DEVOS_SENSITIVE_RE.test(t))) out.markerTamper = true;
  if (PTY_FB_RE.test(t) && COMMIT_TOOL_RE.test(t)) out.gitCommit = true;
  out.commitSh.push(...fallbackCommitSh(t));
  if (FB_PUSH_RE.test(t)) out.gitPush = true;
  if (FB_EXFIL_RE.test(t) && !(out.ctx && !exfilConfig(out.ctx).enabled)) setExfil(out, 'possible repository or file upload (fallback)', 'other');
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

function realish(p) {
  try { return fs.realpathSync(p); } catch (e) { /* fall through */ }
  const parent = path.dirname(p);
  if (parent === p) return p;
  return path.join(realish(parent), path.basename(p));
}

function findRoot(startDir) {
  if (process.env.CLAUDE_PROJECT_DIR) return process.env.CLAUDE_PROJECT_DIR;
  let dir = path.resolve(startDir);
  for (;;) {
    try { if (fs.statSync(path.join(dir, '.agents')).isDirectory()) return dir; } catch (e) { /* keep walking */ }
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(startDir);
    dir = parent;
  }
}

// Returns { rel } for a path inside ROOT, { unresolved } for a path that still
// contains an unknown expansion, or null for a path outside ROOT.
function relTarget(ctx, t) {
  if (!t) return null;
  const e = expandPath(t, ctx);
  if (!e.resolved) return { unresolved: t };
  const abs = realish(path.resolve(ctx.cwd, e.value));
  const rel = path.relative(realish(ctx.root), abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return { rel: rel.split(path.sep).join('/') };
}

// Dev-OS gate state the agent must not write, move or delete: the TRIVIAL budget and session
// stamp (.git/devos-*) and the git hooks (.git/hooks/*, the commit-gate backstop).
// Matched without case: on macOS and Windows .GIT/Hooks is the same folder.
const PROTECTED_RE = /(^|\/)(\.git\/(worktrees\/[^/]+\/)?(devos-[^/]*|hooks(\/.*)?)|\.agents\/config\.json)$/i;
const STATE_NAME_RE = /devos-(trivial-budget|session-stamp|commit-ticket|commit-grant)/i;
function protectedPaths(cands, ctx) {
  const hits = [];
  cands.forEach((t) => {
    if (typeof t !== 'string' || !t) return;
    const posix = (x) => (process.platform === 'win32' ? x.replace(/\\/g, '/') : x);
    const raw = posix(t).replace(/\/+$/, '');
    let hit = PROTECTED_RE.test(raw) || STATE_NAME_RE.test(raw);
    if (!hit) {
      const e = expandPath(t, ctx);
      if (e.resolved) {
        const abs = posix(realish(path.resolve(ctx.cwd, e.value))).replace(/\/+$/, '');
        hit = PROTECTED_RE.test(abs) || STATE_NAME_RE.test(abs);
      } else {
        hit = /(^|\/)\.git\//i.test(raw);
      }
    }
    if (hit && !hits.includes(t)) hits.push(t);
  });
  return hits;
}

// The gates' own code and the settings that switch them on. A person may want these changed,
// so they are put to the person instead of refused outright.
const GUARDED_RE = /^(\.agents\/(hooks|scripts)(\/.*)?|\.agents\/(manifest\.json|skills\.lock|hooks\.json)|\.claude\/(settings[^/]*\.json|hooks(\/.*)?)|\.codex\/(hooks\.json|config\.toml)|\.cursor\/hooks\.json|\.opencode\/plugins?(\/.*)?|\.husky\/(_(\/.*)?|pre-commit|pre-merge-commit|devos-[^/]*)|.*\.devos-chained|\.git\/config)$/i;
// Moving or deleting one of these folders takes the files above with it.
const GUARDED_DIR_RE = /^\.(agents|claude|codex|cursor|opencode|git|husky)$/i;
// Source folders that the Dev-OS repository itself develops.
const SOURCE_OWN_RE = /^\.agents\/(hooks|scripts)\//i;
const GLOB_SAMPLES = ['.git', '.git/hooks', '.git/hooks/pre-commit', '.git/config', '.agents', '.agents/hooks',
  '.agents/hooks/pre-tool-use.sh', '.agents/manifest.json', '.agents/config.json', '.claude', '.claude/settings.json'];

// Does a glob such as .git/hoo*/pre-commit reach a protected file?
function globHitsProtected(t, ctx) {
  const e = expandPath(t, ctx);
  let v = e.value.replace(/^(\.\/)+/, '');
  if (path.isAbsolute(v) || ctx.cwd !== ctx.root) v = path.relative(ctx.root, path.resolve(ctx.cwd, v)).split(path.sep).join('/');
  const parts = v.split('/');
  return GLOB_SAMPLES.some((sample) => {
    const want = sample.split('/');
    return want.length === parts.length && parts.every((seg, i) => {
      if (/^[*?[]/.test(seg) && want[i].startsWith('.')) return false;
      const re = seg.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
      try { return new RegExp(`^${re}$`, 'i').test(want[i]); } catch (err) { return false; }
    });
  });
}

// True only in the Dev-OS source repository. Read from the last commit, which an agent cannot
// make on its own, so creating these files in a project does not switch the guard off.
function isSourceRepo(ctx) {
  if (ctx.sourceRepo === undefined) {
    let name = '';
    try { name = JSON.parse(gitOut(['show', 'HEAD:package.json'], ctx.root)).name; } catch (e) { /* not ours */ }
    ctx.sourceRepo = name === '@olives/devos' && gitOut(['cat-file', '-t', 'HEAD:bin/devos.js'], ctx.root) === 'blob';
  }
  return ctx.sourceRepo;
}

function guardedPaths(writes, mutates, ctx) {
  const hits = [];
  const root = realish(ctx.root);
  const home = ctx.home ? realish(ctx.home) : '';
  const check = (t, moved) => {
    if (typeof t !== 'string' || !t) return;
    const e = expandPath(t, ctx);
    let hit = false;
    if (!e.resolved) hit = /(^|\/)(\.agents\/(hooks|scripts|manifest)|\.claude\/settings)/i.test(t);
    else if (/[*?[]/.test(e.value) && globHitsProtected(t, ctx)) hit = true;
    else {
      const abs = realish(path.resolve(ctx.cwd, e.value));
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
        hit = GUARDED_RE.test(rel) || (moved && GUARDED_DIR_RE.test(rel));
        if (hit && SOURCE_OWN_RE.test(rel) && isSourceRepo(ctx)) hit = false;
      } else if (home) {
        hit = /^\.claude\/settings[^/]*\.json$/i.test(path.relative(home, abs).split(path.sep).join('/'));
      }
    }
    if (hit && !hits.includes(t)) hits.push(t);
  };
  writes.forEach((t) => check(t, false));
  mutates.forEach((t) => check(t, true));
  return hits;
}
function sessionId(input) {
  return typeof input.session_id === 'string' ? input.session_id.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 128) : '';
}

// Size of an Edit for the TRIVIAL fast path. Anything that is not a plain string edit
// of an existing file reports EDIT_EXISTS=0 so the fast path never applies.
const EDIT_MAX_READ_BYTES = 1024 * 1024;
function countLines(s) { return s === '' ? 0 : s.split('\n').length; }
function editStats(ti, abs) {
  const oldS = ti.old_string;
  const newS = ti.new_string;
  let exists = false;
  try { exists = fs.statSync(abs).isFile(); } catch (e) { exists = false; }
  if (typeof oldS !== 'string' || typeof newS !== 'string' || oldS === '') exists = false;
  if (!exists) return ['EDIT_EXISTS=0', 'EDIT_LINES=0', 'EDIT_BYTES=0'];
  let times = 1;
  if (ti.replace_all === true) {
    try {
      if (fs.statSync(abs).size > EDIT_MAX_READ_BYTES) return ['EDIT_EXISTS=1', 'EDIT_LINES=999999', 'EDIT_BYTES=999999'];
      times = Math.max(1, fs.readFileSync(abs, 'utf8').split(oldS).length - 1);
    } catch (e) { return ['EDIT_EXISTS=1', 'EDIT_LINES=999999', 'EDIT_BYTES=999999']; }
  }
  const n = Math.max(countLines(oldS), countLines(newS)) * times;
  return ['EDIT_EXISTS=1', `EDIT_LINES=${n}`, `EDIT_BYTES=${(oldS.length + newS.length) * times}`];
}

// ---------------------------------------------------------------------------

function commitShForm(forms) {
  if (forms.includes('noncanonical')) return 'noncanonical';
  return forms.includes('canonical') ? 'canonical' : 'none';
}

// Cross-harness payload shapes (wave 5.2 W6). Every harness sends its own spelling for
// "which tool, with what arguments", so the shapes are folded into the Claude Code spelling
// once, here, and the gates below stay harness-agnostic.
// Verified 2026-11-08 against each harness's own docs:
//   Claude Code / Codex / Cursor preToolUse: {tool_name, tool_input: {command|file_path}, cwd}
//     - identical spelling, so nothing to do.
//   Cursor beforeShellExecution: {command, cwd, sandbox} - no tool_name, no tool_input.
//   Antigravity CLI PreToolUse: {toolCall: {name, args}, stepIdx, workspacePaths: [...]}
//     - camelCase throughout, and the project root arrives as workspacePaths, not cwd.
// A field already present in the Claude Code spelling always wins, so this can only add.
function normalizeHarnessPayload(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;

  // Antigravity: toolCall.name / toolCall.args
  if (typeof input.tool_name !== 'string' && input.toolCall && typeof input.toolCall === 'object') {
    if (typeof input.toolCall.name === 'string') input.tool_name = input.toolCall.name;
    if (!input.tool_input && input.toolCall.args && typeof input.toolCall.args === 'object') {
      input.tool_input = input.toolCall.args;
    }
  }

  // Antigravity's current file tools (antigravity.google/docs/hooks, read 2026-12-24):
  // write_file {Path, Content, Overwrite, Append}, edit_file {Path, Target, Replacement}.
  // Here Target is the text being replaced, never a path.
  if (input.toolCall && input.tool_input && typeof input.tool_input === 'object') {
    const a = input.tool_input;
    if (input.tool_name === 'edit_file') {
      input.tool_name = 'Edit';
      if (typeof a.Target === 'string') a.old_string = a.Target;
      if (typeof a.Replacement === 'string') a.new_string = a.Replacement;
    } else if (input.tool_name === 'write_file') {
      input.tool_name = 'Write';
      if (typeof a.Content === 'string') a.content = a.Content;
    }
  }
  if (typeof input.session_id !== 'string' && typeof input.conversationId === 'string') input.session_id = input.conversationId;
  if (typeof input.hook_event_name !== 'string' && typeof input.hookEventName === 'string') input.hook_event_name = input.hookEventName;

  // OpenCode 2 (opencode.ai/docs/tools): edit {path, oldString, newString, replaceAll}.
  const oc = input.tool_input;
  if (oc && typeof oc === 'object') {
    if (typeof oc.oldString === 'string' && typeof oc.old_string !== 'string') oc.old_string = oc.oldString;
    if (typeof oc.newString === 'string' && typeof oc.new_string !== 'string') oc.new_string = oc.newString;
    if (oc.replaceAll === true) oc.replace_all = true;
    if (input.tool_name === 'edit' && typeof oc.old_string === 'string') input.tool_name = 'Edit';
  }

  // Cursor's shell hook: the command sits at the top level with no tool named.
  if (typeof input.tool_name !== 'string' && typeof input.command === 'string') {
    input.tool_name = 'Bash';
    if (!input.tool_input) input.tool_input = { command: input.command };
  }

  const ti = input.tool_input && typeof input.tool_input === 'object' && !Array.isArray(input.tool_input)
    ? input.tool_input : null;

  // Antigravity spells its tool arguments in PascalCase, which is why folding only the field
  // NAMES was not enough: every gate reads tool_input.command or tool_input.file_path, so an
  // unmapped arg left COMMAND empty and the destructive, commit and marker gates never ran.
  // Verified 2026-11-09 (antigravity.google/docs/hooks?tab=cli): run_command -> CommandLine,
  // write_to_file -> TargetFile + CodeContent, replace_file_content -> TargetFile +
  // ReplacementContent, multi_replace_file_content -> TargetFile + ReplacementChunks.
  if (ti && typeof ti.command !== 'string') {
    ['CommandLine', 'commandLine'].some((k) => {
      if (typeof ti[k] === 'string' && ti[k]) { ti.command = ti[k]; return true; }
      return false;
    });
  }

  // Alternative spellings for the written path. file_path is what the gates read.
  if (ti && typeof ti.file_path !== 'string') {
    ['filePath', 'Path', 'TargetFile', 'targetFile', 'notebook_path', 'notebookPath',
      'absolute_path', 'absolutePath', 'path'].some((k) => {
      if (typeof ti[k] === 'string' && ti[k]) { ti.file_path = ti[k]; return true; }
      return false;
    });
  }

  // Antigravity sends workspacePaths instead of cwd; the first entry is the workspace root.
  if (typeof input.cwd !== 'string' && Array.isArray(input.workspacePaths) &&
      typeof input.workspacePaths[0] === 'string') {
    input.cwd = input.workspacePaths[0];
  }

  return input;
}

// Tools that write a file, across every harness Dev-OS supports (lowercased for comparison).
// Claude Code: Edit, Write, MultiEdit, NotebookEdit. Codex: apply_patch (also matched as
// Edit/Write). Antigravity: write_to_file, replace_file_content, multi_replace_file_content.
// OpenCode: lowercase write/edit/patch.
const WRITE_TOOLS = new Set(['edit', 'write', 'multiedit', 'notebookedit', 'apply_patch',
  'applypatch', 'patch', 'write_to_file', 'writetofile', 'replace_file_content',
  'replacefilecontent', 'multi_replace_file_content', 'multireplacefilecontent', 'write_file', 'edit_file',
  'create_file', 'createfile', 'str_replace', 'strreplace', 'str_replace_editor']);
// Tools that only read. These never produce a write target, whatever path they carry.
const READ_ONLY_TOOLS = new Set(['read', 'grep', 'glob', 'ls', 'list', 'search', 'find',
  'notebookread', 'readfile', 'read_file', 'view', 'view_file', 'codebase_search',
  'grep_search', 'file_search', 'list_dir', 'webfetch', 'websearch']);
// An argument that carries file content: an unrecognised tool that has one is writing.
const CONTENT_ARGS = ['content', 'new_string', 'newString', 'CodeContent', 'codeContent',
  'ReplacementContent', 'replacementContent', 'ReplacementChunks', 'replacementChunks',
  'patch', 'diff', 'new_str', 'newStr'];

// Does this tool call write the path it names? A known writer does; a known reader never
// does; anything else does only when it carries file content, which keeps an unrecognised
// writing tool gated without refusing every unrecognised read.
function writesItsFilePath(toolName, ti) {
  const t = String(toolName || '').toLowerCase();
  if (!t) return true;
  if (ti && ti.command === 'view' && /str_?replace/.test(t)) return false;
  if (WRITE_TOOLS.has(t)) return true;
  if (READ_ONLY_TOOLS.has(t)) return false;
  return Boolean(ti && CONTENT_ARGS.some((k) => typeof ti[k] === 'string' || Array.isArray(ti[k])));
}

const SHELL_TOOL_RE = /^(bash|shell|powershell|pwsh|exec|exec_command|shell_command|local_shell|run_command|run_shell_command|terminal)$/i;
const PATCH_TOOL_RE = /^(apply_?patch|patch)$/i;

// The command line of a shell tool, whatever its type. null: a type Dev-OS cannot read.
function commandText(toolName, ti) {
  let c = ti.command;
  if (c === undefined && SHELL_TOOL_RE.test(toolName)) c = ti.cmd;
  if (typeof c === 'string') return c;
  if (c === undefined || c === null) return '';
  if (Array.isArray(c) && c.every((x) => typeof x === 'string' || typeof x === 'number')) {
    const a = c.map(String);
    if (a.length === 3 && SHELLS.has(basename(a[0])) && /^-[a-z]*c$/i.test(a[1])) return a[2];
    return a.map(shq).join(' ');
  }
  return SHELL_TOOL_RE.test(toolName) ? null : '';
}

// Files that move and delete tools (MCP file servers among them) change.
function fileOperation(toolName, ti, out) {
  if (!/(move|rename|delete|remove|trash|copy)/i.test(toolName) || SHELL_TOOL_RE.test(toolName)) return;
  const copy = /copy/i.test(toolName);
  ['source', 'source_path', 'sourcePath', 'old_path', 'oldPath', 'from', 'path', 'paths', 'file_path',
    'destination', 'destination_path', 'destinationPath', 'new_path', 'newPath', 'to', 'target'].forEach((k) => {
    [].concat(ti[k] === undefined ? [] : ti[k]).forEach((v) => {
      if (typeof v !== 'string' || !v) return;
      const dest = /^(destination|new|to$|target)/.test(k);
      if (dest) out.targets.push(v);
      if (!copy) out.mutates.push(v);
    });
  });
}

function buildLines(input, parseMode) {
  input = normalizeHarnessPayload(input);
  const ti = (input && typeof input.tool_input === 'object' && input.tool_input) || {};
  const toolName = typeof input.tool_name === 'string' ? input.tool_name : '';
  const isPatch = PATCH_TOOL_RE.test(toolName);
  let command = isPatch ? '' : commandText(toolName, ti);
  const unreadable = command === null;
  command = command || '';
  if (/^(powershell|pwsh)$/i.test(toolName)) command = psNormalize(command);
  let filePath = '';
  if (typeof ti.file_path === 'string') filePath = ti.file_path;
  else if (typeof ti.notebook_path === 'string') filePath = ti.notebook_path;
  const cwd = typeof input.cwd === 'string' && fs.existsSync(input.cwd) ? input.cwd : process.cwd();
  const root = findRoot(cwd);

  const ctx = {
    cwd, root, home: process.env.HOME || '',
    unsure: false, stdinShell: false, arith: [], braces: [],
    cwd0: cwd, cwdUnknown: false, command, vars: new Map(), gitAliases: new Map(), shellAliases: new Map(), gitFunctions: new Set(),
    info: { assigned: new Set(), unset: new Set(), clearEnv: false, indirect: false }
  };
  const out = { gitCommit: false, destructive: '', targets: [], mutates: [], approval: false, markerTamper: false, protectedHit: '', commitSh: [], exfil: '', exfilKind: '', gitPush: false, ctx };

  if (unreadable) out.destructive = 'a command in a format Dev-OS cannot read';
  if (isPatch) {
    const texts = [ti.command, ti.input, ti.patch, ti.patchText, ti.patch_text, ti.diff]
      .map((v) => (Array.isArray(v) ? v.join('\n') : v)).filter((v) => typeof v === 'string' && v);
    const read = texts.reduce((n, v) => n + parsePatch(v, out, ctx), 0);
    if (!read && (texts.length || !filePath)) out.destructive = out.destructive || 'a patch with no file header Dev-OS can read';
  }
  fileOperation(toolName, ti, out);
  if (command) {
    analyze(command, out, 0, ctx);
    ctx.cwd = cwd;
    if (/GIT_CONFIG[A-Z0-9_]*=[^;&|\n]*core\.hookspath/i.test(normalizeRaw(command))) out.protectedHit = out.protectedHit || 'core.hooksPath through GIT_CONFIG';

    // Arithmetic and ${NAME:=value} assignments.
    const nameAssign = (text, name) => new RegExp(`(^|[^A-Za-z0-9_])${name}\\s*([-+*/%&|^]|<<|>>)?=(?!=)|(\\+\\+|--)\\s*${name}\\b|\\b${name}\\s*(\\+\\+|--)`).test(text);
    ctx.arith.forEach((a) => {
      APPROVAL_VARS.concat(AGENT_MARKERS).forEach((v) => { if (nameAssign(a, v)) ctx.info.assigned.add(v); });
    });
    ctx.braces.forEach((b) => {
      const m = /^([A-Za-z_][A-Za-z0-9_]*):?=/.exec(b);
      if (m) ctx.info.assigned.add(m[1]);
    });

    const norm = normalizeRaw(command);
    if (APPROVAL_VARS.some((v) => ctx.info.assigned.has(v))) out.approval = true;
    if (ctx.info.indirect && /DEVOS_(HEADLESS|COMMIT|AGENT_COMMIT)/.test(norm)) out.approval = true;
    const tamper = ctx.info.clearEnv || AGENT_MARKERS.some((v) => ctx.info.assigned.has(v) || ctx.info.unset.has(v));
    if (tamper && (COMMIT_TOOL_RE.test(norm) || DEVOS_SENSITIVE_RE.test(norm))) out.markerTamper = true;

    if (ctx.unsure || ctx.stdinShell) fallbackScan(command, out);
  }
  // FILE_PATH is still reported for every tool (the TRIVIAL fast path and the edit-size
  // checks read it); it only becomes a write TARGET when the tool actually writes it.
  if (filePath && writesItsFilePath(toolName, ti)) out.targets.unshift(filePath);
  const prot = protectedPaths(out.targets.concat(out.mutates), ctx);
  if (out.protectedHit) prot.unshift(out.protectedHit);
  const guarded = guardedPaths(out.targets, out.mutates, ctx);

  const lines = [
    `PARSE=${parseMode}`,
    `EVENT=${flat(input.hook_event_name)}`,
    `TOOL_NAME=${flat(toolName)}`,
    `COMMAND=${flat(command)}`,
    `FILE_PATH=${flat(filePath)}`,
    `STOP_HOOK_ACTIVE=${input.stop_hook_active === true ? 'true' : 'false'}`,
    `SOURCE=${flat(input.source)}`,
    `ROOT=${flat(root)}`,
    `GIT_COMMIT=${out.gitCommit ? 1 : 0}`,
    `APPROVAL_ENV=${out.approval ? 1 : 0}`,
    `MARKER_TAMPER=${out.markerTamper ? 1 : 0}`,
    `COMMIT_SH=${commitShForm(out.commitSh)}`,
    `COMMIT_AGENT=${out.commitAgent ? 1 : 0}`,
    `COMMIT_MSG_SHA=${out.commitMsgSha || ''}`,
    `GIT_PUSH=${out.gitPush ? 1 : 0}`,
    `EXFIL=${flat(out.exfil)}`,
    `EXFIL_KIND=${out.exfilKind}`,
    `AUTO_RESUME=${out.autoResume ? 1 : 0}`,
    `DESTRUCTIVE=${flat(out.destructive)}`,
    `UNSURE=${ctx.unsure || ctx.stdinShell ? 1 : 0}`,
    `SESSION_ID=${sessionId(input)}`
  ];
  prot.forEach((p) => lines.push(`PROTECTED=${flat(p)}`));
  guarded.forEach((p) => lines.push(`GUARDED=${flat(p)}`));
  if (out.devosAdmin) lines.push(`DEVOS_ADMIN=${flat(out.devosAdmin)}`);
  if (toolName === 'Edit' && filePath) lines.push(...editStats(ti, path.resolve(cwd, filePath)));
  const seen = new Set();
  out.targets.forEach((t) => {
    const r = relTarget(ctx, t);
    if (!r) return;
    const key = r.rel !== undefined ? `TARGET=${flat(r.rel)}` : `UTARGET=${flat(r.unresolved)}`;
    if (!seen.has(key)) { seen.add(key); lines.push(key); }
  });
  return lines;
}

// Stdin that was cut off by the read timeout, or that looks like JSON but does not parse.
// Nothing in it can be trusted structurally, so: the conservative fallback regex over the
// whole text, the tool name and file_path if they can be found, and when a file tool's
// file_path cannot be found, every path-like string as a write target.
const PATHLIKE_RE = /[A-Za-z0-9_.~@%+\/-]+\.(tsx|jsx|vue|svelte|html|css|ts|js|mjs|cjs|py|rb|go|rs|java|php|sql)(?![A-Za-z0-9_])/g;
const MAX_PATHLIKE = 200;
function jsonStringField(text, name) {
  const m = new RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(text);
  if (!m) return null;
  try { return JSON.parse(`"${m[1]}"`); } catch (e) { return m[1]; }
}
function partialLines(text) {
  const cwdField = jsonStringField(text, 'cwd');
  const cwd = cwdField && fs.existsSync(cwdField) ? cwdField : process.cwd();
  const root = findRoot(cwd);
  const ctx = { cwd, root, home: process.env.HOME || '' };
  const out = { gitCommit: false, destructive: '', targets: [], approval: false, markerTamper: false, commitSh: [], exfil: '', exfilKind: '', gitPush: false, ctx };
  fallbackScan(text, out);
  const toolName = jsonStringField(text, 'tool_name') || '';
  const filePath = jsonStringField(text, 'file_path') || jsonStringField(text, 'notebook_path');
  const prot = [];
  if (STATE_NAME_RE.test(text)) prot.push('names a Dev-OS gate state file');
  if (/\.git\/(worktrees\/[^/]+\/)?hooks\//.test(normalizeRaw(text))) prot.push('mentions .git/hooks/');
  if (toolName !== 'Bash') {
    if (filePath) out.targets.push(filePath);
    else {
      const seen = new Set();
      let m;
      PATHLIKE_RE.lastIndex = 0;
      while ((m = PATHLIKE_RE.exec(text)) && seen.size < MAX_PATHLIKE) {
        if (!seen.has(m[0])) { seen.add(m[0]); out.targets.push(m[0]); }
      }
    }
  }
  const lines = [
    'PARSE=partial',
    'EVENT=PreToolUse',
    `TOOL_NAME=${flat(toolName)}`,
    'COMMAND=',
    `FILE_PATH=${flat(filePath || '')}`,
    `ROOT=${flat(root)}`,
    `GIT_COMMIT=${out.gitCommit ? 1 : 0}`,
    `APPROVAL_ENV=${out.approval ? 1 : 0}`,
    `MARKER_TAMPER=${out.markerTamper ? 1 : 0}`,
    `COMMIT_SH=${commitShForm(out.commitSh)}`,
    `COMMIT_AGENT=${out.commitAgent ? 1 : 0}`,
    `COMMIT_MSG_SHA=${out.commitMsgSha || ''}`,
    `GIT_PUSH=${out.gitPush ? 1 : 0}`,
    `EXFIL=${flat(out.exfil)}`,
    `EXFIL_KIND=${out.exfilKind}`,
    `AUTO_RESUME=${out.autoResume ? 1 : 0}`,
    `DESTRUCTIVE=${flat(out.destructive)}`,
    'UNSURE=1',
    `SESSION_ID=${flat((jsonStringField(text, 'session_id') || '').replace(/[^A-Za-z0-9._-]/g, ''))}`
  ];
  protectedPaths(out.targets, ctx).forEach((p) => prot.push(p));
  prot.forEach((p) => lines.push(`PROTECTED=${flat(p)}`));
  const seen = new Set();
  out.targets.forEach((t) => {
    const r = relTarget(ctx, t);
    // Partial input is untrusted: keep targets outside ROOT too, by their raw text.
    const key = r && r.rel !== undefined ? `TARGET=${flat(r.rel)}` : `UTARGET=${flat(t)}`;
    if (!seen.has(key)) { seen.add(key); lines.push(key); }
  });
  return lines;
}

function emit(input, parseMode, rawText) {
  let lines;
  try {
    lines = parseMode === 'partial' ? partialLines(rawText || '') : buildLines(input || {}, parseMode);
  } catch (e) {
    lines = null;
    // A crash while analysing real input still gets the conservative treatment.
    if (rawText && parseMode !== 'partial') {
      try { lines = partialLines(rawText); } catch (x) { lines = null; }
    }
    if (!lines) lines = ['PARSE=error', `ERROR=${flat(e && e.message)}`];
  }
  process.stdout.write(lines.join('\n') + '\n');
}

function main() {
  const argv = process.argv.slice(2);
  const ci = argv.indexOf('--command');
  if (ci !== -1) {
    const cmd = argv.slice(ci + 1).join(' ');
    emit({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: cmd } }, cmd ? 'raw' : 'empty');
    return;
  }
  if (process.stdin.isTTY) { emit({}, 'empty'); return; }

  const chunks = [];
  let done = false;
  const finish = (timedOut) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    const text = Buffer.concat(chunks).toString('utf8');
    process.stdin.destroy();
    if (!text.trim()) {
      // Nothing arrived before the timeout: unknown, not empty. Callers fail closed on error.
      emit({}, timedOut === true ? 'error' : 'empty');
      return;
    }
    if (timedOut === true) { emit(null, 'partial', text); return; }
    let input = null;
    try { input = JSON.parse(text); } catch (e) { input = null; }
    if (input && typeof input === 'object' && !Array.isArray(input)) emit(input, 'json', text);
    else if (/^\s*\{\s*"/.test(text)) emit(null, 'partial', text);
    else emit({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: text.trim() } }, 'raw', text);
  };
  const timer = setTimeout(() => finish(true), STDIN_TIMEOUT_MS);
  process.stdin.on('data', (d) => chunks.push(d));
  process.stdin.on('end', () => finish(false));
  process.stdin.on('error', () => finish(true));
}

if (require.main === module) process.on('uncaughtException', (e) => {
  try { process.stdout.write(`PARSE=error\nERROR=${flat(e && e.message)}\n`); } catch (x) { /* nothing left to do */ }
  process.exit(0);
});

if (require.main === module) main();

module.exports = { normalizeHarnessPayload, normalizeRemote };
