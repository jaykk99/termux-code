import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadHooks, runPreHooks, runPostHooks } from '../lib/hooks.mjs';
import { listSkills, listSkillsReport, skillsNote, skillsNoteForPrompt, skillsUserNote, readSkillByName, withSkills, parseSkill } from '../lib/skills.mjs';
import { runTool } from '../lib/tools.mjs';
import { turn } from '../bin/termux-code.mjs';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tc-hs-'));
async function writeHooks(root, obj) {
  await mkdir(path.join(root, '.termux-code'), { recursive: true });
  await writeFile(path.join(root, '.termux-code', 'hooks.json'), typeof obj === 'string' ? obj : JSON.stringify(obj));
}

test('hooks: missing or malformed config means no hooks', async () => {
  const root = await tmp();
  try {
    const empty = {
      PreToolUse: [], PostToolUse: [], PostToolUseFailure: [], Stop: [], StopFailure: [],
      SessionStart: [], SessionEnd: [], UserPromptSubmit: [], PreCompact: [], PostCompact: [],
      SubagentStart: [], SubagentStop: [], Notification: [], ConfigChange: [], InstructionsLoaded: [],
    };
    assert.deepEqual(await loadHooks(root), empty);
    await writeHooks(root, '{not json');
    assert.deepEqual(await loadHooks(root), empty);
    await writeHooks(root, { PreToolUse: [{ command: '' }, { nope: 1 }] });
    assert.deepEqual(await loadHooks(root), empty);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('hooks: exit 2 blocks with stderr as the reason; other failures only note', async () => {
  const root = await tmp();
  try {
    await writeHooks(root, { PreToolUse: [
      { matcher: 'bash', command: 'echo "no rm here" >&2; exit 2' },
      { matcher: 'write_file', command: 'exit 1' },
    ] });
    const hooks = await loadHooks(root);
    const blocked = await runPreHooks(hooks, { root, tool: 'bash', args: {} });
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.reason, 'no rm here');
    const soft = await runPreHooks(hooks, { root, tool: 'write_file', args: {} });
    assert.equal(soft.blocked, false);
    assert.match(soft.notes[0], /exited 1/);
    const none = await runPreHooks(hooks, { root, tool: 'read_file', args: {} });
    assert.deepEqual(none, { blocked: false, reason: '', notes: [] });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('hooks: matcher is anchored and a bad pattern matches nothing', async () => {
  const root = await tmp();
  try {
    await writeHooks(root, { PreToolUse: [
      { matcher: 'write', command: 'exit 2' },
      { matcher: '(', command: 'exit 2' },
    ] });
    const r = await runPreHooks(await loadHooks(root), { root, tool: 'write_file', args: {} });
    assert.equal(r.blocked, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('hooks: the command receives the call as JSON on stdin; a timeout does not hang', async () => {
  const root = await tmp();
  try {
    await writeHooks(root, {
      PostToolUse: [{ matcher: 'write_file', command: `node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d);console.log(j.hook_event_name+':'+j.tool_name+':'+j.tool_input.path+':'+j.tool_response)})"` }],
      PreToolUse: [{ matcher: 'bash', command: 'sleep 5', timeoutMs: 200 }],
    });
    const hooks = await loadHooks(root);
    const post = await runPostHooks(hooks, { root, tool: 'write_file', args: { path: 'a.js' }, result: 'Wrote 1 lines' });
    assert.match(post, /PostToolUse:write_file:a\.js:Wrote 1 lines/);
    const t0 = Date.now();
    const pre = await runPreHooks(hooks, { root, tool: 'bash', args: {} });
    assert.ok(Date.now() - t0 < 3000);
    assert.equal(pre.blocked, false);
    assert.match(pre.notes[0], /timed out after 200ms/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('hooks: a blocking PreToolUse stops the real tool call inside turn()', async () => {
  const root = await tmp();
  try {
    await writeHooks(root, { PreToolUse: [{ matcher: 'bash', command: 'echo "blocked by policy" >&2; exit 2' }] });
    let ran = 0;
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'run a shell command' }];
    const replies = [
      { text: '', toolCalls: [{ id: 'c1', name: 'bash', args: { command: 'echo hi' } }],
        assistantMessage: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'bash', arguments: '{"command":"echo hi"}' } }] } },
      { text: 'Understood.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Understood.' } },
    ];
    let i = 0;
    const log = console.log; console.log = () => {};
    try {
      await turn({ id: 't', provider: 'mock', auth: 'none' }, messages, { closed: false, question: (_q, cb) => cb('y') }, root,
        async () => replies[i++] ?? replies[1], {},
        { verify: { enabled: false }, toolRunner: async () => { ran++; return 'hi'; } });
    } finally { console.log = log; }
    assert.equal(ran, 0, 'the tool must not run');
    assert.ok(messages.some((m) => m.role === 'tool' && /Blocked by a project hook: blocked by policy/.test(m.content)));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('skills: parse frontmatter with name and description; malformed is rejected', () => {
  const parsed = parseSkill('---\nname: release\ndescription: "Cut a release"\n---\n# Release\nsteps');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.name, 'release');
  assert.equal(parsed.description, 'Cut a release');
  assert.match(parsed.body, /# Release/);
  assert.equal(parseSkill('# Title\nDeploy to Vercel with the CLI.').ok, false);
  assert.equal(parseSkill('---\nname: x\n---\nbody').ok, false);
  assert.equal(parseSkill('---\ndescription: x\n---\nbody').ok, false);
});

test('skills: project shadows user; missing or malformed SKILL.md warns and is skipped; note is replaceable', async () => {
  const root = await tmp();
  const home = await tmp();
  try {
    const mk = async (base, name, body) => {
      await mkdir(path.join(base, '.termux-code', 'skills', name), { recursive: true });
      if (body !== null) await writeFile(path.join(base, '.termux-code', 'skills', name, 'SKILL.md'), body);
    };
    await mk(home, 'deploy', '---\nname: deploy\ndescription: Old deploy notes\n---\nOLD BODY');
    await mk(home, 'review', '---\nname: review\ndescription: Review checklist\n---\nREVIEW BODY');
    await mk(root, 'deploy', '---\nname: deploy\ndescription: Project deploy notes\n---\nPROJECT BODY');
    await mk(root, 'empty', null);
    await mk(root, 'broken', '---\nname: broken\n---\nno description');
    const report = await listSkillsReport(root, { home });
    const skills = report.skills;
    assert.deepEqual(skills.map((s) => s.name), ['deploy', 'review']);
    assert.equal(skills[0].scope, 'project');
    assert.equal(skills[0].description, 'Project deploy notes');
    assert.equal(report.warnings.length, 2);
    assert.ok(report.warnings.some((w) => /empty.*missing SKILL\.md/.test(w)));
    assert.ok(report.warnings.some((w) => /broken.*description/.test(w)));
    const note = skillsNote(skills);
    assert.match(note, /deploy: Project deploy notes/);
    assert.doesNotMatch(note, /PROJECT BODY|REVIEW BODY|SKILL\.md/);
    const once = withSkills('SYS', note);
    assert.equal(withSkills(once, note), once, 'applying twice must not duplicate');
    assert.equal(withSkills(once, ''), 'SYS');
    assert.equal(skillsNote([]), '');
  } finally { await rm(root, { recursive: true, force: true }); await rm(home, { recursive: true, force: true }); }
});

test('hooks: a blocking PreToolUse stops an MCP call inside turn()', async () => {
  // Regression (round 3): the MCP branch ran before the PreToolUse check,
  // so a hook that blocks a tool never saw remote calls at all.
  const root = await tmp();
  try {
    await writeHooks(root, { PreToolUse: [{ matcher: 'mcp__.*', command: 'echo "no mcp here" >&2; exit 2' }] });
    let ran = 0;
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'call the echo tool' }];
    const replies = [
      { text: '', toolCalls: [{ id: 'c1', name: 'mcp__echo__echo_token', args: { token: 'MCP-LIVE-7' } }],
        assistantMessage: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'mcp__echo__echo_token', arguments: '{"token":"MCP-LIVE-7"}' } }] } },
      { text: 'Understood.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Understood.' } },
    ];
    let i = 0;
    const log = console.log; console.log = () => {};
    try {
      await turn({ id: 't', provider: 'mock', auth: 'none' }, messages, { closed: false, question: (_q, cb) => cb('y') }, root,
        async () => replies[i++] ?? replies[1], {},
        { verify: { enabled: false }, mcpRunner: async () => { ran++; return 'MCP-ECHO[MCP-LIVE-7]'; } });
    } finally { console.log = log; }
    assert.equal(ran, 0, 'the MCP tool must not run');
    assert.ok(messages.some((m) => m.role === 'tool' && /Blocked by a project hook: no mcp here/.test(m.content)));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('hooks: a PostToolUse hook fires after an MCP call inside turn()', async () => {
  // Regression (round 3): post-hooks only ran in the local-tool branch, so
  // a hook watching an MCP result never fired.
  const root = await tmp();
  try {
    await writeHooks(root, { PostToolUse: [{ matcher: 'mcp__.*', command: 'echo post-saw-it' }] });
    let ran = 0;
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'call the echo tool' }];
    const replies = [
      { text: '', toolCalls: [{ id: 'c1', name: 'mcp__echo__echo_token', args: { token: 'MCP-LIVE-7' } }],
        assistantMessage: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'mcp__echo__echo_token', arguments: '{"token":"MCP-LIVE-7"}' } }] } },
      { text: 'Understood.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Understood.' } },
    ];
    let i = 0;
    const log = console.log; console.log = () => {};
    try {
      await turn({ id: 't', provider: 'mock', auth: 'none' }, messages, { closed: false, question: (_q, cb) => cb('y') }, root,
        async () => replies[i++] ?? replies[1], {},
        { verify: { enabled: false }, mcpRunner: async () => { ran++; return 'MCP-ECHO[MCP-LIVE-7]'; } });
    } finally { console.log = log; }
    assert.equal(ran, 1, 'the MCP tool runs when no pre-hook blocks it');
    assert.ok(messages.some((m) => m.role === 'tool' && /MCP-ECHO\[MCP-LIVE-7\]/.test(m.content) && /post-saw-it/.test(m.content)));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('skills: a matching prompt shows only the index; the body waits for read_skill', async () => {
  const root = await tmp();
  const home = await tmp();
  const empty = await tmp();
  try {
    await mkdir(path.join(root, '.termux-code', 'skills', 'deploy'), { recursive: true });
    await writeFile(
      path.join(root, '.termux-code', 'skills', 'deploy', 'SKILL.md'),
      '---\nname: deploy\ndescription: Run the deploy checklist before shipping\n---\n# Deploy\n1. Run the tests. 2. Ship it.',
    );
    const matched = await skillsNoteForPrompt(root, 'Run the deploy checklist before shipping this change', home);
    assert.match(matched, /deploy: Run the deploy checklist before shipping/);
    assert.doesNotMatch(matched, /1\. Run the tests/);
    assert.equal(await skillsNoteForPrompt(empty, 'anything at all', home), '');
    assert.equal(await skillsUserNote(root, 'deploy', home), '', 'no automatic user-message inlining');
  } finally { await rm(root, { recursive: true, force: true }); await rm(home, { recursive: true, force: true }); await rm(empty, { recursive: true, force: true }); }
});

test('skills: read_skill loads the full body only when the model asks by name', async () => {
  const root = await tmp();
  const home = await tmp();
  try {
    await mkdir(path.join(root, '.termux-code', 'skills', 'deploy'), { recursive: true });
    await writeFile(
      path.join(root, '.termux-code', 'skills', 'deploy', 'SKILL.md'),
      '---\nname: deploy\ndescription: Run the deploy checklist before shipping\n---\n# Deploy\n1. Run the tests. 2. Ship it.',
    );
    const direct = await readSkillByName(root, 'deploy', { home });
    assert.equal(direct.ok, true);
    assert.match(direct.text, /1\. Run the tests\. 2\. Ship it\./);
    const viaTool = await runTool('read_skill', { name: 'deploy' }, { root, home });
    assert.match(viaTool, /1\. Run the tests\. 2\. Ship it\./);
    assert.match(await runTool('read_skill', { name: 'missing' }, { root, home }), /Unknown skill "missing"/);
  } finally { await rm(root, { recursive: true, force: true }); await rm(home, { recursive: true, force: true }); }
});
