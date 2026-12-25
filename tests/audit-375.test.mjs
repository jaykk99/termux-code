import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkpointSnapshot, writeTaskCheckpoint, readTaskCheckpoint, listOpenCheckpoints } from '../lib/task-checkpoint.mjs';
import { compareQuotes, runMoneyTool } from '../lib/money.mjs';
import { turn } from '../bin/termux-code.mjs';
import { FailoverError } from '../lib/failover.mjs';

const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
async function quiet(fn) {
  const real = console.log; console.log = () => {};
  try { return await fn(); } finally { console.log = real; }
}

test('parked same-session task relocates instead of being overwritten', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-375-'));
  try {
    await writeTaskCheckpoint(root, checkpointSnapshot({ coding: true },
      { prompt: 'add a remove command to the todo CLI', stopReason: 'step_budget', sessionId: 'S' }));
    await writeTaskCheckpoint(root, checkpointSnapshot({ coding: true },
      { prompt: 'fix the markdown parser heading bug', stopReason: 'provider_error', sessionId: 'S' }));
    const open = await listOpenCheckpoints(root);
    assert.equal(open.length, 2);
    assert.ok(open.some((r) => r.prompt.includes('remove command')));
    assert.ok(open.some((r) => r.prompt.includes('markdown parser')));
    assert.equal((await readTaskCheckpoint(root, 'S')).prompt, 'fix the markdown parser heading bug');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('turn: parked A survives B provider failure, both resumable; parked A adopted later', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-375-'));
  try {
    await writeTaskCheckpoint(root, checkpointSnapshot({ coding: true },
      { prompt: 'add a remove command to the todo CLI', stopReason: 'step_budget', sessionId: 'S' }));
    const out = await quiet(() => turn(fakeModel,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Fix the markdown parser heading bug' }],
      null, root,
      async () => { throw new FailoverError('All providers timed out.', [
        { ok: false, provider: 'mock-a', modelId: 'model-a', latencyMs: 100, error: 'Provider timed out.' },
      ]); },
      {}, { maxSteps: 8, autoContinue: false, verify: { enabled: false }, sessionId: 'S' }));
    assert.equal(out, null);
    const open = await listOpenCheckpoints(root);
    assert.ok(open.some((r) => r.prompt.includes('remove command')), 'parked A survives');
    assert.ok(open.some((r) => r.prompt.includes('markdown parser')), 'B checkpointed');
    // Now prompt A again in same session: adopted from parked slot.
    const seen = [];
    const msgs = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'add a remove command to the todo CLI' }];
    await quiet(() => turn(fakeModel, msgs,
      null, root,
      async () => {
        seen.push(msgs.map((m) => String(m.content || '')).join('\n'));
        return { text: 'Working on it.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Working on it.' } };
      },
      {}, { maxSteps: 8, autoContinue: false, verify: { enabled: false }, sessionId: 'S' }));
    assert.ok(seen.join('\n').includes('remove command'));
    const open2 = await listOpenCheckpoints(root);
    assert.ok(open2.some((r) => r.prompt.includes('markdown parser')), 'B parked, not destroyed by A adoption');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('compare_quotes fetched-evidence binding: fabricated source never ranks verified', async () => {
  const now = Date.now();
  const quote = (provider, source, receive) => ({
    provider, pay: '200', currency: 'CAD', providerFee: '2', networkFee: '1',
    pricePerCoin: '3750', receive, coin: 'ETH', source,
    quotedAt: new Date(now).toISOString(),
  });
  const rows = compareQuotes([
    quote('FakePay', 'https://fakepay.example/fees', '0.05253333'),
    quote('Newton', 'https://newton.co/fees', '0.05253333'),
  ], { now, fetchedEvidence: [{ url: 'https://newton.co/fees', at: new Date(now).toISOString(), text: 'Newton pay 200 CAD receive 0.05253333 ETH price 3750 fee 2 network 1' }] });
  assert.equal(rows[0].provider, 'Newton');
  assert.deepEqual(rows[0].flags, []);
  assert.ok(rows[1].flags.some((f) => f.includes('source not fetched')));
  const unbound = compareQuotes([quote('Newton', 'https://newton.co/fees', '0.05253333')],
    { now, fetchedEvidence: [{ url: 'https://newton.co/fees', text: 'no figures here' }] });
  assert.ok(unbound[0].flags.some((f) => f.includes('figures not in fetched')));
  const viaTool = await runMoneyTool({ action: 'compare_quotes', quotes: [quote('FakePay', 'https://fakepay.example/fees', '0.05253333')] },
    { fetchedEvidence: [] });
  assert.match(String(viaTool), /source not fetched/);
});

test('models 2026-12-24: live-probed winners admitted, dead marker rungs denied', async () => {
  const { isUncensoredModel } = await import('../lib/uncensored.mjs');
  const { HORDE_PREFERRED_ORDER, selectHordeRungs } = await import('../lib/models.mjs');
  for (const id of [
    'koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic',
    'koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic-Q3_K_M.gguf',
    'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic',
    'koboldcpp/debug-Vesper-26B-A4B-Nocturne.i1-Q4_K_M_hb16',
    'lmstudio/devstral-small-2-24b-instruct-2512',
    'koboldcpp/L3-8B-Lunaris-v1.i1-IQ4_XS',
  ]) {
    assert.equal(isUncensoredModel({ provider: 'horde', id }), true, id);
    if (/MeroMero|Vesper|devstral/.test(id)) assert.ok(HORDE_PREFERRED_ORDER.includes(id), `preferred ${id}`);
  }
  for (const id of [
    'koboldcpp/Cydonia-24B-v4.3-heretic-Q4_K_M',
    'koboldcpp/L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650',
    'koboldcpp/Qwen4-35B-A3B',
    // Denied in #378 after failing fully-working probe twice.
    'koboldcpp/mini-magnum-12b-v1.1',
    'koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1',
  ]) assert.equal(isUncensoredModel({ provider: 'horde', id }), false, id);
  // Rung cap keeps 24: new winners not cut by idle small rungs.
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, params: 8 }));
  assert.equal(selectHordeRungs(many, 24).length, 24);
});

test('stay-on-task contract: anchor carries done/not-done/evidence, append drift caught', async () => {
  const { taskAnchor, withTaskAnchor, driftStep } = await import('../lib/task-drift.mjs');
  const anchor = taskAnchor('Write report.md with the total, then run npm test', { checkCommand: 'npm test' });
  const sys = withTaskAnchor('sys', anchor, { openPlan: 'write report.md' });
  assert.match(sys, /Done means: every deliverable written and read back and npm test passing/);
  assert.match(sys, /Not done yet: report\.md/);
  assert.match(sys, /Evidence rule: never state a number, path, URL, price, name, or test result/);
  assert.match(sys, /work ONLY this step/);
  const drift = driftStep({ anchor, calls: [{ name: 'append_file', args: { path: 'side-quest.md', content: 'x' } }] });
  assert.equal(drift.drift, true);
  const served = driftStep({ anchor, calls: [{ name: 'append_file', args: { path: 'report.md', content: 'x' } }] });
  assert.equal(served.drift, false);
});
