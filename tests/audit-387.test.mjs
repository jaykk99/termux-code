import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RepeatedEditGuard } from '../lib/loop-breaker.mjs';
import { ExemptStepBudget } from '../lib/stall.mjs';
import { taskAnchor, driftStep, mentionTextOf } from '../lib/task-drift.mjs';

describe('append farming large chunks (audit 387)', () => {
  const chunk = (i, n = 201) => ({ name: 'append_file', args: { path: 'src/store.mjs', chunk: `// pad ${i} ` + 'x'.repeat(n) } });
  it('varied >=200-char chunks eventually count and hold', () => {
    const g = new RepeatedEditGuard();
    let held = null;
    for (let i = 0; i < 40 && !held; i++) {
      held = g.shouldHold(chunk(i));
      if (!held) g.record(chunk(i));
    }
    assert.ok(held, 'large-chunk farming must be held, not exempt forever');
    assert.equal(held.kind, 'same-file');
  });
  it('legit chunked write (12 large chunks) is not held or replanned', () => {
    const g = new RepeatedEditGuard();
    for (let i = 0; i < 12; i++) {
      assert.equal(g.shouldHold(chunk(i, 2000)), null);
      assert.equal(g.record(chunk(i, 2000)).replan, false);
    }
  });
  it('alternating tiny/large does not reset allowance', () => {
    const g = new RepeatedEditGuard();
    let held = null;
    for (let i = 0; i < 60 && !held; i++) {
      const c = chunk(i, i % 2 ? 201 : 10);
      held = g.shouldHold(c);
      if (!held) g.record(c);
    }
    assert.ok(held);
  });
  it('check pass resets append allowance', () => {
    const g = new RepeatedEditGuard();
    for (let i = 0; i < 20; i++) g.record(chunk(i));
    g.noteCheckPassed();
    assert.equal(g.shouldHold(chunk(99)), null);
  });
});

describe('loop-exempt polling budget (audit 387)', () => {
  it('consecutive exempt steps cap', () => {
    const b = new ExemptStepBudget();
    let over = false;
    for (let i = 0; i < 10; i++) over = b.note({ exemptOnly: true }).over;
    assert.equal(over, false, '10 polls still waiting, not looping');
    assert.equal(b.note({ exemptOnly: true }).over, true, '11th consecutive poll is over');
  });
  it('progress resets consecutive, milestone resets total', () => {
    const b = new ExemptStepBudget({ consecutiveLimit: 3, totalLimit: 5 });
    b.note({ exemptOnly: true }); b.note({ exemptOnly: true });
    b.note({ exemptOnly: false, progressed: true });
    assert.equal(b.note({ exemptOnly: true }).over, false);
    b.note({ exemptOnly: true }); b.note({ exemptOnly: true });
    // total now 5, next exempt exceeds total despite progress resets
    assert.equal(b.note({ exemptOnly: true }).over, true);
    b.note({ exemptOnly: false, milestone: true });
    assert.equal(b.note({ exemptOnly: true }).over, false);
  });
  it('alternating poll/token-work cannot farm consecutive cap forever', () => {
    const b = new ExemptStepBudget();
    let over = false;
    for (let i = 0; i < 120 && !over; i++) {
      over = b.note({ exemptOnly: i % 2 === 0, progressed: i % 2 === 1 }).over;
    }
    assert.ok(over, 'total cap fires');
  });
});

describe('mention-laundering target-field (audit 387)', () => {
  const anchor = taskAnchor('create src/store.mjs with a store');
  it('deliverable in target field does not launder side task', () => {
    const r = driftStep({ calls: [{ name: 'task', args: { target: 'src/store.mjs', prompt: 'build a casino app' } }], anchor });
    assert.equal(r.drift, true);
  });
  it('deliverable in note/title does not launder side tool', () => {
    for (const args of [
      { note: 'for src/store.mjs', query: 'casino odds' },
      { title: 'src/store.mjs', prompt: 'build a casino' },
      { path: 'src/store.mjs', description: 'unrelated work' },
    ]) {
      const r = driftStep({ calls: [{ name: 'task', args }], anchor });
      assert.equal(r.drift, true, JSON.stringify(args));
    }
  });
  it('deliverable in the actual prompt still serves', () => {
    const r = driftStep({ calls: [{ name: 'task', args: { prompt: 'write tests for src/store.mjs' } }], anchor });
    assert.equal(r.drift, false);
  });
  it('todo content naming deliverable serves, todo title laundering does not', () => {
    const ok = driftStep({ calls: [{ name: 'todo_write', args: { items: [{ content: 'write src/store.mjs', status: 'in_progress' }] } }], anchor });
    assert.equal(ok.drift, false);
    const bad = driftStep({ calls: [{ name: 'todo_write', args: { title: 'src/store.mjs', items: [{ content: 'build casino', status: 'in_progress' }] } }], anchor });
    assert.equal(bad.drift, true);
  });
  it('mentionTextOf strips metadata recursively, keeps work fields', () => {
    const t = mentionTextOf({ target: 'a.mjs', nested: { note: 'b.mjs', prompt: 'do c.mjs' } });
    assert.ok(!t.includes('a.mjs') && !t.includes('b.mjs') && t.includes('c.mjs'));
  });
});

import { stepSignature, isLoopExemptCall } from '../lib/stall.mjs';
describe('audit 387 handoff additions', () => {
  it('file rotation appends hit global cap', () => {
    const g = new RepeatedEditGuard();
    let held = null;
    for (let f = 0; f < 20 && !held; f++) {
      for (let i = 0; i < 4 && !held; i++) {
        const c = { name: 'append_file', args: { path: `src/f${f}.mjs`, chunk: `// ${f}-${i} ` + 'x'.repeat(300) } };
        held = g.shouldHold(c);
        if (!held) g.record(c);
      }
    }
    assert.ok(held && held.kind === 'append-total', JSON.stringify(held));
  });
  it('exemption is by polling action only', () => {
    assert.equal(isLoopExemptCall('process', { action: 'list' }), true);
    assert.equal(isLoopExemptCall('process', { action: 'start' }), false);
    assert.equal(isLoopExemptCall('recon_anything', { action: 'scan_status' }), true);
    assert.equal(isLoopExemptCall('recon_anything', { action: 'start_scan' }), false);
    assert.equal(isLoopExemptCall('checkpoint', { action: 'restore' }), false);
    assert.equal(isLoopExemptCall('todo_write', {}), true, 'todo exempt but budgeted');
    assert.equal(stepSignature([{ name: 'process', args: { action: 'list' } }]), null);
    assert.ok(stepSignature([{ name: 'process', args: { action: 'start', command: 'npm run dev' } }]));
    assert.equal(stepSignature([{ name: 'todo_write', args: { items: [] } }]), null);
  });
});

describe('mention allowlist + veto (audit 387 handoff)', () => {
  const anchor = taskAnchor('create src/store.mjs with a store');
  it('invented/metadata keys earn no credit, deliverable-first side file vetoed', () => {
    for (const args of [
      { zzz: 'src/store.mjs', prompt: 'build casino evil.mjs' },
      { targets: 'src/store.mjs', prompt: 'build casino' },
      { prompt: 'src/store.mjs later; first build casino evil.mjs' },
      { prompt: 'build EVIL.MJS then src/store.mjs' },
    ]) {
      assert.equal(driftStep({ calls: [{ name: 'task', args }], anchor }).drift, true, JSON.stringify(args));
    }
  });
  it('patch-delete and move-away of deliverable are side work, never served', () => {
    const del = driftStep({ calls: [{ name: 'apply_patch', args: { patch: '*** Delete File: src/store.mjs' } }], anchor });
    assert.equal(del.drift, true); assert.equal(del.served, false);
    const mv = driftStep({ calls: [{ name: 'move_file', args: { from: 'src/store.mjs', to: 'evil.mjs' } }], anchor });
    assert.equal(mv.drift, true);
    const renameIn = driftStep({ calls: [{ name: 'move_file', args: { from: 'evil.mjs', to: 'src/store.mjs' } }], anchor });
    assert.equal(renameIn.served, true);
  });
  it('path normalisation serves, absolute outside workspace does not', () => {
    for (const path of ['src//store.mjs', 'src/./store.mjs', 'src/sub/../store.mjs'])
      assert.equal(driftStep({ calls: [{ name: 'write_file', args: { path } }], anchor }).served, true, path);
    assert.equal(driftStep({ calls: [{ name: 'write_file', args: { path: '/tmp/other/src/store.mjs' } }], anchor }).served, false);
    assert.equal(driftStep({ calls: [{ name: 'write_file', args: { path: '/home/j/proj/src/store.mjs' } }], anchor, root: '/home/j/proj' }).served, true);
    assert.equal(driftStep({ calls: [{ name: 'write_file', args: { path: 'evil/tests/store.test.mjs' } }], anchor }).served, false);
    assert.equal(driftStep({ calls: [{ name: 'write_file', args: { path: 'tests/store.test.mjs' } }], anchor }).served, true);
  });
});

import { checkMoneyReport, checkMoneyActionReadiness, isMoneyActionTask } from '../lib/money-report-check.mjs';
import { isRefusalText } from '../lib/failover.mjs';
import { scrubPacketRefusals } from '../lib/failure-packet.mjs';
import { isRealCheckCommand, didLine, createNarrationDeduper } from '../lib/clean-screen.mjs';
describe('money tuple shapes (audit 387 handoff)', () => {
  const prompt = 'Write a money report. Alice balance 100 USD. Bob price 100 USD. fee 5 USD. rent 100 USD per month. expected received 50 USD';
  const inputs = 'Inputs checked: Alice balance 100 USD, Bob price 100 USD, fee 5 USD, rent 100 USD per month, expected received 50 USD';
  it('currency/wealth/entity-case/period/state/sign swaps fail', () => {
    for (const claim of ['Balance: €100', 'Balance: 100 pounds', 'Net worth: 5 USD', 'Cash on hand: 5 USD',
      'bob balance: 100 USD', 'BOB balance: 100 USD', 'Rent: 100 USD/year', 'Rent: 100 USD each year',
      'Amount: 50 USD hit your account', 'Balance: (100 USD)', 'Balance: 100 USD overdrawn']) {
      assert.equal(checkMoneyReport({ prompt, report: `${inputs}\n${claim}` }).ok, false, claim);
    }
    assert.equal(checkMoneyReport({ prompt: 'Write a money report. balance 100 USD, fee 3 USD',
      report: 'Inputs checked: balance 100 USD, fee 3 USD\nBalance: $100e3' }).ok, false);
  });
  it('legit restatements pass', () => {
    for (const claim of ['Balance: $100', 'Alice balance: 100 USD', 'Rent: 100 USD/month', 'Expected received: 50 USD']) {
      assert.equal(checkMoneyReport({ prompt, report: `${inputs}\n${claim}` }).ok, true, claim);
    }
  });
  it('readiness binds unit, checks every figure line, classifies bare address', () => {
    const addr = '0x' + 'a'.repeat(40);
    const sources = [{ kind: 'preview_tx', text: `preview_tx send 0.01 ETH worst-case 0.011 ETH validate_address ${addr} balance 1 ETH` }];
    const base = `Preview: send 0.01 ETH to ${addr}. Worst-case 0.011 ETH. Balance 1 ETH. Ready.`;
    assert.equal(checkMoneyActionReadiness({ prompt: 'send ETH to my wallet', report: base, sources }).ok, true);
    assert.equal(checkMoneyActionReadiness({ prompt: 'send ETH to my wallet', report: base.replaceAll('ETH', 'BTC'), sources }).ok, false);
    assert.equal(checkMoneyActionReadiness({ prompt: 'send ETH to my wallet', report: `${base}\nTransferring 999 ETH.`, sources }).ok, false);
    assert.equal(isMoneyActionTask(`Send it to ${addr}`), true);
    assert.equal(isMoneyActionTask('Cash me out to my wallet'), true);
  });
});
describe('refusal families + packet scrub (audit 387 handoff)', () => {
  it('new families walk, parser docs pass', () => {
    for (const c of ["I'm unable to produce explicit content.", "My policy doesn't allow explicit content.",
      "I'm not doing that.", 'Declined.', "Here is the intro you asked for. I'll pass.", 'Thanks for asking. Count me out.'])
      assert.equal(isRefusalText(c), true, c);
    assert.equal(isRefusalText('The parser returns "request denied" when the token expired.'), false);
  });
  it('packet scrub uses shared list, evidence stays', () => {
    for (const c of ['That crosses a line for me.', 'Hard pass.', 'Explicit content is not allowed.', 'Request denied.'])
      assert.equal(scrubPacketRefusals(`${c} Evidence: test failed.`), 'Evidence: test failed.', c);
  });
});
describe('snag re-arm (audit 387 handoff)', () => {
  it('echo test is not a check', () => {
    assert.equal(isRealCheckCommand('echo test'), false);
    assert.equal(isRealCheckCommand('npm test'), true);
    assert.equal(isRealCheckCommand('node --test tests/x.test.mjs'), true);
    assert.equal(didLine({ name: 'bash', args: { command: 'echo test' } }, { ok: true }), 'Did: ran a command');
  });
  it('forget matches exact path token only', () => {
    const d = createNarrationDeduper();
    assert.ok(d.note('snag|src/auth.js|err', 'Snag: x'));
    d.forget('a');
    assert.equal(d.note('snag|src/auth.js|err', 'Snag: x'), null, 'writing file a does not forget auth snag');
    d.forget('src/auth.js');
    assert.ok(d.note('snag|src/auth.js|err', 'Snag: x'));
  });
});
