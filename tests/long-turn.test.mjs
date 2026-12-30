import { test } from 'node:test';
import assert from 'node:assert/strict';
import { turn } from '../bin/termux-code.mjs';
import { FailoverError } from '../lib/failover.mjs';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkpointSnapshot, checkpointPath, writeTaskCheckpoint, readTaskCheckpoint, listOpenCheckpoints } from '../lib/task-checkpoint.mjs';

import { turnOutcome, outcomeLine } from '../lib/turn-outcome.mjs';

const model={id:'test',provider:'mock',auth:'none'};
function reply(text='',calls=[]) {
  return {text,toolCalls:calls,assistantMessage:{role:'assistant',content:text||null,
    ...(calls.length?{tool_calls:calls.map(c=>({id:c.id,type:'function',function:{name:c.name,arguments:JSON.stringify(c.args)}}))}:{})}};
}
function call(name,args,id='call-1') {return {id,name,args};}
async function run(messages,responses,extras={}) {
  let count=0;
  const checkpoints=[];
  const agent={verify:{enabled:false},checkpoint:async()=>{checkpoints.push(messages.length);},...extras};
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'termux-long-turn-'));
  const result=await turn(model,messages,{closed:false,question:(_q,cb)=>cb('y')},root,
    async()=>responses[count++]||reply('done'),{},agent);
  return {result,count,checkpoints,messages};
}
test('task tool delegates through injected sub-agent and checkpoints result',async()=>{
  const messages=[{role:'system',content:'sys'},{role:'user',content:'Delegate research to a subagent'}];
  let invoked=0;
  const r=await run(messages,[reply('',[call('task',{prompt:'Inspect API docs'})]),reply('Completed delegation.')],{
    spawn:async prompt=>{invoked++;assert.equal(prompt,'Inspect API docs');return 'Inspected docs';}
  });
  assert.equal(invoked,1);
  assert.equal(r.result,'Completed delegation.');
  assert.ok(r.checkpoints.length>=1);
  assert.ok(messages.some(m=>m.role==='tool'&&m.content.includes('Inspected docs')));
});
test('MCP tool uses injected servers instead of an undefined outer variable',async()=>{
  const messages=[{role:'system',content:'sys'},{role:'user',content:'Check remote server'}];
  const servers=[{name:'demo'}];
  const r=await run(messages,[reply('',[call('mcp__demo__lookup',{id:'a'})]),reply('Lookup completed.')],{
    mcpServers:servers,mcpRunner:async (received,name,args)=>{
      assert.equal(received,servers);assert.equal(name,'mcp__demo__lookup');assert.equal(args.id,'a');return 'Result from MCP';
    }
  });
  assert.equal(r.result,'Lookup completed.');
  assert.ok(messages.some(m=>m.role==='tool'&&m.content.includes('Result from MCP')));
});
test('coding task does not stop at a plan when no tools have run',async()=>{
  const messages=[{role:'system',content:'sys'},{role:'user',content:'Build a multi-file project'}];
  const names=[];
  const metrics={};
  const r=await run(messages,[
    reply('I will write the files now.'),
    reply('',[call('project_map',{})]),
    reply('',[call('write_file',{path:'index.js',content:'ok'},'call-2')]),
    reply('Implemented the files.')
  ],{
    metrics,
    toolRunner:async(name)=>{names.push(name);return name==='write_file'?'Wrote 1 lines to index.js.':'index.js\\npackage.json';}
  });
  assert.equal(r.result,'Implemented the files.');
  assert.equal(metrics.verification,'not_run');
  assert.equal(metrics.stopReason,'unverified_changes');
  assert.deepEqual(names,['project_map','write_file']);
  assert.ok(messages.some(m=>m.role==='user'&&/did not do it|\[Task completion check\]/.test(String(m.content))));
  assert.ok(r.checkpoints.length>=3);
});
test('repeated promises with no tool calls do not falsely report implementation success',async()=>{
  const messages=[{role:'system',content:'sys'},{role:'user',content:'Fix the repository code'}];
  const r=await run(messages,[reply('I will fix this.'),reply('Working on it.'),reply('Done.')]);
  assert.equal(r.result,null);
  // The first promise earns a nudge, the claim-only ending earns one
  // firmer no-change retry, then the turn fails instead of reporting
  // success. (Was 4 before the retry; the retry is the point of the fix.)
  assert.equal(r.count,5);
});

test('diagnostics distinguish actual calls from budget and count returned results', async () => {
  const metrics = {};
  const r = await run([{role:'system',content:'sys'},{role:'user',content:'List workspace'}],
    [reply('',[call('list_dir',{})]),reply('Listed.')],
    {metrics, toolRunner:async()=> 'README.md'});
  assert.equal(r.result,'Listed.');
  // Full-report recording rides on metrics now: prompt, steps, routes.
  // Large-write seams ride too: per-file lines and routes used.
  const {reportStartedAt,reportPath,runErrors,runId,phaseTiming,root,...rest}=metrics;
  assert.equal(typeof root,'string');
  assert.equal(typeof phaseTiming?.phaseMs?.toolMs, 'number');
  assert.equal(typeof phaseTiming?.routeMs, 'object');
  assert.equal(typeof reportStartedAt,'number');
  assert.match(reportPath,/last-report\.md$/);
  assert.equal(runErrors.total,0);
  assert.equal(runErrors.fixed,0);
  assert.equal(runErrors.unresolved,0);
  assert.match(runId,/^run-/);
  assert.deepEqual(rest,{completionCalls:2,toolResults:1,verification:'not_run',stopReason:'model_answer',summaryFiles:[],summaryChecks:[],summaryPlan:[],summaryPrinted:true,observedCheck:null,reportSteps:[{tool:'list_dir',target:'.',ok:true,result:'ok · README.md'}],reportRoutes:[{route:'mock/test',status:'used',reason:'',count:2}],reportSideWork:[],reportPrompt:'List workspace',pathMisses:[],pathMissCount:0,argRepairs:[],searchGap:null,taskGoal:'List workspace',deliverables:[],plainChat:false,drift:{reanchors:0,sideWork:[],total:0,todoChurn:0,neutralStreak:1},fileLines:{},routesUsed:[]});
});
test('empty replies do not count as successful answers', async () => {
  const metrics = {};
  const r = await run([{role:'system',content:'sys'},{role:'user',content:'hello'}],[reply(''),reply('')],{metrics});
  assert.equal(r.result,null);
  assert.equal(metrics.stopReason,'empty_answer');
  assert.equal(metrics.completionCalls,2); // one re-ask, then it ends
});

test('shell exit status is not presented as task verification', async (t) => {
  const output = [];
  t.mock.method(console, 'log', (...args) => output.push(args.join(' ')));
  for (const [command, response, expected] of [
    ['echo "message only"', 'exit 0\nmessage only', 'Command succeeded (exit 0).'],
    ['false', 'exit 1\n', 'Command failed (exit 1).'],
    ['pwd', 'Declined by the user.', 'No exit status reported for that command.'],
  ]) {
    const metrics = {};
    await run([{role:'system',content:'sys'},{role:'user',content:'Check shell status'}],
      [reply('',[call('bash',{command})]),reply('Shell result received.')],
      {metrics,toolRunner:async()=>response});
    assert.ok(output.some(line=>line.includes(expected)), expected);
    assert.ok(!output.some(line => line.includes('Not task verification.')));
    assert.equal(metrics.verification,'not_run');
    assert.equal(metrics.observedCheck,null);
  }
});

test('provider failure checkpoints an interrupted turn without claiming completion', async (t) => {
  const logs = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termux-provider-checkpoint-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const messages = [{role:'system',content:'sys'},{role:'user',content:'List workspace'}];
  const metrics = {};
  const saves = [];
  let attempts = 0;
  const result = await turn(model,messages,{closed:false,question:(_q,cb)=>cb('y')},root,
    async () => {
      if (++attempts === 1) return reply('',[call('list_dir',{})]);
      throw new Error('Provider timed out');
    },{},{
      verify:{enabled:false},metrics,
      toolRunner:async()=> 'README.md',
      checkpoint:async()=>saves.push(messages.length)
    });
  assert.equal(result,null);
  assert.equal(metrics.stopReason,'provider_error');
  assert.equal(metrics.verification,'not_run');
  assert.equal(metrics.toolResults,1);
  assert.equal(attempts,2);
  assert.equal(saves.length,2);
  assert.ok(messages.some(m=>m.role==='tool'&&m.content.includes('README.md')));
  assert.ok(logs.some(line=>line.includes('Task interrupted by a provider failure')));
  assert.ok(logs.some(line=>line.includes('I saved the work')));
  const onDisk = JSON.parse(await fs.readFile(checkpointPath(root), 'utf8'));
  assert.equal(onDisk.stopReason, 'provider_error');
});

test('first provider failure attempts checkpoint even if saving fails', async (t) => {
  const logs = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termux-provider-checkpoint-blocked-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, '.termux-code'), 'not a directory');
  const metrics = {};
  let saves = 0;
  const result = await turn(model,[{role:'system',content:'sys'},{role:'user',content:'List workspace'}],
    {closed:false},root,async()=>{throw new Error('Provider timed out');},{},{
      metrics,checkpoint:async()=>{saves++;throw new Error('Disk full');}
    });
  assert.equal(result,null);
  assert.equal(saves,1);
  assert.equal(metrics.stopReason,'provider_error');
  assert.equal(metrics.toolResults,0);
  assert.ok(logs.some(line=>line.includes('Checkpoint failed')));
  assert.ok(logs.some(line=>line.includes('I could not save the work')));
  assert.ok(!logs.some(line=>line.includes('I saved the work')));
});

test('inspection alone does not report completed local implementation', async () => {
  const metrics = {};
  const r = await run([{role:'system',content:'sys'},{role:'user',content:'Fix the local project files'}], [
    reply('', [call('list_dir', {})]), reply('Done.'), reply('Done.'), reply('Done.')
  ], {metrics, toolRunner:async()=> 'README.md'});
  assert.equal(r.result, null);
  assert.equal(metrics.stopReason, 'no_change_evidence');
  assert.equal(metrics.toolResults, 1);
});

test('declined local edit is reported as blocked and not retried', async () => {
  const metrics = {};
  const r = await run([{role:'system',content:'sys'},{role:'user',content:'Fix the local project files'}], [
    reply('', [call('write_file', {path:'a.js',content:'x'})]), reply('Done.')
  ], {metrics, toolRunner:async()=> 'Declined by the user.'});
  assert.equal(r.result, null);
  assert.equal(metrics.stopReason, 'task_blocked');
  assert.equal(metrics.toolResults, 1);
  assert.equal(r.count, 2);
});


test('stateless one-shot neither consumes nor overwrites another task checkpoint', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termux-stateless-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const prompt = 'Continue';
  const saved = checkpointSnapshot({ coding: true, inspected: true }, {
    prompt: 'Fix the local markdown parser', stopReason: 'provider_error', sessionId: 'named-task'
  });
  await writeTaskCheckpoint(root, saved);
  const original = await fs.readFile(checkpointPath(root, 'named-task'), 'utf8');
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }];
  const logs = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  const agent = { statelessOneShot: true, metrics: {} };
  await turn(model, messages, {closed:false}, root, async () => {
    assert.equal(messages.length, 2, 'should not inject another session’s recovery note');
    throw new Error('Provider unavailable');
  }, {}, agent);
  assert.equal(agent.metrics.stopReason, 'provider_error');
  assert.equal(await fs.readFile(checkpointPath(root, 'named-task'), 'utf8'), original);
  await assert.rejects(fs.access(checkpointPath(root)), { code: 'ENOENT' });
  assert.ok(!logs.some(line => line.includes('[recovery]')));
  const cli = await fs.readFile(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
  assert.match(cli, /statelessOneShot: !session\.meta\.id/);
  assert.match(cli, /statelessOneShot: oneShot && !session\.meta\.id/);
});

test('result labels describe observed verification rather than reply or shell success', () => {
  const passed = turnOutcome({stopReason:'verified_answer', verification:'passed', toolResults:3, summaryChecks:[{command:'npm test', status:'passed'}]});
  assert.equal(passed.status, 'verified');
  assert.match(outcomeLine(passed), /Project checks passed.*3 tool results/);
  assert.equal(turnOutcome({stopReason:'verified_answer', observedCheck:'passed'}).status, 'unverified');
  // audit448: verified_answer + verification string alone is unverified.
  assert.equal(turnOutcome({stopReason:'verified_answer', verification:'passed', toolResults:3}).status, 'unverified');
  // audit501: lane + verification string alone is self-attested.
  assert.equal(turnOutcome({stopReason:'verified_answer', verification:'passed', deterministicLane:'cc-script'}).status, 'unverified');
  assert.equal(turnOutcome({stopReason:'verified_answer', verification:'passed', deterministicLane:'cc-script', summaryChecks:[{command:'npm test', status:'passed'}]}).status, 'verified');
  assert.equal(turnOutcome({stopReason:'unverified_changes', observedCheck:'passed'}).status, 'unverified');
  assert.equal(turnOutcome({stopReason:'verification_failed', toolResults:4}).status, 'blocked');
  const failure = turnOutcome({stopReason:'provider_error', toolResults:1});
  assert.equal(failure.status, 'interrupted');
  assert.match(outcomeLine(failure), /Model provider failed.*1 tool result recorded/);
  assert.equal(turnOutcome({stopReason:'tool_protocol_error', toolResults:2}).status, 'interrupted');
  assert.equal(outcomeLine(turnOutcome({stopReason:'model_answer'})), '');
});


test('provider diagnostics do not clip the Horde shared-queue explanation', async (t) => {
  const logs = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  await turn(model, [{ role: 'user', content: 'Read a local README' }], { closed: false }, null,
    async () => { throw new FailoverError('Horde unavailable', [
      { provider: 'horde', modelId: 'first', error: 'queue timeout', ok: false },
      { provider: 'horde', modelId: 'second', error: 'skipped', skipped: true, ok: false },
    ]); }, {}, { verify: { enabled: false } });
  const box = logs.find(line => line.includes('no provider answered'));
  assert.ok(box);
  assert.match(box, /Horde queue timed out/);
  assert.match(box, /Skipped 1 other Horde model/);
  assert.match(box, /same queue/);
});

test('invalid tool reply reports a saved checkpoint without dispatching the request', async (t) => {
  const logs = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termux-invalid-request-status-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const metrics = {};
  let runCount = 0;
  const result = await turn(model, [{ role: 'user', content: 'Read a local README' }], { closed: false }, root,
    async () => ({ ...reply(), textProtocolErrors: ['not a valid request'] }), {},
    { metrics, verify: { enabled: false }, toolRunner: async () => { runCount++; } });
  assert.equal(result, null);
  assert.equal(runCount, 0);
  assert.equal(metrics.stopReason, 'tool_protocol_error');
  assert.equal(JSON.parse(await fs.readFile(checkpointPath(root), 'utf8')).stopReason, 'tool_protocol_error');
  assert.ok(logs.some(line => line.includes('I saved the work')));
});

test('stateless one-shot with real progress saves its own unsaved checkpoint', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termux-stateless-progress-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const logs = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Fix the local markdown parser' }];
  const metrics = {};
  let calls = 0;
  const result = await turn(model, messages, { closed: false, question: (_q, cb) => cb('y') }, root,
    async () => {
      calls += 1;
      if (calls === 1) return reply('', [call('write_file', { path: 'a.js', content: 'export const a = 1;\n' }, 'call-1')]);
      throw new Error('Provider unavailable');
    }, {},
    {
      metrics, verify: { enabled: false }, statelessOneShot: true, oneShot: true,
      toolRunner: async (name) => (name === 'write_file' ? 'Wrote 1 lines to a.js.' : 'ok'),
      checkpoint: async () => {},
    });
  assert.equal(result, null);
  assert.equal(metrics.stopReason, 'provider_error');
  const record = await readTaskCheckpoint(root);
  assert.ok(record, 'an unsaved checkpoint was written');
  assert.equal(record.prompt, 'Fix the local markdown parser');
  assert.equal(record.changed, true);
  assert.equal(record.stopReason, 'provider_error');
  assert.ok(logs.some((line) => line.includes('Re-run the same prompt in this workspace to pick up from it.')),
    'the recovery line names the re-run, not a session that no longer exists');
});

test('stateless one-shot with no progress writes no checkpoint', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termux-stateless-empty-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const logs = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'What does this repo do?' }];
  const metrics = {};
  const result = await turn(model, messages, { closed: false, question: (_q, cb) => cb('y') }, root,
    async () => { throw new Error('Provider unavailable'); }, {},
    { metrics, verify: { enabled: false }, statelessOneShot: true, oneShot: true, checkpoint: async () => {} });
  assert.equal(result, null);
  assert.equal(metrics.stopReason, 'provider_error');
  await assert.rejects(fs.access(checkpointPath(root)), { code: 'ENOENT' });
  assert.ok(!logs.some((line) => line.includes('I saved the work')));
});

test('a later stateless run with the same prompt resumes the unsaved checkpoint', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termux-stateless-resume-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const logs = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  const saved = checkpointSnapshot({ coding: true, inspected: true, changed: true }, {
    prompt: 'Fix the local markdown parser', stopReason: 'provider_error', sessionId: null,
  });
  await writeTaskCheckpoint(root, saved);
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Fix the local markdown parser' }];
  const metrics = {};
  let calls = 0;
  const result = await turn(model, messages, { closed: false, question: (_q, cb) => cb('y') }, root,
    async () => {
      calls += 1;
      assert.ok(messages.some((m) => m.role === 'user' && String(m.content).includes('[Recovered task checkpoint]')),
        'the recovery note rides into the resumed turn');
      if (calls === 1) return reply('', [call('write_file', { path: 'a.js', content: 'export const a = 1;\n' }, 'call-1')]);
      return reply('done');
    }, {},
    {
      metrics, statelessOneShot: true, oneShot: true,
      // A resumed coding run only concludes on a passing check, so the
      // resumed turn gets a verify command that passes via the stubbed
      // runner; the approval prompt is answered 'y' by the rl stub.
      verify: { enabled: true, command: 'npm test' },
      verifyRunner: async () => 'exit 0\n4 passed',
      toolRunner: async (name) => (name === 'write_file' ? 'Wrote 1 lines to a.js.' : 'ok'),
      checkpoint: async () => {},
    });
  assert.equal(result, 'done');
  assert.ok(logs.some((line) => line.includes('[recovery] Found an unfinished task checkpoint')));
  await assert.rejects(fs.access(checkpointPath(root)), { code: 'ENOENT' }, 'a concluded resume clears its checkpoint');
});

test('a fresh stateless run that concludes verified leaves no checkpoint behind', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termux-stateless-concluded-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const logs = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Fix the local markdown parser' }];
  const metrics = {};
  let calls = 0;
  const result = await turn(model, messages, { closed: false, question: (_q, cb) => cb('y') }, root,
    async () => {
      calls += 1;
      // The todo_writes change the plan, so the run saves a checkpoint
      // mid-run; the write then gives it real progress, the todos get
      // marked done, and the verify step passes, so the run concludes
      // verified. The tool runner is NOT stubbed here: todo_write must
      // really run, or todoItems/planSteps stay empty and no checkpoint
      // is ever saved.
      if (calls === 1) return reply('', [call('todo_write', { items: [
        { content: 'Fix the parser', status: 'in_progress' },
        { content: 'Run the tests', status: 'pending' },
      ] }, 'call-1')]);
      if (calls === 2) return reply('', [call('write_file', { path: 'a.js', content: 'export const a = 1;\n' }, 'call-2')]);
      if (calls === 3) return reply('', [call('todo_write', { items: [
        { content: 'Fix the parser', status: 'completed' },
        { content: 'Run the tests', status: 'completed' },
      ] }, 'call-3')]);
      return reply('done');
    }, {},
    {
      metrics, statelessOneShot: true, oneShot: true,
      // The todo_write saves a checkpoint mid-run (the plan is recorded
      // immediately so a killed process still leaves it behind); the run
      // then concludes on the passing verify step.
      verify: { enabled: true, command: 'npm test' },
      verifyRunner: async () => 'exit 0\n4 passed',
      checkpoint: async () => {},
    });
  assert.equal(result, 'done');
  assert.equal(metrics.stopReason, 'verified_answer');
  await assert.rejects(fs.access(checkpointPath(root)), { code: 'ENOENT' },
    'a concluded fresh run clears the checkpoint it saved mid-finish, so a later related prompt does not resume a finished task');
});

test('a stateless run about other work parks, never destroys, an earlier unsaved checkpoint', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termux-stateless-stale-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const logs = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  const saved = checkpointSnapshot({ coding: true, inspected: true }, {
    prompt: 'Fix the local markdown parser', stopReason: 'provider_error', sessionId: null,
  });
  await writeTaskCheckpoint(root, saved);
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Write a haiku about rain' }];
  const metrics = {};
  const result = await turn(model, messages, { closed: false, question: (_q, cb) => cb('y') }, root,
    async () => {
      assert.ok(!messages.some((m) => m.role === 'user' && String(m.content).includes('[Recovered task checkpoint]')));
      return reply('done');
    }, {},
    { metrics, verify: { enabled: false }, statelessOneShot: true, oneShot: true, checkpoint: async () => {} });
  assert.equal(result, 'done');
  assert.ok((await listOpenCheckpoints(root)).some((r) => r.prompt.includes('markdown parser')), 'parked in hash slot: unfinished work is never silently destroyed');
});

test('one-shot with a named session names the --resume command in the recovery line', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termux-oneshot-resume-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const logs = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Fix the local markdown parser' }];
  const metrics = {};
  let calls = 0;
  const result = await turn(model, messages, { closed: false, question: (_q, cb) => cb('y') }, root,
    async () => {
      calls += 1;
      if (calls === 1) return reply('', [call('write_file', { path: 'a.js', content: 'export const a = 1;\n' }, 'call-1')]);
      throw new Error('Provider unavailable');
    }, {},
    {
      metrics, verify: { enabled: false }, sessionId: 'sess-1', oneShot: true, statelessOneShot: false,
      toolRunner: async (name) => (name === 'write_file' ? 'Wrote 1 lines to a.js.' : 'ok'),
      checkpoint: async () => {},
    });
  assert.equal(result, null);
  assert.equal(metrics.stopReason, 'provider_error');
  const record = await readTaskCheckpoint(root, 'sess-1');
  assert.ok(record, 'the named session checkpoint was written');
  assert.ok(logs.some((line) => line.includes('termux-code --resume sess-1 -p "continue"')),
    'the recovery line names the exact resume command');
});
