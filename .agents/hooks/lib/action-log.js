'use strict';

/**
 * Local action log: one line per agent tool call in .agents/telemetry/actions.jsonl.
 *
 *   {"time":"...","tool":"Bash","command":"npm test","exit":0,"harness":"claude","session":"..."}
 *
 * It answers "what did the agent run yesterday?" and nothing else. It is never published: the
 * telemetry report and issue commands do not read it. Secrets are replaced before the line is
 * written, file contents are never logged, and the file rotates at 5 MB (one old file is kept).
 * Off switches: DEVOS_ACTION_LOG=off, or `devos telemetry disable`.
 *
 * run.js calls logPayload() in process after each tool, so logging starts no extra program.
 * pre-tool-use.sh calls this file with --blocked for a call that never ran.
 */

const fs = require('fs');
const path = require('path');

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_COMMAND = 300;

// Known key shapes first, then anything assigned to a name that sounds like a secret.
const SECRET_PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[REDACTED_PRIVATE_KEY]'],
  [/\b(gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})/g, '[REDACTED_GITHUB_TOKEN]'],
  [/\bsk-(ant-|proj-)?[A-Za-z0-9_-]{16,}/g, '[REDACTED_API_KEY]'],
  [/\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{10,}/g, '[REDACTED_STRIPE_KEY]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[REDACTED_GOOGLE_API_KEY]'],
  [/\b(AKIA|ABIA|ACCA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED_AWS_KEY]'],
  [/\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g, '[REDACTED_SLACK_TOKEN]'],
  [/\bnpm_[A-Za-z0-9]{30,}/g, '[REDACTED_NPM_TOKEN]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g, '[REDACTED_JWT_TOKEN]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9_.~+/=-]{8,}/gi, '$1 [REDACTED]'],
  [/([a-z][a-z0-9+.-]*:\/\/[^\s:/@'"]*:)[^\s@'"]+@/gi, '$1[REDACTED]@'],
  [/((?:^|[\s"'{,;&?-])[A-Za-z0-9_.-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential)[A-Za-z0-9_-]*["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s"',;&}]+)/gi, '$1[REDACTED]'],
  [/(--?(?:password|passwd|secret|token|api-key|auth)\s+)("[^"]*"|'[^']*'|[^\s]+)/gi, '$1[REDACTED]']
];

function redact(text) {
  let out = String(text || '');
  SECRET_PATTERNS.forEach(([re, to]) => { out = out.replace(re, to); });
  const home = process.env.HOME || process.env.USERPROFILE;
  if (home && home.length > 3) out = out.split(home).join('~');
  return out;
}

function summarise(text) {
  // Cut long input before the patterns run, so a huge heredoc costs nothing. The cut is far past
  // MAX_COMMAND: a secret sliced in half at the edge can never reach the log.
  const clean = redact(String(text || '').slice(0, 4000)).replace(/\s+/g, ' ').trim();
  return clean.length > MAX_COMMAND ? `${clean.slice(0, MAX_COMMAND)}...` : clean;
}

function enabled(root) {
  if (/^(off|0|false|no)$/i.test(process.env.DEVOS_ACTION_LOG || '')) return false;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, '.agents', 'manifest.json'), 'utf8'));
    return manifest.telemetry !== 'off';
  } catch (e) {
    return false; // not an initialised Dev-OS project
  }
}

function append(root, entry) {
  if (!enabled(root)) return false;
  const dir = path.join(root, '.agents', 'telemetry');
  const file = path.join(dir, 'actions.jsonl');
  try {
    fs.mkdirSync(dir, { recursive: true });
    try {
      if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, path.join(dir, 'actions.1.jsonl'));
    } catch (e) { /* no log yet */ }
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    return true;
  } catch (e) {
    return false; // a full or read-only disk must not disturb the session
  }
}

// The harnesses do not agree on where the exit code is, and some never send one. null = unknown.
function exitCode(input) {
  const event = String(input.hook_event_name || '');
  const res = input.tool_response !== undefined ? input.tool_response
    : (input.result !== undefined ? input.result : input.tool_output);
  const from = (o) => {
    if (!o || typeof o !== 'object') return null;
    for (const k of ['exit_code', 'exitCode', 'ExitCode', 'code', 'status']) {
      if (typeof o[k] === 'number') return o[k];
    }
    return null;
  };
  const direct = from(res) !== null ? from(res) : from(input);
  if (direct !== null) return direct;
  const text = `${typeof input.error === 'string' ? input.error : ''}\n${typeof res === 'string' ? res : ''}`;
  const m = /\bexit(?:ed with)? (?:code|status)[: ]+(\d{1,3})\b/i.exec(text);
  if (m) return Number(m[1]);
  if (/Failure$/i.test(event) || (typeof input.error === 'string' && input.error.trim())) return 1;
  return event ? 0 : null;
}

function describe(input) {
  const ti = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
  for (const k of ['command', 'file_path', 'notebook_path', 'url', 'query', 'pattern', 'path', 'description', 'skill']) {
    if (typeof ti[k] === 'string' && ti[k]) return ti[k];
  }
  return '';
}

function logPayload(raw, harness, root) {
  if (!enabled(root)) return false;
  let input;
  try { input = JSON.parse(raw); } catch (e) { return false; }
  if (!input || typeof input !== 'object') return false;
  const { normalizeHarnessPayload } = require('./hook-input.js');
  const originalName = input.tool_name || (input.toolCall && input.toolCall.name) || '';
  input = normalizeHarnessPayload(input);
  return append(root, {
    time: new Date().toISOString(),
    tool: String(originalName || input.tool_name || 'unknown').slice(0, 80),
    command: summarise(describe(input)),
    exit: exitCode(input),
    harness,
    session: String(input.session_id || '').slice(0, 64) || undefined
  });
}

if (require.main === module) {
  const [mode, rule, tool, subject] = process.argv.slice(2);
  if (mode === '--blocked') {
    append(process.cwd(), {
      time: new Date().toISOString(),
      tool: String(tool || 'unknown').slice(0, 80),
      command: summarise(subject),
      exit: null,
      blocked: String(rule || '').slice(0, 80),
      harness: process.env.DEVOS_HOOK_FORMAT || 'claude'
    });
  }
}

module.exports = { logPayload, redact, summarise, exitCode, append, enabled };
