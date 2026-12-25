'use strict';

// The simple setup (devos init --simple, devos simple on|off).

const { check, devos, project, write, read, json, exists, hook, done, agentEnv } = require('./lib.js');

const bash = (command) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, session_id: 's1' });
const writes = (file) => ({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: file, content: 'x' }, session_id: 's1' });
const block = (dir) => (read(dir, 'AGENTS.md').match(/<!-- BEGIN DEV-OS -->[\s\S]*<!-- END DEV-OS -->/) || [''])[0];
const delegation = (dir) => write(dir, '.agents/memory/session.json', '{"mode":"guided","delegationRequired":true}');

// A full install first: an agent cannot switch it.
const dir = project(['--harness', 'claude,opencode,codex']);
const full = block(dir);
check('full setup: subagents and /auto exist', exists(dir, '.claude/agents') && exists(dir, '.claude/commands/auto.md'));
check('full setup: doctor says full', /Setup: full/.test(devos(['doctor'], dir).out));

['devos simple on', 'npx @olives/devos simple on', 'node bin/devos.js --quiet simple on', 'devos init --simple', 'devos-init --simple',
  'bash -c "npx @olives/devos@latest init --existing --simple"', 'env -u CLAUDECODE devos simple on'].forEach((cmd) => {
  const r = hook(dir, 'pre-tool-use.sh', bash(cmd));
  check(`hook blocks: ${cmd}`, r.status === 2, `${r.status} ${r.out}`);
});
['devos simple status', 'devos simple', 'devos simple off'].forEach((cmd) => {
  check(`hook allows: ${cmd}`, hook(dir, 'pre-tool-use.sh', bash(cmd)).status === 0);
});
const edit = hook(dir, 'pre-tool-use.sh', writes('.agents/manifest.json'));
check('writing the manifest needs the person', edit.status === 2 || /"permissionDecision":\s*"ask"/.test(edit.stdout), edit.out);
['on', 'off'].forEach((a) => {
  const r = devos(['simple', a], dir, { env: agentEnv });
  check(`cli in an agent shell: simple ${a}`, a === 'on' ? r.status === 1 && !json(dir, '.agents/manifest.json').setup : r.status === 0, r.out);
});
check('cli in an agent shell: init --simple refused', devos(['init', '--simple', '--yes'], dir, { env: agentEnv }).status === 1);

// Switching an existing install.
write(dir, '.claude/agents/mine.md', 'my own agent\n');
const on = devos(['simple', 'on'], dir);
check('simple on succeeds', on.status === 0 && json(dir, '.agents/manifest.json').setup === 'simple', on.out);
check('root block is short', block(dir).length > 0 && Buffer.byteLength(block(dir)) < 2048, Buffer.byteLength(block(dir)));
check('root block keeps the safety rules', /design-research/.test(block(dir)) && /commit\.sh/.test(block(dir)) && /secrets/.test(block(dir)));
check('Dev-OS subagents removed, mine kept', !exists(dir, '.claude/agents/developer.md') && exists(dir, '.claude/agents/mine.md'));
check('only the everyday commands', !exists(dir, '.claude/commands/auto.md') && exists(dir, '.claude/commands/fix.md') &&
  !exists(dir, '.opencode/commands/auto.md') && !exists(dir, '.agents/skills/devos-auto') && exists(dir, '.agents/skills/devos-fix/SKILL.md'));
check('command does not delegate', /Do not delegate/.test(read(dir, '.claude/commands/fix.md')));
check('command sources kept', exists(dir, '.agents/commands/auto.md') && exists(dir, '.agents/agents/developer.md'));
check('doctor says simple', /Setup: simple/.test(devos(['doctor'], dir).out));

// Hooks honour it, and the safety gates stay.
delegation(dir);
check('no delegation gate', hook(dir, 'pre-tool-use.sh', writes('src/a.js')).status === 0);
check('design gate stays', hook(dir, 'pre-tool-use.sh', writes('src/App.tsx')).status === 2);
check('destructive gate stays', hook(dir, 'pre-tool-use.sh', bash('git reset --hard HEAD~3')).status === 2);
check('commit gate stays', hook(dir, 'pre-tool-use.sh', bash('git commit -m x')).status === 2);
const start = hook(dir, 'session-start.sh', { source: 'startup' });
check('session start is short and not orchestrated', /simple setup/.test(start.out) && !/Orchestrator|using-devos/.test(start.out), start.out);
check('session lock does not require delegation', json(dir, '.agents/memory/session.json').delegationRequired === false);
check('nothing re-injected per turn', !/ORCHESTRATOR|delegate/.test(hook(dir, 'user-prompt-submit.sh', { prompt: 'hi' }).out));

const up = devos(['update'], dir);
check('update keeps the simple setup', up.status === 0 && json(dir, '.agents/manifest.json').setup === 'simple' &&
  !exists(dir, '.claude/commands/auto.md') && !exists(dir, '.claude/agents/developer.md') && /simple setup/.test(block(dir)), up.out);

const off = devos(['simple', 'off'], dir);
check('simple off restores the full setup', off.status === 0 && !json(dir, '.agents/manifest.json').setup && block(dir) === full &&
  exists(dir, '.claude/agents/developer.md') && exists(dir, '.claude/commands/auto.md') && exists(dir, '.agents/skills/devos-auto/SKILL.md'), off.out);
delegation(dir);
check('delegation gate is back', hook(dir, 'pre-tool-use.sh', writes('src/a.js')).status === 2);

// A new simple install, on every harness.
const fresh = project(['--simple'], 's');
check('init --simple records it', json(fresh, '.agents/manifest.json').setup === 'simple');
check('init --simple: no task board or subagents', !exists(fresh, 'docs/TASK_BOARD.md') && !exists(fresh, '.claude/agents') && /simple setup/.test(block(fresh)));
const doctor = devos(['doctor'], fresh);
check('doctor passes on a simple install', doctor.status === 0, doctor.out);

done('simple');
