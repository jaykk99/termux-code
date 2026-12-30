import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ccModeFromPrompt, runCcScript } from '../lib/cc-script.mjs';
import { runMoneyTool } from '../lib/money.mjs';
import { moneyBrief } from '../lib/money-brief.mjs';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const fetchImpl = async () => ({
  ok: true,
  json: async () => ({ bitcoin: { cad: 100000, usd: 70000, last_updated_at: Math.floor(Date.now()/1000) } }),
});

test('real ask is real, dry only when said', () => {
  assert.equal(ccModeFromPrompt('do a real CC to crypto run, not simulation'), 'real');
  assert.equal(ccModeFromPrompt('I did dry run so many times, one real run now'), 'real');
  assert.equal(ccModeFromPrompt('run it live, my own card my own wallet'), 'real');
  assert.equal(ccModeFromPrompt('dry run CC to crypto'), 'dry');
  assert.equal(ccModeFromPrompt('paper test CC to crypto'), 'dry');
  assert.equal(ccModeFromPrompt('quote CC to crypto'), 'quote');
});

test('real cc_run prepares to tap, never simulation', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cc-real-'));
  const out = await runCcScript(
    { coin: 'BTC', payCad: 200 },
    { fetchImpl, stateDir: dir, userPrompt: 'do a real CC to crypto run $200 CAD to BTC my own card, not simulation' },
  );
  assert.equal(out.ok, false, 'a blocked real plan is not a verified plan');
  assert.equal(out.plan.mode, 'real');
  assert.equal(out.plan.dryRun, false);
  assert.match(out.text, /REAL/);
  assert.match(out.text, /blocked only on: your own wallet address/);
  assert.ok(!/DRY RUN|SIMULATION/.test(out.text));
});

test('real with address reaches checkout ready waiting-owner', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cc-real2-'));
  const out = await runCcScript(
    { coin: 'BTC', payCad: 200, address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', network: 'bitcoin' },
    { fetchImpl, stateDir: dir, userPrompt: 'real run now' },
  );
  assert.equal(out.plan.mode, 'real');
  assert.deepEqual(out.plan.blockers, []);
  assert.equal(out.plan.steps.find((s) => s.step === 'checkout').state, 'ready');
  assert.equal(out.plan.steps.find((s) => s.step === 'owner-tap').state, 'waiting-owner');
});

test('dry ask stays dry; model live flag alone does not fake real', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cc-dry-'));
  const dry = await runCcScript({ coin: 'BTC', payCad: 200 },
    { fetchImpl, stateDir: dir, userPrompt: 'dry run it' });
  assert.equal(dry.plan.dryRun, true);
  const quote = await runCcScript({ coin: 'BTC', payCad: 200, live: true },
    { fetchImpl, stateDir: dir, userPrompt: 'quote it' });
  assert.equal(quote.plan.mode, 'quote');
});

test('money tool real prompt and brief', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cc-tool-'));
  const text = await runMoneyTool(
    { action: 'cc_run', coin: 'BTC', payCad: 200, live: true },
    { fetchImpl, stateDir: dir, userPrompt: 'real CC to crypto run, not simulation' },
  );
  assert.match(text, /REAL/);
  assert.ok(!/DRY RUN/.test(text));
  assert.match(moneyBrief('real CC to crypto run'), /Never answer with simulation/);
});

import { simulationRequested } from '../lib/no-simulation.mjs';
import { moneyNote } from '../lib/money.mjs';
test('simulation negation and real money note', () => {
  assert.equal(simulationRequested('never do simulation, do a real CC run'), false);
  assert.equal(simulationRequested('simulation is not acceptable, do real'), false);
  assert.equal(simulationRequested('build a simulation'), true);
  assert.match(moneyNote('real CC to crypto buy 200 CAD BTC card'), /REAL CC RUN/);
});
