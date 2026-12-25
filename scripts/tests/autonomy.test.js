'use strict';
// devos auto --budget / --exec / --resume, the session budget, and the cost cascade.
// The agent CLI is a stub, so these runs cost nothing.
const fs = require('fs');
const path = require('path');
const t = require('./lib.js');
const { check, devos, write } = t;

// A fake `claude`: writes the file its prompt asks for, reports usage, and logs every call.
const bin = t.fakeBin();
bin.stub('claude', `
const fs = require('fs');
const a = process.argv.slice(2);
const model = a[a.indexOf('--model') + 1];
let prompt = '';
process.stdin.on('data', (d) => { prompt += d; }).on('end', () => {
  const plan = JSON.parse(process.env.STUB || '{}');
  const judge = prompt.includes('<worker_report>');
  fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ model: a.includes('--model') ? model : null, judge, args: a, prompt }) + '\\n');
  const n = plan.tokens || 1000;
  const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  const usage = { input_tokens: n - 100, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 50 };
  say({ type: 'assistant', message: { id: 'm1', usage } });
  const file = /(docs\\/[A-Z_]+\\.md|DESIGN\\.md)/.exec((/Output ([^ ]+\\.md)|Write (docs\\/TASK_BOARD\\.md)|(docs\\/TESTING_GUIDE\\.md)/.exec(prompt) || [''])[0]);
  if (!judge && file && !plan.deny) { fs.mkdirSync('docs', { recursive: true }); fs.writeFileSync(file[0], 'x\\n'); }
  setTimeout(() => say({ type: 'result', subtype: 'success', is_error: false, usage, total_cost_usd: model === 'haiku' ? 0.001 : 0.01,
    result: judge ? '{"score": ' + plan.score + ', "reason": "because", "missing": ["a test"]}' : 'did it',
    permission_denials: !judge && plan.deny ? [{ tool_name: 'Bash', tool_input: { command: 'npm install x' } }] : [] }), plan.slow || 0);
});`);
const newProject = (name) => {
  const dir = t.project([], name);
  fs.rmSync(path.join(dir, 'docs/TASK_BOARD.md'), { force: true });
  write(dir, 'docs/plans/2026-01-01-x.md', 'plan\n');
  const log = path.join(bin.dir, `${name}.log`);
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const go = (args, stub = {}, env = {}) => devos(args, dir, { env: { ...bin.env, STUB: JSON.stringify(stub), STUB_LOG: log, ...env } });
  const state = () => t.json(dir, '.agents/memory/sdlc-state.json');
  return { dir, go, calls, state };
};

// --- headless run, token budget, resume ---
const a = newProject('exec');
const before = t.read(a.dir, 'docs/CURRENT_STATE.md');
let r = a.go(['auto', '--exec', '--budget', 'tokens=1500', 'a small shop']);
check('a tiny budget stops the run and exits cleanly', r.status === 0 && /token budget reached/.test(r.out), r.out);
check('the state says paused, with the work done so far', a.state().runStatus === 'paused' && a.state().stages.inception.status === 'passed' && a.state().currentStage !== 'inception', JSON.stringify(a.state()).slice(0, 300));
let cs = t.read(a.dir, 'docs/CURRENT_STATE.md');
check('the checkpoint is in docs/CURRENT_STATE.md and the rest of the file is kept', cs.startsWith(before.trimEnd()) && /Done:\*\* inception/.test(cs) && /Next step:\*\* a person runs `devos auto --resume`/.test(cs), cs.slice(-700));
check('no permission bypass is ever passed to the agent', a.calls().every((c) => !c.args.some((x) => /bypassPermissions|dangerously/.test(x))));
const at = a.state().currentStage;
r = a.go(['auto', '--resume', '--exec', '--budget', 'tokens=1m']);
check('resume continues from the checkpoint to the end', r.status === 0 && a.state().currentStage === 'done' && a.state().runStatus === 'done', r.out);
check('finished stages are not run again', a.calls().filter((c) => /PROJECT_REQUIREMENTS\.md:/.test(c.prompt) && /Architect/.test(c.prompt)).length === 1 && at !== 'done');
cs = t.read(a.dir, 'docs/CURRENT_STATE.md');
check('there is one checkpoint, not one per write', cs.split('devos-auto-checkpoint:start').length === 2 && /\*\*Status:\*\* done/.test(cs), cs.slice(-600));

// --- a permission outside the start grant ---
const b = newProject('deny');
r = b.go(['auto', '--exec', 'a shop'], { deny: true });
check('a permission outside the grant pauses the run', r.status === 2 && /not granted at the start \(Bash: npm install x\)/.test(r.out) && b.state().runStatus === 'paused' && b.state().currentStage === 'inception', r.out);
r = b.go(['auto', '--resume', '--exec', '--grant', 'Bash(npm install *), Bash(npm test *)', '--budget', 'tokens=900']);
const granted = b.calls().pop().args;
check('--grant on resume reaches the agent as separate rules', granted.includes('Bash(npm install *)') && granted.includes('Bash(npm test *)'), granted.join(' '));
check('an agent cannot start --exec', b.go(['auto', '--resume', '--exec'], {}, { AI_AGENT: 'x' }).status === 1);
check('a budget that cannot be read is refused', b.go(['auto', '--resume', '--budget', 'a lot']).status === 1);

// --- inside an agent session ---
const s = newProject('session');
s.go(['auto', '--budget', 'tokens=1000,hours=5', 'a shop']);
const transcript = path.join(bin.dir, 'session.jsonl');
const line = (id, n) => `${JSON.stringify({ type: 'assistant', message: { id, usage: { input_tokens: n, output_tokens: 0 } } })}\n`;
const post = (session) => t.hook(s.dir, 'post-tool-use.sh', { hook_event_name: 'PostToolUse', session_id: session, transcript_path: transcript, tool_name: 'Read', tool_input: { file_path: 'x.md' } });
const pre = (session, command = 'ls') => t.hook(s.dir, 'pre-tool-use.sh', { hook_event_name: 'PreToolUse', session_id: session, tool_name: 'Bash', tool_input: { command } });
fs.writeFileSync(transcript, line('old', 999999));
post('S1');
check('tokens from before the run do not count', s.state().runStatus === 'running' && s.state().usage.tokens === 0, JSON.stringify(s.state().usage));
fs.appendFileSync(transcript, line('m1', 300) + line('m1', 400));
post('S1');
check('a message written twice is counted once', s.state().usage.tokens === 400, JSON.stringify(s.state().usage));
check('under the budget the session works on', pre('S1').status === 0);
fs.appendFileSync(transcript, line('m2', 700));
post('S1');
check('over the budget the run is paused with a checkpoint', s.state().runStatus === 'paused' && /token budget reached \(1,100 of 1,000\)/.test(t.read(s.dir, 'docs/CURRENT_STATE.md')), JSON.stringify(s.state()).slice(0, 300));
r = pre('S1');
check('the session that ran it cannot carry on', r.status === 2 && /paused/.test(r.out), r.out);
check('another session in the project is not affected', pre('S2').status === 0);
r = pre('S1', 'devos auto --resume');
check('resuming from the session asks the person', r.status === 0 && /"permissionDecision"\s*:\s*"ask"/.test(r.stdout), r.out);
r = s.go(['auto', '--resume']);
check('after resume the session works again with a fresh allowance', s.state().runStatus === 'running' && s.state().usage.tokens === 0 && pre('S1').status === 0, r.out);
check('an agent cannot raise its own budget', s.go(['auto', '--resume', '--budget', 'tokens=9m'], {}, { AI_AGENT: 'x' }).status === 1 && s.state().budget.tokens === 1000);
r = s.go(['auto', '--complete', 'inception']);
check('a stage without its deliverable is not done', r.status === 1 && /PROJECT_REQUIREMENTS\.md does not exist/.test(r.out), r.out);
write(s.dir, 'docs/PROJECT_REQUIREMENTS.md', 'x\n');
s.go(['auto', '--complete', 'inception']);
r = s.go(['auto', '--resume']);
check('--complete moves on, and resume starts at the next stage', s.state().currentStage === 'design' && /Next stage to execute: Design Gate/.test(r.out), r.out.slice(-1500));

// --- cost cascade ---
const k = newProject('cascade');
check('the cascade is off until it is configured', k.go(['cascade', 'run', 'x']).status === 1);
k.go(['cascade', 'init']);
r = k.go(['cascade', 'run', 'write the docs', '--type', 'trivial'], { score: 4 });
check('a good score keeps the cheap result', r.status === 0 && k.calls().map((c) => c.model).join() === 'haiku,sonnet' && k.calls()[1].judge, r.out);
check('the judge can only read', k.calls()[1].args.includes('Read,Grep,Glob') && !k.calls()[1].args.includes('acceptEdits'), k.calls()[1].args.join(' '));
check('the saving is shown', /saved against sonnet alone|more than sonnet alone/.test(r.out), r.out);
r = k.go(['cascade', 'run', 'write the docs', '--type', 'standard'], { score: 2 });
check('a low score escalates exactly once', k.calls().slice(2).map((c) => c.model).join() === 'sonnet,sonnet,opus' && /Escalated once to opus/.test(r.out), k.calls().slice(2).map((c) => c.model).join());
check('the strong model is told what was missing', /- a test/.test(k.calls().pop().prompt));
const rows = t.read(k.dir, '.agents/telemetry/cascade.jsonl').trim().split('\n').map((l) => JSON.parse(l));
check('model, score, escalation and cost are logged', rows.length === 2 && rows[0].score === 4 && !rows[0].escalated && rows[1].escalated && rows[1].model === 'opus' && rows[1].savedUsd < 0, JSON.stringify(rows));
r = k.go(['status']);
check('devos status shows the cascade summary', /Cascade:\s+2 run\(s\), 1 escalated/.test(r.out), r.out);
r = k.go(['auto', '--exec', '--budget', 'tokens=2500', 'x'], { score: 5 });
check('devos auto --exec uses the cascade per stage', k.calls().slice(5).slice(0, 2).map((c) => c.model).join() === 'sonnet,sonnet', r.out);
check('devos auto --exec without the CLI says so', k.go(['auto', '--reset']).status === 0 && /not installed|not confirmed/.test(k.go(['auto', '--exec', '--harness', 'cursor', 'x']).out));
t.done('autonomy');
