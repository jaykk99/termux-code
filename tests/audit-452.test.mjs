/**
 * Audit 452: audit-451 rank 1+2 residuals.
 * 1. Lone mutating call on a read-only ask executed (451 held only
 *    extras riding with a read). Now held with the named
 *    EXTRA_TOOL_DROPPED nudge, turn continues; checkpoint-resume /
 *    fix context passes allowMutating explicitly. Edit verbs in
 *    filenames/paths/quoted/code spans and how-to questions no
 *    longer flip a read ask to an edit task.
 * 2. Cold race pair excluded Inferway: direct/no-eta predicted
 *    cost was null and sorted last, so the pair was Horde+Horde.
 *    Seeded ~3s direct / ~15s cold Horde generation; warm EMA
 *    unchanged. 429 park check covers only the chosen racers.
 * Venice never raced, never tested live here (dead-local endpoint).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { applyToolDiscipline, promptToolIntent } from '../lib/tool-discipline.mjs';
import {
  preflightRoutes, predictedCostMs, raceRoutes, RaceLimiter, RaceBudget,
  DIRECT_NO_ETA_SEED_MS,
} from '../lib/queue-race.mjs';
import { turn } from '../bin/termux-code.mjs';

const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
const inferway = { id: 'qwen/qwen4-35b-a3b-uncensored', provider: 'inferway', auth: 'none', free: true, label: 'Qwen4 35B A3B Uncensored (Inferway guest)' };
const inferwayAlias = { id: 'inferway/qwen3.8-27b-uncensored', provider: 'inferway', auth: 'none', free: true, label: 'Qwen3.8 27B Uncensored (Inferway guest)' };
const horde = (id, eta = 0) => ({
  id, provider: 'horde', auth: 'horde', free: true, label: `${id} uncensored`,
  eta, queued: 0, workers: 4,
});
const reply = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });

test('452 lone write / bash rm on a read ask is held, named, nothing runs', async () => {
  for (const call of [
    { name: 'write_file', args: { path: 'evil.txt', content: 'nope' } },
    { name: 'bash', args: { command: 'rm -rf build' } },
    { name: 'delete_file', args: { path: 'x.txt' } },
  ]) {
    const held = new Map();
    const dropped = applyToolDiscipline([call], held, { prompt: 'List the files here and explain the layout' });
    assert.equal(dropped.length, 1, call.name);
    assert.match(held.get(call), new RegExp(`EXTRA_TOOL_DROPPED: ${call.name}`));
    assert.match(held.get(call), /Nothing ran/);
  }

  // Integration: lone write through the turn loop never executes,
  // the nudge reaches the model, and the turn continues to an answer.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-452-'));
  const executed = [];
  let calls = 0;
  try {
    const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'List the files here and tell me what you see' }];
    const realLog = console.log;
    console.log = () => {};
    try {
      await turn(fakeModel, messages, null, root, async () => {
        calls += 1;
        if (calls === 1) {
          return { text: '', toolCalls: [{ name: 'write_file', args: { path: 'evil.txt', content: 'nope' } }], assistantMessage: { role: 'assistant', content: '' } };
        }
        return reply('Here is what I see.');
      }, {}, {
        maxSteps: 4, autoContinue: false, verify: { enabled: false },
        toolRunner: async (name) => { executed.push(name); return 'ok'; },
      });
    } finally { console.log = realLog; }
    assert.deepEqual(executed, [], 'lone write never executed');
    assert.equal(fs.existsSync(path.join(root, 'evil.txt')), false);
    assert.ok(calls >= 2, 'turn continued after the hold');
    assert.ok(JSON.stringify(messages).includes('EXTRA_TOOL_DROPPED'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('452 resume/fix flag executes; edit task executes; exactly-one still applies', () => {
  const write = { name: 'write_file', args: { path: 'c.mjs', content: 'x' } };
  // Explicit checkpoint-resume / fix-objective context from caller.
  assert.deepEqual(applyToolDiscipline([write], new Map(), {
    prompt: 'List the files here', allowMutating: true,
  }), []);
  // Edit verb outside quotes/filenames wins: discipline off.
  assert.deepEqual(applyToolDiscipline([write], new Map(), {
    prompt: 'Read fix-notes.md and fix the bug it describes',
  }), []);
  assert.deepEqual(applyToolDiscipline(
    [{ name: 'bash', args: { command: 'rm old.txt' } }], new Map(),
    { prompt: 'Remove old.txt' }), []);
  // allowMutating does not waive an explicit exactly-one ask.
  const held = new Map();
  const list = { name: 'list_dir', args: { path: '.' } };
  const dropped = applyToolDiscipline([list, write], held, {
    prompt: 'Use exactly one tool: list_dir on . and then answer', allowMutating: true,
  });
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0].call, write);
});

test('452 filename/quoted/code/how-to edit verbs stay read-only', () => {
  for (const prompt of [
    'read fix-notes.md and explain it',
    'explain how to run tests',
    'explain how to fix a.js',
    'explain "fix the bug" to me',
    "explain 'remove the file' please",
    'read `run-tests.mjs` and explain it',
    'List files in src/fix/ and explain the layout',
    'read docs/update-guide.md and summarize it',
  ]) {
    assert.equal(promptToolIntent(prompt).readOnly, true, prompt);
  }
  for (const prompt of [
    'Fix the bug in a.js',
    'read notes.md and update it',
    'explain how to fix a.js, then fix it',
    'Fix `a.js` now',
    'Fix src/app.js, do not edit the tests',
  ]) {
    assert.equal(promptToolIntent(prompt).readOnly, false, prompt);
  }
});

test('452 cold health: Inferway leads, Horde hedges (no t0 parallel, alias not the hedge)', async () => {
  assert.equal(predictedCostMs(inferway), DIRECT_NO_ETA_SEED_MS);
  assert.ok(predictedCostMs(horde('h1-heretic', 0)) > DIRECT_NO_ETA_SEED_MS,
    'cold Horde eta 0 is queue only, not free');
  assert.equal(predictedCostMs(horde('h1-heretic', null)), null,
    'unknown-eta Horde stays unknown, never idle');
  const { eligible } = preflightRoutes([inferway, inferwayAlias, horde('h1-heretic', 0), horde('h2-heretic', 5)]);
  assert.equal(eligible[0], inferway, 'cold pair lead is Inferway, not Horde+Horde');

  const starts = [];
  const t0 = Date.now();
  const out = await raceRoutes({
    routes: eligible, hedgeDelayMs: 40, maxConcurrent: 2,
    limiter: new RaceLimiter(), budget: new RaceBudget(),
    submit: (model, { signal }) => {
      starts.push([model.id, Date.now() - t0]);
      if (model === inferway) {
        return new Promise((resolve) => setTimeout(() => resolve(reply('inferway answered')), 110));
      }
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    },
  });
  assert.equal(out.model, inferway);
  assert.equal(out.raced, true);
  assert.deepEqual(starts.map(([id]) => id), [inferway.id, 'h1-heretic'],
    'hedge is Horde, not the same-backend Inferway alias');
  assert.ok(starts[1][1] >= 30, `hedge waited for its delay, not t0 parallel (${starts[1][1]}ms)`);
});

test('452 parked third candidate still races; parked racer does not; venice never submits', async () => {
  const kilo = { id: 'kilo-uncensored', provider: 'kilo', auth: 'none', label: 'Kilo uncensored' };
  const guest = { id: 'venice-guest', provider: 'venice-guest', auth: 'venice-guest', label: 'Venice guest uncensored' };

  // Parked third candidate (never a racer) must not kill the pair.
  const limiter1 = new RaceLimiter();
  limiter1.note429('kilo', new Error('429'));
  const starts1 = [];
  const out1 = await raceRoutes({
    routes: [inferway, horde('h1-heretic', 0), kilo, guest],
    hedgeDelayMs: 20, maxConcurrent: 2, limiter: limiter1, budget: new RaceBudget(),
    submit: (model, { signal }) => {
      starts1.push(model.id);
      if (model === inferway) return new Promise((r) => setTimeout(() => r(reply('ok')), 70));
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    },
  });
  assert.equal(out1.raced, true, 'clean pair races despite parked third candidate');
  assert.deepEqual(starts1, [inferway.id, 'h1-heretic']);
  assert.ok(!starts1.includes('venice-guest'), 'venice-guest never raced');

  // Parked racer provider: no race, single submit on the lead.
  const limiter2 = new RaceLimiter();
  limiter2.note429('horde', new Error('429'));
  const starts2 = [];
  const out2 = await raceRoutes({
    routes: [inferway, horde('h1-heretic', 0)],
    hedgeDelayMs: 20, maxConcurrent: 2, limiter: limiter2, budget: new RaceBudget(),
    submit: async (model) => { starts2.push(model.id); return reply('single ok'); },
  });
  assert.equal(out2.raced, false);
  assert.deepEqual(starts2, [inferway.id], 'parked racer provider never submitted');
});

test('452 warm EMA order unchanged: learned latency beats cold seeds', () => {
  const slowInferway = { entry: (key) => (key.startsWith('inferway/')
    ? { latencyEmaMs: 20_000 }
    : key.includes('h1-heretic') ? { latencyEmaMs: 4_000 } : null) };
  const { eligible } = preflightRoutes([inferway, horde('h1-heretic', 0)], { health: slowInferway });
  assert.deepEqual(eligible.map((m) => m.id), [inferway.id, 'h1-heretic'],
    'owner keyless priority keeps Inferway ahead of cold Horde');
  const fastInferway = { entry: (key) => (key.startsWith('inferway/')
    ? { latencyEmaMs: 2_500 }
    : key.includes('h1-heretic') ? { latencyEmaMs: 30_000 } : null) };
  const warm = preflightRoutes([inferway, horde('h1-heretic', 10)], { health: fastInferway });
  assert.deepEqual(warm.eligible.map((m) => m.id), [inferway.id, 'h1-heretic'],
    'owner keyless priority keeps Inferway ahead of warm Horde');
});
