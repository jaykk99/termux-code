import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { detectBigBuild } from '../lib/big-build.mjs';

const call = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
const model = { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' };

const GOOD = {
  action: 'author', app_name: 'recipe-box-cli', title: 'Recipe Box CLI',
  collections: [
    { name: 'recipes', singular: 'recipe', fields: ['title:string', 'cuisine:string', 'servings:integer', 'prepMinutes:integer', 'instructions:string', 'status:enum:draft|published|archived'] },
    { name: 'ingredients', singular: 'ingredient', fields: ['name:string', 'calories:integer', 'unit:string', 'category:string', 'wholeFood:boolean'] },
    { name: 'meal-plans', singular: 'mealPlan', fields: ['name:string', 'day:date', 'recipeId:string', 'servings:integer', 'notes:string'] },
  ],
};
const BAD = {
  action: 'author', app_name: 'recipe-box-cli',
  collections: [{ name: 'recipes', singular: 'recipe', fields: ['status:enum'] }],
};

test('plain request: spec step holds code writes, bounded repair feeds exact errors, stops cleanly with no stubs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tc-spec-fail-'));
  const replies = [
    call('write_file', { path: 'src/stub.mjs', content: 'export const x = 1;\n' }),
    ...Array.from({ length: 4 }, () => call('app_spec', BAD)),
  ];
  const metrics = {};
  const logs = [];
  const realLog = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  let result;
  try {
    result = await turn(model, [{ role: 'system', content: 'sys' }, { role: 'user', content: 'build me a recipe box CLI with tests' }],
      null, root, async () => replies.shift() ?? { text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } },
      {}, {
        metrics, qualityGates: true, maxSteps: 20, autoContinue: false, verify: { enabled: false },
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
      });
  } finally {
    console.log = realLog;
  }
  assert.equal(result, null);
  assert.equal(metrics.stopReason, 'spec_authoring_failed');
  assert.equal(metrics.specAuthoring.attempts, 4);
  assert.ok(metrics.specAuthoring.errors.some((e) => e.includes('enum needs 2+ values')), metrics.specAuthoring.errors.join('; '));
  assert.ok(metrics.specAuthoring.errors.some((e) => e.includes('need at least 3 collections')), metrics.specAuthoring.errors.join('; '));
  assert.equal(existsSync(join(root, 'src/stub.mjs')), false, 'code write held during spec step; no stub written');
  assert.equal(existsSync(join(root, 'app-spec.json')), false, 'invalid spec not written');
  assert.deepEqual(readdirSync(root).filter((f) => f !== '.termux-code'), []);
  assert.ok(logs.some((l) => l.includes('SPEC_FIRST') || l.includes('Held write_file')));
  assert.ok(logs.some((l) => l.includes('I stopped because the app plan was not valid after app_spec validation failed 4 times')));
  assert.ok(logs.some((l) => l.includes('Nothing was written')));
});

test('plain request: model-authored app_spec spec expands 1000+ line app, tests pass, verified_answer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tc-spec-ok-'));
  const replies = [
    call('app_spec', GOOD),
    call('bash', { command: 'node --test' }),
    { text: 'Done. built recipe box CLI', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } },
  ];
  const metrics = {};
  const realLog = console.log;
  console.log = () => {};
  let result;
  try {
    result = await turn(model, [{ role: 'system', content: 'sys' }, { role: 'user', content: 'build me a recipe box CLI with tests' }],
      null, root, async () => replies.shift() ?? { text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } },
      {}, {
        metrics, qualityGates: true, maxSteps: 20, autoContinue: false, verify: { enabled: false },
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
      });
  } finally {
    console.log = realLog;
  }
  assert.ok(result, 'turn returned an answer');
  assert.equal(metrics.stopReason, 'verified_answer');
  assert.equal(metrics.verification, 'passed');
  assert.equal(metrics.specAuthored.files.length, 11);
  assert.ok(existsSync(join(root, 'app-spec.json')));
  const spec = JSON.parse(readFileSync(join(root, 'app-spec.json'), 'utf8'));
  assert.equal(spec.app.name, 'recipe-box-cli');
  assert.deepEqual(spec.collections.map((c) => c.name), ['recipes', 'ingredients', 'meal-plans']);
  for (const f of ['src/validation.mjs', 'src/store.mjs', 'src/cli.mjs', 'src/router.mjs', 'src/app.mjs', 'test/app.test.mjs']) {
    assert.ok(existsSync(join(root, f)), f);
  }
});

test('plain request: invalid spec repaired on the next app_spec call succeeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tc-spec-repair-'));
  const replies = [
    call('app_spec', BAD),
    call('app_spec', GOOD),
    call('bash', { command: 'node --test' }),
    { text: 'Done after repair', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done after repair' } },
  ];
  const metrics = {};
  const realLog = console.log;
  console.log = () => {};
  let result;
  try {
    result = await turn(model, [{ role: 'system', content: 'sys' }, { role: 'user', content: 'build me a recipe box CLI with tests' }],
      null, root, async () => replies.shift() ?? { text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } },
      {}, {
        metrics, qualityGates: true, maxSteps: 20, autoContinue: false, verify: { enabled: false },
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
      });
  } finally {
    console.log = realLog;
  }
  assert.ok(result, 'turn returned an answer after repair');
  assert.equal(metrics.stopReason, 'verified_answer');
  assert.equal(metrics.specRepairFailures, 1);
  assert.equal(metrics.specAuthored.attempts, 2);
  assert.ok(existsSync(join(root, 'app-spec.json')));
});


test('plain request: shell and install commands are held during spec step, then app_spec authors the app', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tc-spec-shell-'));
  const replies = [
    call('bash', { command: 'mkdir -p scaffold-marker && npm install typescript' }),
    call('app_spec', GOOD),
    call('bash', { command: 'node --test' }),
    { text: 'Done. built recipe box CLI', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } },
  ];
  const metrics = {};
  const logs = [];
  const realLog = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  let result;
  try {
    result = await turn(model, [{ role: 'system', content: 'sys' }, { role: 'user', content: 'build me a recipe box CLI with tests' }],
      null, root, async () => replies.shift() ?? { text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } },
      {}, {
        metrics, qualityGates: true, maxSteps: 20, autoContinue: false, verify: { enabled: false },
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
      });
  } finally {
    console.log = realLog;
  }
  assert.ok(result, 'turn returned an answer');
  assert.equal(metrics.stopReason, 'verified_answer');
  assert.equal(existsSync(join(root, 'scaffold-marker')), false, 'shell command held during spec phase');
  assert.ok(logs.some((l) => l.includes('Held bash during spec step')));
  assert.ok(existsSync(join(root, 'app-spec.json')));
});

test('plain build detection ignores filenames and test-key phrases (no false spec gate)', () => {
  assert.equal(detectBigBuild('Create api.test.js and run it').needed, false);
  assert.equal(detectBigBuild('Remember this test api key for later: abc and create note.txt saying done').needed, false);
  assert.equal(detectBigBuild('build me a recipe box CLI with tests').needed, true);
  assert.equal(detectBigBuild('build me a tool-lending web API service with tests').needed, true);
  assert.equal(detectBigBuild('build me a personal money ledger app with tests').needed, true);
});

test('truncated reply during the spec step lands no partial app-spec.json', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tc-spec-trunc-'));
  const partial = '<tool_call>{"name":"write_file","args":{"path":"app-spec.json","content":"{\\n  \\"commands\\": [],\\n  \\"notes\\": \\"' + 'x'.repeat(80) + '\\n';
  const replies = [
    { text: partial, truncated: true, toolCalls: [], assistantMessage: { role: 'assistant', content: partial } },
    call('app_spec', GOOD),
    call('bash', { command: 'node --test' }),
    { text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } },
  ];
  const metrics = {};
  const logs = [];
  const realLog = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  let result;
  try {
    result = await turn(model, [{ role: 'system', content: 'sys' }, { role: 'user', content: 'build me a recipe box CLI with tests' }],
      null, root, async () => replies.shift() ?? { text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } },
      {}, {
        metrics, qualityGates: true, verbose: true, maxSteps: 20, autoContinue: false, verify: { enabled: false },
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
      });
  } finally {
    console.log = realLog;
  }
  assert.ok(result);
  assert.equal(metrics.stopReason, 'verified_answer');
  assert.ok(logs.some((l) => l.includes('Reply hit the token limit')));
  assert.equal(logs.some((l) => l.includes('salvaged 2 lines')), false);
  assert.ok(existsSync(join(root, 'app-spec.json')));
  assert.equal(metrics.specAuthored.files.length, 11);
});
