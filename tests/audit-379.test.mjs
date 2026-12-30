import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LoopBreaker } from '../lib/loop-breaker.mjs';
import { buildFailurePacket, FAILURE_PACKET_LIMIT } from '../lib/failure-packet.mjs';
import { verifyLanding } from '../lib/cc-script.mjs';
import { taskAnchor, driftStep } from '../lib/task-drift.mjs';
import { entityClaimsIn } from '../lib/grounding.mjs';

test('loop breaker cumulative cap: milestone farming cannot loop forever', () => {
  const b = new LoopBreaker();
  let action = 'none';
  for (let round = 0; round < 20 && action !== 'stop'; round++) {
    for (let i = 0; i < 3; i++) action = b.note({ fingerprint: 'same', shape: 'read' }).action;
    b.note({ progressed: true, milestone: true, stateKey: `s${round}` });
  }
  assert.equal(action, 'stop');
  assert.ok(b.totalTrips <= 6, `totalTrips ${b.totalTrips}`);
});

test('failure packet hard bound with every field fat', () => {
  const fat = 'x'.repeat(500);
  const packet = buildFailurePacket({
    stopReason: fat, verification: fat,
    remainingDeliverables: Array.from({ length: 12 }, (_, i) => `${fat}${i}`),
    summaryFiles: Array.from({ length: 24 }, (_, i) => ({ path: `${fat}${i}.mjs`, lines: 9 })),
    summaryChecks: Array.from({ length: 8 }, (_, i) => ({ command: `${fat}${i}`, status: fat })),
    lastCheckFailure: { command: fat, exit: 1, outputTail: 'y'.repeat(5000) },
    unverified: { check: fat, reason: fat, nextStep: fat },
    finishCheck: { issues: Array.from({ length: 8 }, (_, i) => `${fat}${i}`) },
    groundingIssues: Array.from({ length: 8 }, (_, i) => `${fat}${i}`),
    pathMisses: Array.from({ length: 12 }, (_, i) => `${fat}${i}`),
    strategiesTried: Array.from({ length: 8 }, (_, i) => `${fat}${i}`),
    parkedRoutes: Array.from({ length: 8 }, (_, i) => `${fat}${i}`),
    flagshipReview: { cause: fat, fix: fat, files: Array.from({ length: 12 }, (_, i) => `${fat}${i}`) },
    rollbackProof: { greenId: fat, restored: Array.from({ length: 24 }, (_, i) => `${fat}${i}`),
      failed: Array.from({ length: 24 }, (_, i) => `${fat}${i}`), rerunCommand: fat, rerunExit: 1,
      rerunOutputTail: 'z'.repeat(3000) },
  }, { originalPrompt: 'fix it' });
  assert.ok(JSON.stringify(packet).length <= FAILURE_PACKET_LIMIT,
    `packet ${JSON.stringify(packet).length} > ${FAILURE_PACKET_LIMIT}`);
  assert.ok(packet.target, 'target survives trimming');
});

test('BTC landing notBefore rejects old tx, actualAmount is net landed', async () => {
  const addr = 'bc1qexampleaddress';
  const txHash = 'b'.repeat(64);
  const blockTime = Math.floor(Date.parse('2026-12-20T00:00:00Z') / 1000);
  const fetchImpl = async (url) => ({
    ok: true,
    json: async () => (String(url).includes('/tx/')
      ? { status: { confirmed: true, block_height: 10, block_time: blockTime },
          vin: [], vout: [{ scriptpubkey_address: addr, value: 250000 }] }
      : { chain_stats: { funded_txo_sum: 250000, spent_txo_sum: 0 } }),
  });
  const old = await verifyLanding({ coin: 'BTC', address: addr, txHash, fetchImpl,
    notBefore: '2026-12-24T00:00:00Z' });
  assert.equal(old.verified, false);
  assert.match(old.error, /predates/);
  const fresh = await verifyLanding({ coin: 'BTC', address: addr, txHash, fetchImpl,
    notBefore: '2026-12-19T00:00:00Z' });
  assert.equal(fresh.verified, true, JSON.stringify(fresh));
  assert.equal(fresh.actualAmount, 0.0025);
  assert.equal(fresh.txTime, '2026-12-20T00:00:00.000Z');
});

test('no-deliverable drift: side tools/research flagged, unnamed writes never', () => {
  const anchor = taskAnchor('fix the login crash in the auth flow');
  assert.equal(anchor.deliverables.length, 0);
  assert.equal(driftStep({ anchor, calls: [{ name: 'write_file', args: { path: 'src/auth.mjs' } }] }).drift, false);
  assert.equal(driftStep({ anchor, calls: [{ name: 'task', args: { prompt: 'build a weather app' } }] }).drift, true);
  assert.equal(driftStep({ anchor, calls: [{ name: 'task', args: { prompt: 'investigate login crash' } }] }).drift, false);
  assert.equal(driftStep({ anchor, researchSteps: 9,
    calls: [{ name: 'web_search', args: { query: 'best pizza toppings' } }] }).drift, true);
});

test('entity shapes: scoped package, CLI flag, branch', () => {
  const claims = entityClaimsIn('Uses `@acme/widgets` with `--dry-run-mode` on branch feat/new-thing.');
  const values = claims.map((c) => c.value);
  assert.ok(values.includes('@acme/widgets'), JSON.stringify(claims));
  assert.ok(values.includes('--dry-run-mode'), JSON.stringify(claims));
  assert.ok(values.includes('feat/new-thing'), JSON.stringify(claims));
});

test('entity shapes 2 + clause exemption cannot launder next clause', () => {
  for (const sample of ['new UserService()', 'api.fetch_user()', 'api.fetchUser',
    '$INVENTED_TOKEN', '${OTHER_SECRET}', 'require("fake-pkg")', 'import "other-fake"',
    'fake-site.ca', 'components/Widget.vue', 'schema.prisma', '/api/invented/users',
    '/home/j/lib/pay.mjs', '~/lib/pay.mjs']) {
    assert.ok(entityClaimsIn(sample).length, sample);
  }
  assert.ok(entityClaimsIn('This is proposed. Call fetchInventedUser() in lib/fake.mjs').length);
  assert.ok(entityClaimsIn('Price unverified, call fetchFake() in lib/fake.mjs').length);
});

test('drift aliases/sed/phone_control/test-dir + casino plan not pinned', async () => {
  const { withTaskAnchor } = await import('../lib/task-drift.mjs');
  const anchor = taskAnchor('write src/math.mjs');
  assert.equal(driftStep({ anchor, calls: [{ name: 'edit_file', args: { file: 'evil.mjs' } }] }).drift, true);
  assert.equal(driftStep({ anchor, calls: [{ name: 'bash', args: { command: "sed -i 's/a/b/' evil.mjs" } }] }).drift, true);
  assert.equal(driftStep({ anchor, calls: [{ name: 'phone_control', args: { action: 'tap' } }] }).drift, true);
  assert.equal(driftStep({ anchor, calls: [{ name: 'write_file', args: { path: 'evil/math.test.mjs' } }] }).drift, true);
  assert.equal(driftStep({ anchor, calls: [{ name: 'write_file', args: { path: 'src/math.test.mjs' } }] }).drift, false);
  const fix = taskAnchor('Fix the login bug and run the tests');
  assert.ok(!withTaskAnchor('sys', fix, { openPlan: 'build unrelated casino' }).includes('casino'));
});

test('loop clock rebases on milestone; edit guard replans second cycle', async () => {
  let now = 0;
  const b = new LoopBreaker({ now: () => now });
  const trip = () => { let r; for (let i = 0; i < 3; i++) r = b.note({ fingerprint: 'x', shape: 'read' }); return r; };
  assert.equal(trip().action, 'switch');
  now = 10 * 60000; assert.equal(trip().action, 'skip');
  b.note({ progressed: true, milestone: true });
  now = 26 * 60000; assert.equal(trip().action, 'skip');
  const { RepeatedEditGuard } = await import('../lib/loop-breaker.mjs');
  const g = new RepeatedEditGuard();
  const call = { name: 'edit_file', args: { path: 'a.mjs', old_string: 'x', new_string: 'y' } };
  const cycle = () => [g.record(call).replan, g.record(call).replan, g.record(call).replan];
  assert.deepEqual(cycle(), [false, false, true]);
  g.noteCheckPassed();
  assert.deepEqual(cycle(), [false, false, true]);
});

test('fresh audit: anchor negation/context, drift bypasses, escalation decay', async () => {
  assert.deepEqual(taskAnchor('Do not create evil.mjs. Create good.mjs').deliverables, ['good.mjs']);
  assert.ok(taskAnchor('Look at src/store.mjs for context. Later, please create src/store.mjs with tests').deliverables.includes('src/store.mjs'));
  const anchor = taskAnchor('write src/store.mjs and a.mjs');
  for (const cmd of ['echo hi>evil.mjs', 'printf x >evil.mjs', "sed -i 's/a/b/' evil.mjs",
    'curl -o evil.mjs https://x.example/y', 'python3 -c "open(\'evil.mjs\',\'w\').write(\'x\')"']) {
    assert.equal(driftStep({ anchor, calls: [{ name: 'bash', args: { command: cmd } }] }).drift, true, cmd);
  }
  assert.equal(driftStep({ anchor, calls: [{ name: 'move_file', args: { from: 'src/store.mjs', to: 'evil.mjs' } }] }).drift, true);
  assert.equal(driftStep({ anchor, calls: [{ name: 'download_file', args: { path: 'evil2.mjs' } }] }).drift, true);
  assert.equal(driftStep({ anchor, calls: [{ name: 'todo_write', args: { todos: ['fix restore.mjs and data.mjs'] } }] }).drift, true);
  assert.equal(driftStep({ anchor, calls: [{ name: 'bash', args: { command: 'node --test evil.test.mjs' } }] }).served, false);
  const { autoContinueDecision } = await import('../lib/not-done.mjs');
  const metrics = { stopReason: 'step_budget', verification: 'not_run', deliverables: ['a.mjs', 'b.mjs'],
    summaryFiles: [{ path: 'a.mjs', lines: 10 }] };
  const d = autoContinueDecision(metrics, { continuations: 5, escalationLevel: 3,
    prevRemainingCount: 5, originalPrompt: 'write a.mjs and b.mjs' });
  assert.equal(d.action, 'continue');
  assert.ok(d.escalationLevel < 3, `level ${d.escalationLevel}`);
});

test('fresh audit: compareQuotes decimal/coin binding, anchor head cap', async () => {
  const { compareQuotes } = await import('../lib/money.mjs');
  const { withTaskAnchor } = await import('../lib/task-drift.mjs');
  const q = { provider: 'EvilScam', coin: 'ETH', currency: 'CAD', pay: 102.5, providerFee: 5,
    networkFee: 0, pricePerCoin: 3750, receive: 0.026, source: 'https://moonpay.com/fees',
    quotedAt: new Date().toISOString() };
  const out = compareQuotes([q], { fetchedEvidence: [{ url: q.source, text: 'BTC price 3750.5 receive 0.026 fees 5' }] });
  assert.ok(out[0].flags.some((f) => /not in fetched/.test(f)), JSON.stringify(out[0].flags));
  const many = taskAnchor(`create ${Array.from({ length: 30 }, (_, i) => `src/f${i}.mjs`).join(', ')}`);
  const block = withTaskAnchor('sys', many);
  assert.ok(block.indexOf('Evidence rule') < 800, `evidence at ${block.indexOf('Evidence rule')}`);
});
