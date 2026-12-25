'use strict';

/**
 * The run-level limit of `devos auto --budget tokens=N,hours=H`.
 *
 * State: .agents/memory/sdlc-state.json. While runStatus is "running" and a budget is set, run.js
 * calls tick() after every tool call. When a limit is reached, tick() writes the checkpoint to
 * docs/CURRENT_STATE.md and sets runStatus to "paused"; from then on pre-tool-use.sh refuses
 * every call of the session that was doing the run, until a person resumes it.
 *
 * Tokens are fresh input, cache writes and output, the same sum bin/lib/harness-exec.js uses.
 * They come from Claude Code's transcript (and its subagents' transcripts). No other harness gives
 * its hooks a usage count, so there only the time limit works inside a session.
 * `devos auto --exec` counts tokens itself, for every CLI that reports them.
 */

const fs = require('fs');
const path = require('path');

const START = '<!-- devos-auto-checkpoint:start -->';
const END = '<!-- devos-auto-checkpoint:end -->';
const stateFile = (root) => path.join(root, '.agents', 'memory', 'sdlc-state.json');
const usageFile = (root) => path.join(root, '.agents', 'memory', 'auto-usage.json');

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; } };
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(`${file}.tmp`, file);
}

/** "tokens=200k,hours=1.5" -> { tokens: 200000, hours: 1.5 }. Throws on anything else. */
function parseBudget(text) {
  const out = {};
  String(text).split(',').map((s) => s.trim()).filter(Boolean).forEach((part) => {
    const m = /^(tokens|hours)\s*=\s*(\d+(?:\.\d+)?)\s*([km]?)$/i.exec(part);
    const n = m ? Number(m[2]) * ({ k: 1e3, m: 1e6 }[m[3].toLowerCase()] || 1) : 0;
    if (!m || !(n > 0) || (m[3] && /hours/i.test(m[1]))) throw new Error(`Cannot read the budget '${part}'. Use tokens=N,hours=H, for example tokens=500k,hours=2.`);
    out[m[1].toLowerCase()] = n;
  });
  if (!Object.keys(out).length) throw new Error('The budget is empty. Use tokens=N,hours=H, for example tokens=500k,hours=2.');
  return out;
}

const describeBudget = (b) => [b && b.tokens ? `${b.tokens.toLocaleString('en-US')} tokens` : '', b && b.hours ? `${b.hours} hour(s)` : ''].filter(Boolean).join(', ') || 'none';

/** Which limit is used up, in words, or null. */
function limitReached(state, now = Date.now()) {
  const b = state.budget || {};
  const u = state.usage || {};
  if (b.tokens && (u.tokens || 0) >= b.tokens) return `token budget reached (${(u.tokens || 0).toLocaleString('en-US')} of ${b.tokens.toLocaleString('en-US')})`;
  if (b.hours && u.windowStartedAt && now - Date.parse(u.windowStartedAt) >= b.hours * 3600e3) return `time budget reached (${b.hours} hour(s))`;
  return null;
}

/** The resume point, in docs/CURRENT_STATE.md. Everything outside the two markers is left alone. */
function writeCheckpoint(root, state) {
  const stages = Object.entries(state.stages || {});
  const done = stages.filter(([, s]) => s.status === 'passed').map(([id]) => id);
  const finished = state.currentStage === 'done';
  const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').replace(/<!--|-->/g, '').slice(0, 300);
  const lines = [
    START,
    '## Autonomous Run Checkpoint',
    `- **Idea:** ${oneLine(state.idea)}`,
    `- **Status:** ${finished ? 'done' : state.runStatus || 'running'}${state.pauseReason ? `: ${oneLine(state.pauseReason)}` : ''}`,
    `- **Current phase:** ${state.currentStage}`,
    `- **Done:** ${done.length ? done.join(', ') : 'none yet'}`,
    `- **Budget:** ${describeBudget(state.budget)}; used ${((state.usage || {}).total || 0).toLocaleString('en-US')} tokens in the whole run`,
    `- **Next step:** ${finished ? 'review the staged changes' : state.runStatus === 'paused' ? `a person runs \`devos auto --resume\`, which continues with ${state.currentStage}` : `finish ${state.currentStage}, then \`devos auto --complete ${state.currentStage}\``}`,
    `- **Written:** ${new Date().toISOString()}`,
    END
  ].join('\n');
  const file = path.join(root, 'docs', 'CURRENT_STATE.md');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { text = '# Project State\n'; }
  const from = text.indexOf(START);
  const to = text.indexOf(END);
  text = from !== -1 && to > from ? text.slice(0, from) + lines + text.slice(to + END.length) : `${text.trimEnd()}\n\n${lines}\n`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function pause(root, state, reason, session) {
  state.runStatus = 'paused';
  state.pauseReason = reason;
  state.pausedSession = session || null;
  state.updatedAt = new Date().toISOString();
  writeJson(stateFile(root), state);
  writeCheckpoint(root, state);
  return state;
}

function transcripts(main) {
  const out = [main];
  const dir = path.join(main.replace(/\.jsonl$/, ''), 'subagents');
  try { fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).forEach((f) => out.push(path.join(dir, f))); } catch (e) { /* no subagents */ }
  return out;
}

/** Tokens written to one transcript since the last look. `seen` is updated in place. */
function newTokens(file, seen) {
  let size;
  try { size = fs.statSync(file).size; } catch (e) { return 0; }
  if (size <= seen.offset) return 0;
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(size - seen.offset);
  try { fs.readSync(fd, buf, 0, buf.length, seen.offset); } finally { fs.closeSync(fd); }
  const end = buf.lastIndexOf(10) + 1; // a half-written last line waits for the next call
  seen.offset += end;
  let sum = 0;
  buf.toString('utf8', 0, end).split('\n').forEach((line) => {
    if (!line.includes('"usage"')) return;
    let m;
    try { m = JSON.parse(line).message; } catch (e) { return; }
    if (!m || !m.usage || !m.id) return;
    const n = (m.usage.input_tokens || 0) + (m.usage.cache_creation_input_tokens || 0) + (m.usage.output_tokens || 0);
    // One message is written once per content block, with the same id and a growing count.
    sum += m.id === seen.id ? Math.max(0, n - seen.count) : n;
    seen.count = m.id === seen.id ? Math.max(n, seen.count) : n;
    seen.id = m.id;
  });
  return sum;
}

function tick(root, raw) {
  const state = readJson(stateFile(root));
  if (!state || state.runStatus !== 'running' || !state.budget || state.exec) return null;
  let input;
  try { input = JSON.parse(raw); } catch (e) { return null; }
  const session = input.session_id || input.conversationId || input.conversation_id || 'unknown';
  let seen = readJson(usageFile(root));
  const main = typeof input.transcript_path === 'string' ? input.transcript_path : null;
  if (!seen || seen.window !== state.usage.windowStartedAt) {
    // First call since the run started or was resumed. This session owns the run now, and only
    // what it does from here on counts.
    seen = { window: state.usage.windowStartedAt, session, files: {} };
    if (main) transcripts(main).forEach((f) => { try { seen.files[f] = { offset: fs.statSync(f).size, id: null, count: 0 }; } catch (e) { /* not written yet */ } });
  }
  if (seen.session !== session) return null; // another session in the same project
  let fresh = 0;
  if (main) transcripts(main).forEach((f) => { fresh += newTokens(f, seen.files[f] = seen.files[f] || { offset: 0, id: null, count: 0 }); });
  writeJson(usageFile(root), seen);
  state.usage.tokens = (state.usage.tokens || 0) + fresh;
  state.usage.total = (state.usage.total || 0) + fresh;
  const reason = limitReached(state);
  if (reason) { pause(root, state, reason, session); return reason; }
  if (fresh) writeJson(stateFile(root), state);
  return null;
}

module.exports = { parseBudget, describeBudget, limitReached, writeCheckpoint, pause, tick, stateFile, usageFile };
