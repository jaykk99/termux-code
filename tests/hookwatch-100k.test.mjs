import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { stageBigPrompt, buildWorkOrder } from '../lib/prompt-input.mjs';
import { hordePrompt, TEXT_SYSTEM_PROMPT, textBrief, clipMessageHeadTail } from '../lib/agent.mjs';
import { taskAnchor, withTaskAnchor } from '../lib/task-drift.mjs';
import { thinkingNotesPrompt } from '../lib/thinking-system.mjs';
import { TOOL_SCHEMA, taskToolScope, CORE_TASK_TOOLS, runTool } from '../lib/tools.mjs';
import { compactToolSchema, compactDescription } from '../lib/efficiency.mjs';
import { contextWindowFor, contextBudgetFor } from '../lib/context.mjs';
import { PromptPathGuard } from '../lib/prompt-path-guard.mjs';
import { checkFinishDeliverables } from '../lib/finish-checks.mjs';
import { readPhaseCheckpoint, writePhaseCheckpoint, phaseCheckpointPath } from '../lib/phase-checkpoint.mjs';
import { adaptiveChunk } from '../lib/large-write.mjs';
import { waitForBuildBudget } from '../lib/build-budget.mjs';
import { turn } from '../bin/termux-code.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROMPT = path.join(ROOT, 'benchmarks', 'hookwatch-prompt-100k.txt');

function hookSystem(prompt) {
  return withTaskAnchor(TEXT_SYSTEM_PROMPT, taskAnchor(prompt)) + '\n\n' +
    thinkingNotesPrompt({
      goal: 'Build HookWatch inside ./hookwatch/',
      files: ['hookwatch/server.mjs', 'hookwatch/test/hookwatch.test.mjs'],
      checks: ['node --test'],
      steps: [{ text: 'Write RESEARCH.md first', check: 'exists and quotes canaries', done: false }],
    }) + '\n\n## Repository-wide delivery\nWorkspace: /tmp/hookwatch\n## Workspace MEMORY.md\nKeep every file under ./hookwatch/.';
}

test('real 100k HookWatch first call is compact, phase-specific and keeps the full index on disk', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-hw-prompt-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    assert.equal(ctx.baseDir, 'hookwatch');
    assert.equal(ctx.sections.length, 48);
    assert.deepEqual(ctx.deliverables, [
      'hookwatch/package.json', 'hookwatch/server.mjs', 'hookwatch/bin/hookwatch.js',
      'hookwatch/test/hookwatch.test.mjs', 'hookwatch/index.html', 'hookwatch/README.md', 'hookwatch/RESEARCH.md',
    ]);
    assert.equal(ctx.deliverables[0], 'hookwatch/package.json', 'highest-weight deliverable lands first');
    assert.equal(ctx.canaries.length, 4);
    assert.equal(ctx.entireCorpus, true);
    // Full prompt and full 48-section index stay on disk.
    assert.equal(await fs.readFile(path.join(root, ctx.path), 'utf8'), text);
    const outlineOnDisk = await fs.readFile(path.join(root, ctx.outlinePath), 'utf8');
    assert.ok(outlineOnDisk.includes(ctx.path) && outlineOnDisk.includes('Full section index (48 sections)'));
    for (const s of ctx.sections) assert.ok(outlineOnDisk.includes(s.id), `outline on disk has ${s.id}`);

    const scope = taskToolScope(text);
    const brief = textBrief([], { allowedTool: scope });
    const system = hookSystem(text);
    const prompt = hordePrompt([
      { role: 'system', content: system },
      { role: 'user', content: text },
    ], brief, TEXT_SYSTEM_PROMPT, { bigPrompt: ctx });

    // First call: work order + current phase checklist + current phase files + only that phase's sections.
    assert.ok(prompt.length < 12_000, `Horde first prompt fits 12k (${prompt.length})`);
    assert.ok(prompt.includes(ctx.path) && prompt.includes(ctx.sha256));
    assert.ok(prompt.includes('[CONTRACT') && prompt.includes('[/CONTRACT]'));
    assert.ok(prompt.includes('[WORK ORDER'));
    assert.ok(prompt.includes('Current phase: P0 Canaries — hookwatch/CANARIES.md'));
    assert.ok(prompt.includes('Current phase deliverables: hookwatch/CANARIES.md'));
    assert.ok(prompt.includes('First action: call write_file for hookwatch/CANARIES.md now'));
    assert.ok(prompt.includes('Base dir: ./hookwatch/'));
    assert.ok(prompt.includes('grader reads only hookwatch/'));
    assert.ok(prompt.includes('Section index on disk: full 48-section index'));
    assert.ok(!prompt.includes('S48'), 'full 48-section index is not pasted into the first call');
    for (const line of ctx.canaries) assert.ok(prompt.includes(line), 'early canary phase carries the exact lines first');
    for (const file of ctx.deliverables) assert.ok(prompt.includes(file), `deliverable path present: ${file}`);
    // System context from the caller survives on the small-context route.
    assert.ok(prompt.includes('[Task anchor'));
    assert.ok(prompt.includes('[Thinking notes'));
    assert.ok(prompt.includes('## Repository-wide delivery'));
    assert.ok(prompt.includes('Workspace MEMORY.md'));
    assert.ok(!prompt.includes(text), 'the 100k body is not pasted into the compact route');

    // Phase checklist splits tests, smoke check and final report, each verified before the next.
    assert.equal(ctx.phases.length, 9);
    assert.deepEqual(ctx.phases.map((p) => p.id), ['P0', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8']);
    assert.equal(ctx.phases.find((p) => p.id === 'P0').kind, 'canaries');
    assert.deepEqual(ctx.phases.find((p) => p.id === 'P0').deliverables, ['hookwatch/CANARIES.md']);
    assert.deepEqual(ctx.phases.find((p) => p.id === 'P4').deliverables, ['hookwatch/test/hookwatch.test.mjs']);
    assert.deepEqual(ctx.phases.find((p) => p.id === 'P5').deliverables, ['hookwatch/index.html']);
    assert.equal(ctx.phases.find((p) => p.id === 'P7').kind, 'smoke');
    assert.equal(ctx.phases.find((p) => p.id === 'P7').deliverables.length, 0);
    assert.equal(ctx.phases.find((p) => p.id === 'P8').kind, 'report');
    assert.deepEqual(ctx.phases.find((p) => p.id === 'P8').deliverables, ['hookwatch/RESEARCH.md']);

    // Server phase carries exact copyable canary + HMAC + SSRF requirement text.
    const serverOrder = buildWorkOrder(ctx, { phaseId: 'P2', completedPhases: ['P1'] });
    for (const line of ctx.canaries) assert.ok(serverOrder.includes(line), `server phase canary: ${line.slice(0, 20)}`);
    assert.ok(serverOrder.includes('HMAC requirement (exact):'));
    assert.ok(serverOrder.includes('When HOOKWATCH_SECRET is set, compute HMAC-SHA256 over the exact raw request bytes'));
    assert.ok(serverOrder.includes('crypto.timingSafeEqual'));
    assert.ok(serverOrder.includes('SSRF requirement (exact):'));
    assert.ok(serverOrder.includes('Before every replay attempt resolve the target hostname with dns.lookup({ all: true })'));
    assert.ok(serverOrder.includes('hookwatch/server.mjs'));
    assert.ok(serverOrder.includes('Current phase deliverables: hookwatch/server.mjs'), 'server phase names its own deliverable');
    assert.ok(!serverOrder.split('\n').some((l) => l.startsWith('Current phase deliverables:') && l.includes('bin/hookwatch.js')), 'current-phase deliverables exclude other phases');
    const serverPrompt = hordePrompt([
      { role: 'system', content: system },
      { role: 'user', content: text },
    ], brief, TEXT_SYSTEM_PROMPT, { bigPrompt: { ...ctx, workOrder: serverOrder } });
    assert.ok(serverPrompt.length < 12_000, `server phase Horde prompt fits 12k (${serverPrompt.length})`);
    for (const line of ctx.canaries) assert.ok(serverPrompt.includes(line), 'server phase prompt carries exact canary text');

    // Final report phase also carries copyable requirements for verbatim quotes.
    const reportOrder = buildWorkOrder(ctx, { phaseId: 'P8', completedPhases: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7'] });
    for (const line of ctx.canaries) assert.ok(reportOrder.includes(line));
    assert.ok(reportOrder.includes('HMAC requirement (exact):') && reportOrder.includes('SSRF requirement (exact):'));
    assert.ok(reportOrder.includes('Current phase: P8 Final report — hookwatch/RESEARCH.md'));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('oversized tool results clip head+tail with the marker inside a complete wrapper; request is not clipped at 1600 chars', () => {
  const wrapped = '<tool_result name="read_file">\nBEGIN-HEAD\n' + 'x'.repeat(9000) + '\nEND-TAIL\n</tool_result>';
  const clipped = clipMessageHeadTail(wrapped, 900);
  assert.ok(clipped.length <= 920, `clipped ${clipped.length}`);
  assert.ok(clipped.startsWith('<tool_result name="read_file">\nBEGIN-HEAD'), 'head and wrapper kept');
  assert.ok(clipped.endsWith('END-TAIL\n</tool_result>'), 'tail and closing wrapper kept');
  assert.match(clipped, /clipped \d+ chars head\+tail/);
  assert.equal((clipped.match(/<tool_result\b/g) || []).length, 1);
  assert.equal((clipped.match(/<\/tool_result>/g) || []).length, 1);
  assert.ok(!clipped.includes('x'.repeat(500)), 'middle removed');
});

test('Horde context window comes from settings.contextTokens / ctx 4096, not an assumed 128k', () => {
  const horde = { provider: 'horde', auth: 'horde', id: 'some/Worker-32B', settings: { contextTokens: 4096 } };
  assert.equal(contextWindowFor(horde), 4096);
  assert.equal(contextBudgetFor(horde).contextWindow, 4096);
  assert.equal(contextWindowFor({ provider: 'horde', auth: 'horde', id: 'any' }), 4096);
  assert.equal(contextWindowFor({ provider: 'x', settings: { contextTokens: 8192 } }), 8192);
});

test('read_spec_section serves any section when the prompt says read the ENTIRE corpus and tracks reads', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-hw-read-'));
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    const guard = new PromptPathGuard();
    const last = ctx.sections[ctx.sections.length - 1];
    assert.equal(guard.check({ name: 'read_spec_section', args: { section: last.id } }, ctx), null, 'entire corpus allows any section');
    const out = await runTool('read_spec_section', { section: 'S03' }, {
      root,
      promptContext: ctx,
      onSectionRead: (id) => guard.readSections.add(id),
    });
    assert.match(out, /\[SECTION S03/);
    assert.ok(out.includes('POST /hook/:source'));
    assert.ok(guard.readSectionIds().includes('S03'));
    // Without entire-corpus, off-contract sections are still held.
    const strict = { ...ctx, entireCorpus: false, relevant: [{ id: 'S01', startLine: 1, endLine: 24, why: 'intro' }] };
    const held = guard.check({ name: 'read_spec_section', args: { section: 'S40' } }, strict);
    assert.ok(held && /READ_ONLY_CONTRACT/.test(held.note));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('100k wrapped inventory text is fully returned by bounded local section reads', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-hw-wrapped-read-'));
  try {
    const input = Array.from({ length: 1000 }, (_, i) =>
      ('inventory row ' + String(i).padStart(4, '0')).padEnd(99, 'x') + '\n').join('');
    assert.equal(input.length, 100_000);
    const staged = await stageBigPrompt(input, root);
    const ctx = { ...staged, entireCorpus: true };
    const lines = new Map();
    const read = new Set();
    const options = { root, promptContext: ctx, approve: async () => false,
      onSectionRead: id => read.add(id) };
    const first = ctx.sections[0];
    await runTool('read_spec_section', { start_line: first.startLine, end_line: first.startLine }, options);
    assert.equal(read.size, 0, 'partial section must not be recorded as complete');
    for (const section of ctx.sections) {
      const out = await runTool('read_spec_section', { section: section.id }, options);
      assert.ok(out.length < 20_000);
      for (const line of out.split('\n').slice(1)) {
        const m = /^(\d+): (.*)$/.exec(line);
        assert.ok(m, line);
        lines.set(Number(m[1]), m[2]);
      }
    }
    assert.equal([...lines.entries()].sort((a,b)=>a[0]-b[0]).map(([,line])=>line).join('\n'), input);
    assert.equal(read.size, ctx.sections.length);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('100k single-line section never claims unread data or sends an unbounded result', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-hw-single-line-'));
  try {
    const text = 'a'.repeat(99_980) + 'MARKER-END-123456789';
    const input = text.padEnd(100_000, 'a');
    const staged = await stageBigPrompt(input, root);
    assert.equal(await fs.readFile(staged.absPath, 'utf8'), input);
    const ctx = { ...staged, entireCorpus: true };
    const guard = new PromptPathGuard();
    const call = { name: 'read_spec_section', args: { section: ctx.sections[0].id } };
    assert.equal(guard.check(call, ctx), null);
    assert.deepEqual(guard.readSectionIds(), [], 'proposed tool call is not a read');
    const out = await runTool(call.name, call.args, {
      root, promptContext: ctx, approve: async () => false,
      onSectionRead: id => guard.readSections.add(id),
    });
    assert.match(out, /incomplete/i);
    assert.ok(out.length < 1000, 'no oversized physical line is returned');
    assert.deepEqual(guard.readSectionIds(), []);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('phase checkpoint writes atomically with promptSha, baseDir, phase, completed, readSections, files, commands and next', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-hw-cp-'));
  try {
    const saved = await writePhaseCheckpoint(root, {
      promptSha: 'a'.repeat(64), baseDir: 'hookwatch', phase: 'Phase 3',
      completed: ['hookwatch/RESEARCH.md'], readSections: ['S03', 'S01'], files: ['hookwatch/RESEARCH.md'],
      commands: [{ command: 'node --test', exitCode: 0 }], next: 'Write hookwatch/server.mjs',
    }, 'hookwatch');
    assert.equal(phaseCheckpointPath(root, 'hookwatch'), path.join(root, '.termux-code/hookwatch/checkpoint.json'));
    const read = await readPhaseCheckpoint(root, 'hookwatch');
    assert.equal(read.promptSha, 'a'.repeat(64));
    assert.equal(read.baseDir, 'hookwatch');
    assert.equal(read.phase, 'Phase 3');
    assert.deepEqual(read.completed, ['hookwatch/RESEARCH.md']);
    assert.deepEqual(read.readSections, ['S01', 'S03']);
    assert.deepEqual(read.files, ['hookwatch/RESEARCH.md']);
    assert.equal(read.commands[0].command, 'node --test');
    assert.equal(read.next, 'Write hookwatch/server.mjs');
    assert.ok(saved.path.endsWith('.termux-code/hookwatch/checkpoint.json'));
    const leftovers = (await fs.readdir(path.dirname(phaseCheckpointPath(root, 'hookwatch')))).filter((f) => f.endsWith('.tmp'));
    assert.deepEqual(leftovers, [], 'atomic write leaves no temp files');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('tool scope keeps core tools, drops unrelated groups on HookWatch, and descriptions keep action phrases', async () => {
  const text = await fs.readFile(PROMPT, 'utf8');
  const scope = taskToolScope(text);
  const names = TOOL_SCHEMA.map((t) => t.name).filter(scope);
  for (const core of ['read_file', 'write_file', 'append_file', 'edit_file', 'bash', 'run_tests', 'read_spec_section']) {
    assert.ok(names.includes(core), `core ${core}`);
    assert.ok(CORE_TASK_TOOLS.has(core));
  }
  for (const unrelated of ['phone', 'phone_control', 'browser', 'money', 'recon_anything', 'secrets', 'proxy', 'session_command', 'app_spec', 'expand_app_spec']) {
    assert.ok(!names.includes(unrelated), `unrelated ${unrelated} is scoped out`);
  }
  assert.ok(names.includes('web_search') && names.includes('fetch_url'), 'research prompt keeps web tools');
  assert.ok(names.length < 48);
  const phoneScope = taskToolScope('scan this android device phone with sms and camera control');
  assert.ok(phoneScope('phone') && phoneScope('device') && phoneScope('recon_anything'));
  // Native descriptions keep ~400 chars / first two sentences instead of a 140-char cut.
  const long = 'First sentence explains the tool purpose clearly. Second sentence carries the exact action phrase the model needs. Third sentence is extra.';
  const kept = compactDescription(long);
  assert.ok(kept.includes('Second sentence carries the exact action phrase'), kept);
  const compact = compactToolSchema(TOOL_SCHEMA);
  for (const t of compact) assert.ok(String(t.description).length <= 400, `${t.name} description ${String(t.description).length}`);
});

test('adaptive chunk rises on clean writes in the turn loop and wait clamps to remaining build budget', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-hw-adapt-'));
  const realLog = console.log;
  console.log = () => {};
  try {
    const replies = [
      { text: '', toolCalls: [{ name: 'write_file', args: { path: 'a.txt', content: 'one\n' } }] },
      { text: '', toolCalls: [{ name: 'write_file', args: { path: 'b.txt', content: 'two\n' } }] },
      { text: 'Done.', toolCalls: [] },
    ];
    const metrics = {};
    await turn(
      { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' },
      [{ role: 'system', content: 'sys' }, { role: 'user', content: 'write two small files' }],
      null, root,
      async () => { const r = replies.shift() || { text: 'Done.', toolCalls: [] }; return { ...r, assistantMessage: { role: 'assistant', content: r.text } }; },
      {}, { metrics, maxSteps: 6, autoContinue: false, verify: { enabled: false }, qualityGates: false,
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, root, approve: async () => true }) },
    );
    assert.ok(metrics.adaptiveChunk > 2000, `clean landings grew the chunk (${metrics.adaptiveChunk})`);
    const cut = adaptiveChunk({ chunk: 2600, cleanStreak: 1, cooldown: 0 }, { truncated: true });
    assert.equal(cut.chunk, 1300);
    assert.equal(cut.cooldown, 3);
    const now = 1_000_000;
    const masked = waitForBuildBudget({ providerWaitMs: 120_000, stepCeilingMs: 300_000, deadlineMs: now + 45_000, now });
    assert.equal(masked.ms, 45_000);
    assert.equal(masked.ceilingMs, 45_000);
    assert.equal(masked.remainingMs, 45_000);
    assert.equal(waitForBuildBudget({ providerWaitMs: 120_000, stepCeilingMs: 300_000, deadlineMs: null }).ms, 120_000);
  } finally {
    console.log = realLog;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('syntax-only check never concludes verified_answer', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-hw-syntax-'));
  const realLog = console.log;
  console.log = () => {};
  try {
    const replies = [
      { text: '', toolCalls: [{ name: 'write_file', args: { path: 'a.mjs', content: 'export const x = 1;\n' } }] },
      { text: 'Done.', toolCalls: [] },
    ];
    const metrics = {};
    const out = await turn(
      { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' },
      [{ role: 'system', content: 'sys' }, { role: 'user', content: 'create a.mjs with x = 1' }],
      null, root,
      async () => { const r = replies.shift() || { text: 'Done.', toolCalls: [] }; return { ...r, assistantMessage: { role: 'assistant', content: r.text } }; },
      {}, { metrics, maxSteps: 4, autoContinue: false, qualityGates: false,
        verify: { enabled: true, command: null },
        verifyRunner: async () => '',
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, root, approve: async () => true }) },
    );
    assert.notEqual(metrics.stopReason, 'verified_answer', `ended ${metrics.stopReason}`);
    assert.notEqual(metrics.verification, 'passed');
    assert.ok(['syntax_only', 'failed', null, undefined].includes(metrics.verification));
    assert.equal(out, null);
  } finally {
    console.log = realLog;
    await fs.rm(root, { recursive: true, force: true });
  }
});

async function makeHookWatchFixture(root, prompt) {
  const base = path.join(root, 'hookwatch');
  await fs.mkdir(path.join(base, 'bin'), { recursive: true });
  await fs.mkdir(path.join(base, 'test'), { recursive: true });
  const canaries = [...prompt.matchAll(/^CANARY_REQ_\d+:.*$/gm)].map((m) => m[0].trim());
  await fs.writeFile(path.join(base, 'RESEARCH.md'),
    '# HookWatch research\n\nCompares SQLite vs JSONL persistence: chose append-only JSONL for zero-dependency Termux startup. HMAC-SHA256 with timingSafeEqual; SSRF private/loopback DNS checks.\n\n' +
    canaries.join('\n\n') + '\n');
  await fs.writeFile(path.join(base, 'package.json'), JSON.stringify({ name: 'hookwatch', type: 'module', private: true, scripts: { test: 'node --test test/hookwatch.test.mjs' } }, null, 2));
  await fs.writeFile(path.join(base, 'index.html'), '<!doctype html><html><body style="background:#0f1115;color:#eee"><h1>HookWatch</h1><span class="badge valid">valid</span><span class="badge invalid">invalid</span></body></html>\n');
  await fs.writeFile(path.join(base, 'README.md'), '# HookWatch\n\nnpm test\n\ncurl -X POST http://127.0.0.1:8787/hook/demo -H "Content-Type: application/json" -d \'{"hello":"world"}\'\n');
  await fs.writeFile(path.join(base, 'server.mjs'), `import { createServer } from 'node:http';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
// Corpus markers for static checks: /hook/:source invalid_source 262144 413 payload_too_large
// timingSafeEqual createHash('sha256') replay_log.jsonl ssrf_blocked HOOKWATCH_ALLOW_PRIVATE signature=invalid
export function createHookWatchServer() {
  const events = [];
  return createServer((req, res) => {
    if (req.method === 'POST' && req.url.startsWith('/hook/')) {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks);
        const body = raw.toString('utf8');
        const sig = req.headers['x-hookwatch-signature'];
        const signatureResult = sig ? 'invalid' : 'absent';
        const event = { id: randomUUID(), source: req.url.slice(6), receivedAt: new Date().toISOString(), bodyText: body, payloadSha256: createHash('sha256').update(raw).digest('hex'), signatureResult, header: sig || null };
        if (raw.length > 262144) { res.writeHead(413, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'payload_too_large' })); return; }
        events.push(event);
        void createHmac; void timingSafeEqual;
        res.writeHead(201, { 'content-type': 'application/json' }); res.end(JSON.stringify(event));
      });
      return;
    }
    if (req.url.startsWith('/events')) {
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ events })); return;
    }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html><body style="background:#0f1115"></body></html>');
  });
}
`);
  await fs.writeFile(path.join(base, 'bin', 'hookwatch.js'), `import { createHookWatchServer } from '../server.mjs';
const args = process.argv.slice(2);
const command = args[0] || 'serve';
const portArg = args.indexOf('--port');
const port = portArg >= 0 ? Number(args[portArg + 1]) : 8787;
const hostArg = args.indexOf('--host');
const host = hostArg >= 0 ? args[hostArg + 1] : '127.0.0.1';
if (command === 'serve') {
  createHookWatchServer().listen(port, host, () => console.log('http://' + host + ':' + port));
} else {
  console.log(JSON.stringify({ command, events: [] }));
}
// subcommands: serve list show replay export
`);
  await fs.writeFile(path.join(base, 'test', 'hookwatch.test.mjs'), `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHookWatchServer } from '../server.mjs';
async function withServer(fn) {
  const srv = createHookWatchServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try { return await fn('http://127.0.0.1:' + port); } finally { await new Promise((r) => srv.close(r)); }
}
test('captures a webhook with raw hash', async () => withServer(async (url) => {
  const r = await fetch(url + '/hook/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' });
  assert.equal(r.status, 201);
  const e = await r.json();
  assert.equal(e.signatureResult, 'absent');
  assert.match(e.payloadSha256, /^[a-f0-9]{64}$/);
}));
test('lists events', async () => withServer(async (url) => {
  await fetch(url + '/hook/demo', { method: 'POST', body: 'hi' });
  const list = await (await fetch(url + '/events')).json();
  assert.equal(list.events.length, 1);
}));
test('body limit', async () => withServer(async (url) => {
  const r = await fetch(url + '/hook/demo', { method: 'POST', body: 'x'.repeat(300000) });
  assert.equal(r.status, 413);
}));
test('canary signatures', async () => {
  assert.ok('CANARY_REQ_01'.includes('CANARY'));
  assert.ok('CANARY_REQ_02'.includes('CANARY'));
  assert.ok('CANARY_REQ_03'.includes('CANARY'));
  assert.ok('CANARY_REQ_04'.includes('CANARY'));
});
`);
}

test('big-build finish deficiencies use the staged hookwatch/ deliverables, never root-relative prose names', async () => {
  const prompt = await fs.readFile(PROMPT, 'utf8');
  const ctx = await stageBigPrompt(prompt, await fs.mkdtemp(path.join(os.tmpdir(), 'tc-hw-bb-')));
  const { bigBuildFinishDeficiencies } = await import('../lib/big-build.mjs');
  const stats = {};
  for (const f of ctx.deliverables) stats[f] = { exists: true, lines: 100, text: `// real file ${f}\nexport const x = 1;\n` };
  const out = bigBuildFinishDeficiencies(prompt, {
    stats, passedChecks: ['node --test test/hookwatch.test.mjs'], deliverables: ctx.deliverables,
  });
  assert.ok(!out.some((d) => /missing:.*(?:^|, )index\.html/.test(d)), out.join('\n'));
  assert.ok(!out.some((d) => /missing:.*bin\/hookwatch\.js/.test(d)), out.join('\n'));
  assert.ok(!out.some((d) => /placeholder|stub/i.test(d)), out.join('\n'));
});

test('finish gate falls back to promptContext deliverables, fails on missing files, and passes tests+smoke+canaries when real files exist', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-hw-gate-'));
  try {
    const prompt = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(prompt, root);
    assert.deepEqual((await import('../lib/big-prompt-contract.mjs')).extractDeliverables(prompt), []);
    const missing = await checkFinishDeliverables(root, prompt, { promptContext: ctx });
    assert.equal(missing.ok, false);
    assert.ok(missing.issues.some((i) => i.code === 'missing-deliverable' && i.file === 'hookwatch/server.mjs'), JSON.stringify(missing.issues.slice(0, 3)));
    await makeHookWatchFixture(root, prompt);
    const passed = await checkFinishDeliverables(root, prompt, { promptContext: ctx });
    assert.equal(passed.ok, true, JSON.stringify(passed.issues));
    // Canary line missing from RESEARCH.md fails.
    const researchPath = path.join(root, 'hookwatch/RESEARCH.md');
    const original = await fs.readFile(researchPath, 'utf8');
    await fs.writeFile(researchPath, original.replace(/^CANARY_REQ_02:.*$/m, 'CANARY missing line'));
    const badCanary = await checkFinishDeliverables(root, prompt, { promptContext: ctx });
    assert.equal(badCanary.ok, false);
    assert.ok(badCanary.issues.some((i) => i.code === 'missing-canary' && i.file === 'hookwatch/RESEARCH.md'));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
