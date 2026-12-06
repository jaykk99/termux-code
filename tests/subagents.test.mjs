/**
 * Named sub-agent construction: a fresh context, the agent's instructions,
 * its tool allowlist and its model. No model is called here; turn-level
 * allowlist enforcement is covered in parity-integration.test.mjs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildSubagentRun, resolveAgentModel, DEFAULT_SUBAGENT_NOTE } from '../lib/subagents.mjs';

const agent = {
  name: 'reviewer',
  description: 'Reviews a diff',
  tools: ['read_file', 'grep'],
  model: 'small-fast',
  body: 'Review the diff and list real defects only.',
  scope: 'project',
};

test('a named subagent gets only its system prompt and one job, never parent history', () => {
  const run = buildSubagentRun({
    baseSystem: 'BASE',
    agentDef: agent,
    prompt: 'Review src/app.js',
    context: 'the diff is uncommitted',
  });
  assert.equal(run.messages.length, 2);
  assert.equal(run.messages[0].role, 'system');
  assert.equal(run.messages[1].role, 'user');
  assert.match(run.messages[0].content, /^BASE/);
  assert.match(run.messages[0].content, /Review the diff and list real defects only\./);
  assert.match(run.messages[0].content, /You are the "reviewer" sub-agent/);
  assert.equal(run.messages[1].content, 'Review src/app.js\n\n[context]\nthe diff is uncommitted');
  assert.deepEqual(run.allowedTools, ['read_file', 'grep']);
  assert.equal(run.agentName, 'reviewer');
  assert.equal(run.model, null); // model comes from resolveAgentModel
});

test('an unnamed subagent keeps the generic contract and an unrestricted allowlist', () => {
  const run = buildSubagentRun({ baseSystem: 'BASE', prompt: 'Find the tests' });
  assert.equal(run.messages.length, 2);
  assert.equal(run.allowedTools, null);
  assert.equal(run.agentName, null);
  assert.match(run.messages[0].content, /## Sub-agent/);
  assert.equal(run.messages[1].content, 'Find the tests');
  assert.equal(DEFAULT_SUBAGENT_NOTE.slice(0, 16), run.messages[0].content.slice(4, 20));
});

test('an empty tool list stays empty (deny all), it is not treated as unrestricted', () => {
  const run = buildSubagentRun({ baseSystem: 'B', agentDef: { ...agent, tools: [] }, prompt: 'p' });
  assert.deepEqual(run.allowedTools, []);
});

test('resolveAgentModel matches exact id, label, then a case-insensitive substring', () => {
  const models = [
    { id: 'big-model', label: 'Big', provider: 'p' },
    { id: 'small-fast', label: 'Small Fast', provider: 'p' },
  ];
  assert.equal(resolveAgentModel('small-fast', models, models[0]).id, 'small-fast');
  assert.equal(resolveAgentModel('Small Fast', models, models[0]).id, 'small-fast');
  assert.equal(resolveAgentModel('FAST', models, models[0]).id, 'small-fast');
  assert.equal(resolveAgentModel('nope', models, models[0]).id, 'big-model');
  assert.equal(resolveAgentModel('', models, models[0]).id, 'big-model');
  assert.equal(resolveAgentModel('small-fast', [], models[0]).id, 'big-model');
});
