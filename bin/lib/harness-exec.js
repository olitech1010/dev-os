'use strict';

// One way to run a prompt through whichever agent CLI is installed, without a person watching.
// devos auto --exec, the cost cascade, devos benchmark and devos secure --full all use this file.
//
// Every adapter returns the same record:
//   { ok, harness, text, usage: {input, output, cacheRead, total}, costUsd, denials, ms, error }
// A number the CLI does not report is null, never a guess. `total` is fresh input, cache writes
// and output. Cache reads are listed apart: a long session re-reads its whole history on every
// turn, so adding them in would drown the work that was actually done.
//
// Sources, checked 2026-12-24:
//   claude       a live `claude -p --output-format json` run on 2.1.358
//   codex        learn.chatgpt.com/docs (codex exec --json event stream)
//   gemini       `gemini --help` (approval modes) and its headless reference (response, stats)
//   antigravity  antigravity.google/docs (agy -p --output-format json)
//   opencode     `opencode run --help` and the events in its own source (text, step_finish)
//   cursor       could not be confirmed, so it reports itself as unsupported

const { spawn } = require('child_process');
const { findOnPath, unwrapShim } = require('./platform.js');

const READ_TOOLS = ['Read', 'Grep', 'Glob'];
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const usageOf = (input, output, cacheRead) => ({
  input: num(input), output: num(output), cacheRead: num(cacheRead),
  total: num(input) === null && num(output) === null ? null : (num(input) || 0) + (num(output) || 0)
});

const jsonLines = (text) => String(text).split('\n').map((l) => {
  try { return JSON.parse(l); } catch (e) { return null; }
}).filter((v) => v && typeof v === 'object');

const lastJson = (text) => {
  const s = String(text);
  try { return JSON.parse(s); } catch (e) { /* text before or after the document */ }
  const from = s.indexOf('{');
  const to = s.lastIndexOf('}');
  try { return from >= 0 && to > from ? JSON.parse(s.slice(from, to + 1)) : null; } catch (e) { return null; }
};

const claudeInput = (u) => (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0);

const ADAPTERS = {
  claude: {
    bin: 'claude',
    name: 'Claude Code',
    readOnly: true,
    streams: true,
    args({ model, readOnly, grant, maxUsd }) {
      const a = ['-p', '--output-format', 'stream-json', '--verbose'];
      if (model) a.push('--model', model);
      if (maxUsd) a.push('--max-budget-usd', String(maxUsd));
      if (readOnly) {
        // Only tools that cannot change anything exist, and the project's own settings and hooks
        // stay out: a reviewer must not be steered by the repository it reviews.
        a.push('--tools', READ_TOOLS.join(','), '--setting-sources', 'user', '--strict-mcp-config');
      } else {
        a.push('--permission-mode', 'acceptEdits');
        if (grant && grant.length) a.push('--allowedTools', ...grant);
      }
      return a;
    },
    stdin: (prompt) => prompt,
    // Tokens so far, from a partial stream. One message arrives as several events with one id.
    running(text) {
      const byId = new Map();
      jsonLines(text).forEach((e) => {
        const m = e.type === 'assistant' && e.message;
        if (m && m.usage && m.id) byId.set(m.id, claudeInput(m.usage) + (m.usage.output_tokens || 0));
      });
      return [...byId.values()].reduce((x, y) => x + y, 0);
    },
    parse(stdout) {
      const events = jsonLines(stdout);
      const r = events.filter((e) => e.type === 'result').pop();
      if (!r) return null;
      const u = r.usage || {};
      return {
        ok: r.is_error !== true && r.subtype === 'success',
        text: typeof r.result === 'string' ? r.result : '',
        usage: usageOf(claudeInput(u), u.output_tokens, u.cache_read_input_tokens),
        costUsd: num(r.total_cost_usd),
        denials: (Array.isArray(r.permission_denials) ? r.permission_denials : []).map((d) => {
          const input = (d && d.tool_input) || {};
          return `${(d && d.tool_name) || 'tool'}${input.command || input.file_path ? `: ${input.command || input.file_path}` : ''}`.slice(0, 200);
        }),
        error: r.is_error ? String(r.result || r.subtype || 'error').slice(0, 300) : null
      };
    }
  },
  codex: {
    bin: 'codex',
    name: 'Codex',
    readOnly: true,
    args: ({ model, readOnly, scratch }) => ['exec', '--json', ...(scratch ? ['--skip-git-repo-check'] : []), '--sandbox', readOnly ? 'read-only' : 'workspace-write', ...(model ? ['--model', model] : []), '-'],
    stdin: (prompt) => prompt,
    parse(stdout) {
      const events = jsonLines(stdout);
      const text = events.filter((e) => e.type === 'item.completed' && e.item && e.item.type === 'agent_message').map((e) => e.item.text).pop();
      const turns = events.filter((e) => e.type === 'turn.completed' && e.usage);
      const failed = events.find((e) => e.type === 'turn.failed' || e.type === 'error');
      if (text === undefined && !turns.length && !failed) return null;
      const sum = (k) => turns.reduce((n, e) => n + (e.usage[k] || 0), 0);
      return {
        ok: !failed,
        text: text || '',
        usage: turns.length ? usageOf(sum('input_tokens') - sum('cached_input_tokens'), sum('output_tokens'), sum('cached_input_tokens')) : usageOf(),
        costUsd: null,
        denials: [],
        error: failed ? String((failed.error && failed.error.message) || failed.message || 'turn failed').slice(0, 300) : null
      };
    }
  },
  gemini: {
    bin: 'gemini',
    name: 'Gemini CLI',
    readOnly: true,
    args: ({ prompt, model, readOnly, scratch }) => ['-p', prompt, '--output-format', 'json', ...(scratch ? ['--skip-trust'] : []), '--approval-mode', readOnly ? 'plan' : 'auto_edit', ...(model ? ['--model', model] : [])],
    parse(stdout) {
      const r = lastJson(stdout);
      if (!r) return null;
      const t = { prompt: 0, candidates: 0, cached: 0, seen: false };
      Object.values((r.stats && r.stats.models) || {}).forEach((m) => {
        if (!m || !m.tokens) return;
        t.seen = true;
        ['prompt', 'candidates', 'cached'].forEach((k) => { t[k] += m.tokens[k] || 0; });
      });
      return {
        ok: !r.error, text: r.response || '', costUsd: null, denials: [],
        usage: t.seen ? usageOf(t.prompt - t.cached, t.candidates, t.cached) : usageOf(),
        error: r.error ? String(r.error.message || r.error).slice(0, 300) : null
      };
    }
  },
  antigravity: {
    bin: 'agy',
    name: 'Antigravity CLI',
    readOnly: false,
    args: ({ prompt, model }) => ['-p', prompt, '--output-format', 'json', ...(model ? ['--model', model] : [])],
    parse(stdout) {
      const r = lastJson(stdout);
      if (!r) return null;
      const u = r.usage || {};
      const failed = r.status && !/^(success|completed|ok)$/i.test(r.status);
      return {
        ok: !failed, text: r.response || '', costUsd: null, denials: [],
        usage: usageOf(num(u.input_tokens) === null ? undefined : Math.max(0, u.input_tokens - (u.cache_read_tokens || 0)),
          num(u.output_tokens) === null ? undefined : u.output_tokens + (u.thinking_tokens || 0), u.cache_read_tokens),
        error: failed ? String(r.status) : null
      };
    }
  },
  opencode: {
    bin: 'opencode',
    name: 'OpenCode',
    readOnly: false,
    args: ({ prompt, model }) => ['run', '--format', 'json', ...(model ? ['--model', model] : []), prompt],
    parse(stdout) {
      const events = jsonLines(stdout);
      if (!events.length) return null;
      const steps = events.filter((e) => e.type === 'step_finish' && e.part && e.part.tokens).map((e) => e.part);
      const failed = events.find((e) => e.type === 'error');
      const sum = (get) => steps.reduce((n, p) => n + (get(p.tokens) || 0), 0);
      return {
        ok: !failed,
        text: events.filter((e) => e.type === 'text' && e.part).map((e) => e.part.text).join('\n').trim(),
        usage: steps.length ? usageOf(sum((k) => k.input) + sum((k) => k.cache && k.cache.write), sum((k) => k.output) + sum((k) => k.reasoning), sum((k) => k.cache && k.cache.read)) : usageOf(),
        costUsd: steps.length ? steps.reduce((n, p) => n + (p.cost || 0), 0) : null,
        denials: [],
        error: failed ? JSON.stringify(failed.error || failed).slice(0, 300) : null
      };
    }
  },
  cursor: { bin: 'cursor-agent', name: 'Cursor', unsupported: 'its headless output format is not confirmed yet' }
};

function harnessStatus(id, env = process.env) {
  const a = ADAPTERS[id];
  if (!a) return { id, available: false, reason: `unknown harness (known: ${Object.keys(ADAPTERS).join(', ')})` };
  if (a.unsupported) return { id, name: a.name, available: false, reason: a.unsupported };
  if (!findOnPath(a.bin, { env })) return { id, name: a.name, available: false, reason: `${a.bin} is not installed` };
  return { id, name: a.name, available: true };
}

/**
 * Run one prompt. Never rejects: a failure comes back as { ok: false, error }.
 * scratch: cwd is an empty folder this program just made, so the CLI need not ask to trust it.
 * tokenLimit stops the CLI while it is running, where its output shows usage as it goes (claude).
 */
function runHarness({ harness, prompt, model, cwd, readOnly = false, grant = [], timeoutMs = 600000, maxUsd, tokenLimit, scratch = false, env = process.env }) {
  const failed = (error, extra = {}) => ({ ok: false, harness, text: '', usage: usageOf(), costUsd: null, denials: [], ms: 0, error, ...extra });
  const status = harnessStatus(harness, env);
  if (!status.available) return Promise.resolve(failed(status.reason, { unavailable: true }));
  const a = ADAPTERS[harness];
  if (readOnly && !a.readOnly) return Promise.resolve(failed(`${a.name} has no documented read-only mode`, { unavailable: true }));
  const target = unwrapShim(findOnPath(a.bin, { env }));
  if (!target) return Promise.resolve(failed(`cannot start ${a.bin} safely on this machine`, { unavailable: true }));

  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let stopped = null;
    let settled = false;
    const childEnv = { ...env };
    // These CLIs refuse or change behaviour when they think they run inside another session.
    ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT'].forEach((k) => { delete childEnv[k]; });
    // The child is still an agent: the commit gate and every other gate must know it.
    childEnv.AI_AGENT = childEnv.AI_AGENT || 'devos';
    const child = spawn(target.file, [...target.prefix, ...a.args({ prompt, model, readOnly, grant, maxUsd, scratch })], { cwd, env: childEnv, windowsHide: true });
    const stop = (why) => { if (!stopped) { stopped = why; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 3000).unref(); } };
    const timer = setTimeout(() => stop('timeout'), timeoutMs);
    const finish = (record) => { if (!settled) { settled = true; clearTimeout(timer); resolve(record); } };

    child.on('error', (e) => finish(failed(e.message, { ms: Date.now() - started })));
    child.stdin.on('error', () => { /* the CLI may exit before reading */ });
    child.stdin.end(a.stdin ? a.stdin(prompt) : '');
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    child.stdout.on('data', (d) => {
      stdout += d;
      if (tokenLimit && a.streams && a.running(stdout) >= tokenLimit) stop('budget');
    });
    child.on('close', (code) => {
      const ms = Date.now() - started;
      const parsed = a.parse(stdout);
      if (stopped) {
        const spent = parsed ? parsed.usage : { ...usageOf(), total: a.running ? a.running(stdout) : null };
        finish(failed(stopped === 'budget' ? 'stopped at the token budget' : `timed out after ${Math.round(timeoutMs / 1000)}s`, { ms, usage: spent, stopped }));
      } else if (!parsed) {
        finish(failed((stderr.trim().split('\n').pop() || `${a.bin} exited ${code} without a result`).slice(0, 300), { ms }));
      } else {
        const ok = parsed.ok && (code === 0 || code === null);
        finish({ harness, ms, ...parsed, ok, error: ok ? null : (parsed.error || stderr.trim().split('\n').pop() || `exit ${code}`).slice(0, 300) });
      }
    });
  });
}

/** The first JSON object or array in a model's reply, fenced or not. null when there is none. */
function extractJson(text) {
  const s = String(text || '');
  const tries = [...s.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].map((m) => m[1]);
  [['{', '}'], ['[', ']']].forEach(([open, close]) => {
    const from = s.indexOf(open);
    const to = s.lastIndexOf(close);
    if (from >= 0 && to > from) tries.push(s.slice(from, to + 1));
  });
  for (const t of tries) {
    try { return JSON.parse(t); } catch (e) { /* next candidate */ }
  }
  return null;
}

/** Run jobs with at most `limit` at a time, keeping the order of the results. */
async function pool(items, limit, work) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await work(items[i], i); }
  }));
  return out;
}

module.exports = { ADAPTERS, harnessStatus, runHarness, extractJson, pool };
